import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection, Model } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import request from 'supertest';
import { FinanceModule } from '../src/modules/finance/finance.module';
import { FinanceAudit } from '../src/modules/finance/schemas/finance-audit.schema';
import { FinanceEntry } from '../src/modules/finance/schemas/finance-entry.schema';
import { User } from '../src/modules/users/schemas/user.schema';

/**
 * The real finance module over HTTP, on the local replica set (`pnpm
 * local:up`), in a database of its own that is dropped afterwards. This is
 * where "the change and its history row are saved together or not at all" is
 * actually tested; mocks can't show that.
 *
 *   pnpm test:finance:local
 */
describe('Finance (local MongoDB)', () => {
  const database = `weblaud_finance_test_${randomUUID().replaceAll('-', '')}`;
  let app: INestApplication;
  let connection: Connection;
  let users: Model<User>;
  let entries: Model<FinanceEntry>;
  let audit: Model<FinanceAudit>;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot('mongodb://127.0.0.1:27018', {
          dbName: database,
          serverSelectionTimeoutMS: 5000,
        }),
        FinanceModule,
      ],
    }).compile();
    app = module.createNestApplication();
    connection = module.get(getConnectionToken());
    users = module.get(getModelToken(User.name));
    entries = module.get(getModelToken(FinanceEntry.name));
    audit = module.get(getModelToken(FinanceAudit.name));
    await Promise.all(Object.values(connection.models).map((m) => m.init()));

    // Stands in for the sign-in, and like JwtAccessStrategy loads the user
    // again on every request.
    app.use(async (req, _res, next) => {
      const id = ids[req.headers['x-test-user'] as string];
      if (id) req.user = await users.findById(id);
      req.clientIp = '203.0.113.5';
      next();
    });
    // As in main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();

    for (const [key, role, financeAccess] of [
      ['boss', 'admin', 'none'],
      ['editor', 'manager', 'edit'],
      ['viewer', 'manager', 'view'],
      ['staff', 'manager', 'none'],
      ['client', 'user', 'edit'], // can't happen through the API
    ]) {
      const user = await users.create({
        firstName: key,
        lastName: 'Test',
        email: `${key}@example.com`,
        role,
        financeAccess,
      });
      ids[key] = String(user._id);
    }
  });

  afterAll(async () => {
    if (
      connection?.name === database &&
      /^weblaud_finance_test_[a-f0-9]{32}$/.test(database)
    ) {
      await connection.dropDatabase();
    }
    await app?.close();
  });

  afterEach(() => jest.restoreAllMocks());

  const as = (user: string) => {
    const agent = request(app.getHttpServer());
    const call =
      (method: 'get' | 'post' | 'patch') => (path: string, body?: object) => {
        const pending = agent[method](`/finance${path}`).set(
          'x-test-user',
          user,
        );
        return body ? pending.send(body) : pending;
      };
    return { get: call('get'), post: call('post'), patch: call('patch') };
  };

  const hosting = {
    type: 'expense',
    amount: 1000,
    currency: 'BDT',
    rate: 125,
    date: '2026-05-04',
    description: 'Hosting',
    category: 'Domain & Hosting',
  };
  const add = async (change: object = {}) =>
    (
      await as('editor')
        .post('/entries', { ...hosting, ...change })
        .expect(201)
    ).body;
  const historyOf = (entityId: string) =>
    audit.find({ entityId }).sort({ at: 1, _id: 1 }).lean();

  it('keeps a record of adding, editing, deleting and restoring', async () => {
    const entry = await add();
    const expenses = async () =>
      (await as('viewer').get('/report').expect(200)).body.now.expenses.bdt;
    expect(await expenses()).toBe(1000);

    await as('editor')
      .patch(`/entries/${entry._id}`, {
        ...hosting,
        amount: 10,
        currency: 'USD',
        version: 1,
      })
      .expect(200);
    expect(await expenses()).toBe(1250);

    await as('editor')
      .post(`/entries/${entry._id}/delete`, { version: 2, reason: 'Twice' })
      .expect(200);
    expect(await expenses()).toBe(0);
    const deleted = await as('viewer').get('/entries?show=deleted').expect(200);
    expect(deleted.body.items).toEqual([
      expect.objectContaining({
        _id: entry._id,
        deleteReason: 'Twice',
        deletedBy: expect.objectContaining({ name: 'editor Test' }),
      }),
    ]);

    await as('editor')
      .post(`/entries/${entry._id}/restore`, { version: 3 })
      .expect(200);
    expect(await expenses()).toBe(1250);

    const rows = await historyOf(entry._id);
    expect(rows.map((row) => row.action)).toEqual([
      'created',
      'updated',
      'deleted',
      'restored',
    ]);
    expect(rows[1]).toMatchObject({
      actorName: 'editor Test',
      ip: '203.0.113.5',
      before: { amount: 1000, currency: 'BDT' },
      after: { amount: 10, currency: 'USD' },
    });
    expect(rows[2]).toMatchObject({ after: null, reason: 'Twice' });

    const detail = await as('viewer').get(`/entries/${entry._id}`).expect(200);
    expect(detail.body.history).toHaveLength(4);
    expect(detail.body.history[0].action).toBe('restored');
    expect(detail.body.history[0]).not.toHaveProperty('ip');
  });

  it('changes nothing when the history row can not be written', async () => {
    const entry = await add();
    const before = await entries.findById(entry._id).lean();
    const count = await entries.countDocuments();
    const broken = jest
      .spyOn(audit, 'create')
      .mockRejectedValue(new Error('no space left on device') as never);

    await as('editor').post('/entries', hosting).expect(500);
    await as('editor')
      .patch(`/entries/${entry._id}`, { ...hosting, amount: 1, version: 1 })
      .expect(500);
    await as('editor')
      .post(`/entries/${entry._id}/delete`, { version: 1, reason: 'x' })
      .expect(500);
    await as('boss')
      .patch(`/access/${ids.staff}`, { access: 'view' })
      .expect(500);
    expect(broken).toHaveBeenCalledTimes(4);

    expect(await entries.countDocuments()).toBe(count);
    expect(await entries.findById(entry._id).lean()).toEqual(before);
    expect((await users.findById(ids.staff))?.financeAccess).toBe('none');
  });

  it('lets only one of two saves from the same version through', async () => {
    const entry = await add();
    const results = await Promise.all(
      [2000, 3000, 4000].map((amount) =>
        as('editor').patch(`/entries/${entry._id}`, {
          ...hosting,
          amount,
          version: 1,
        }),
      ),
    );
    expect(results.map((res) => res.status).sort()).toEqual([200, 409, 409]);

    const winner = results.find((res) => res.status === 200)!;
    const stored = await entries.findById(entry._id).lean();
    expect(stored).toMatchObject({ amount: winner.body.amount, version: 2 });
    expect(await historyOf(entry._id)).toHaveLength(2);
  });

  it('lets viewers read and nothing more, and everyone else neither', async () => {
    const entry = await add();
    const reads = [
      '/report',
      '/report?year=2026',
      '/entries',
      '/entries/export',
      `/entries/${entry._id}`,
      '/history',
      '/settings',
    ];
    const writes = () => [
      (who: string) => as(who).post('/entries', hosting),
      (who: string) =>
        as(who).patch(`/entries/${entry._id}`, { ...hosting, version: 1 }),
      (who: string) =>
        as(who).post(`/entries/${entry._id}/delete`, {
          version: 1,
          reason: 'x',
        }),
      (who: string) =>
        as(who).post(`/entries/${entry._id}/restore`, { version: 1 }),
      (who: string) => as(who).post('/people', { name: 'X', kind: 'worker' }),
      (who: string) => as(who).patch('/settings', { defaultRate: 1 }),
    ];
    const rows = await audit.countDocuments();

    for (const path of reads) await as('viewer').get(path).expect(200);
    for (const who of ['boss', 'staff', 'client']) {
      for (const path of reads) await as(who).get(path).expect(403);
    }
    for (const who of ['viewer', 'boss', 'staff', 'client']) {
      for (const write of writes()) await write(who).expect(403);
    }
    expect(await audit.countDocuments()).toBe(rows);
  });

  it('lets only admins give access, only to staff, and records it', async () => {
    for (const who of ['editor', 'viewer', 'staff', 'client']) {
      await as(who)
        .patch(`/access/${ids.staff}`, { access: 'edit' })
        .expect(403);
    }
    await as('boss')
      .patch(`/access/${ids.client}`, { access: 'view' })
      .expect(400);

    await as('staff').get('/report').expect(403);
    await as('boss')
      .patch(`/access/${ids.staff}`, { access: 'view' })
      .expect(200);
    await as('staff').get('/report').expect(200);
    await as('boss')
      .patch(`/access/${ids.staff}`, { access: 'none' })
      .expect(200);
    await as('staff').get('/report').expect(403);

    expect(await historyOf(ids.staff)).toEqual([
      expect.objectContaining({
        entity: 'access',
        actorName: 'boss Test',
        label: 'staff Test',
        before: { access: 'none' },
        after: { access: 'view' },
      }),
      expect.objectContaining({
        before: { access: 'view' },
        after: { access: 'none' },
      }),
    ]);
  });

  it('keeps people unique by name, and renames them everywhere', async () => {
    const person = (
      await as('editor')
        .post('/people', { name: '  Ali   Khan ', kind: 'partner' })
        .expect(201)
    ).body;
    expect(person).toMatchObject({ name: 'Ali Khan', active: true, note: '' });
    await as('editor')
      .post('/people', { name: 'ali khan', kind: 'worker' })
      .expect(409);
    const twice = await Promise.all(
      [1, 2].map(() =>
        as('editor').post('/people', { name: 'Bea', kind: 'worker' }),
      ),
    );
    expect(twice.map((res) => res.status).sort()).toEqual([201, 409]);

    const entry = await add({ person: person._id });
    await as('editor')
      .patch(`/people/${person._id}`, {
        name: 'Ali K',
        kind: 'former',
        active: false,
      })
      .expect(200);
    const list = await as('viewer')
      .get(`/entries?person=${person._id}`)
      .expect(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({
        _id: entry._id,
        person: { _id: person._id, name: 'Ali K' },
      }),
    ]);
    expect(await historyOf(person._id)).toHaveLength(2);
  });

  it('filters, searches and pages the list, and totals all of it', async () => {
    await add({
      description: 'Findable (a+b) one',
      amount: 100,
      date: '2025-11-02',
    });
    await add({
      description: 'Findable (a+b) two',
      amount: 200,
      date: '2025-12-02',
    });
    await add({
      type: 'income',
      description: 'Findable (a+b) client',
      amount: 10,
      currency: 'USD',
      date: '2025-12-30',
    });
    const list = async (query: string) =>
      (
        await as('viewer')
          .get(`/entries?q=${encodeURIComponent('(A+B)')}&${query}`)
          .expect(200)
      ).body;

    const page = await list('limit=2');
    expect(page.items.map((e) => e.description)).toEqual([
      'Findable (a+b) client',
      'Findable (a+b) two',
    ]);
    expect(page.meta).toEqual({ total: 3, page: 1, limit: 2, totalPages: 2 });
    expect(page.totals).toEqual({
      in: { bdt: 1250, usd: 10 },
      out: { bdt: 300, usd: 2.4 },
    });
    expect((await list('period=2025-11')).meta.total).toBe(1);
    expect((await list('period=2025')).meta.total).toBe(3);
    expect((await list('period=2026')).meta.total).toBe(0);
    expect((await list('type=income')).meta.total).toBe(1);
    expect((await list('person=company')).meta.total).toBe(2);
    expect((await list('type=income&person=company')).meta.total).toBe(0);
    await as('viewer').get('/entries?nonsense=1').expect(400);
    await as('viewer').get('/entries/not-an-id').expect(400);
    await as('viewer').get('/entries/000000000000000000000000').expect(404);
  });

  it('lists entries the import left undated until someone dates them', async () => {
    const by = { name: 'Import' };
    const entry = await entries.create({
      ...hosting,
      date: null,
      description: 'No date',
      createdBy: by,
      updatedBy: by,
    });
    const undated = async () =>
      (await as('viewer').get('/entries?show=undated').expect(200)).body.meta
        .total;
    expect(await undated()).toBe(1);
    await as('editor')
      .patch(`/entries/${entry._id}`, {
        ...hosting,
        description: 'No date',
        version: 1,
      })
      .expect(200);
    expect(await undated()).toBe(0);
    await as('editor')
      .patch(`/entries/${entry._id}`, {
        ...hosting,
        date: undefined,
        version: 2,
      })
      .expect(400);
  });

  it('exports the filtered list as CSV that a spreadsheet can not run', async () => {
    await add({
      description: '=HYPERLINK("http://example.com")',
      note: 'Évora',
      date: '2024-02-03',
    });
    const res = await as('viewer')
      .get('/entries/export?period=2024')
      .expect(200);
    const [header, row, ...rest] = res.text.replace(/^﻿/, '').split('\n');
    expect(res.text.startsWith('﻿')).toBe(true);
    expect(header).toBe(
      'Date,Month,Type,Description,Category,Person,Amount,Currency,BDT per USD,In BDT,In USD,Note,Deleted because',
    );
    expect(row).toBe(
      `2024-02-03,2024-02,expense,"'=HYPERLINK(""http://example.com"")",Domain & Hosting,Company,1000,BDT,125,1000,8,Évora,`,
    );
    expect(rest).toEqual([]);
    const none = await as('viewer')
      .get('/entries/export?period=2021')
      .expect(200);
    expect(none.text).toContain('Date,Month,Type');
  });

  it('remembers the default rate without touching existing entries', async () => {
    const entry = await add();
    await as('editor').patch('/settings', { defaultRate: 130.5 }).expect(200);
    await as('editor').patch('/settings', { defaultRate: 130.5 }).expect(200);
    expect(
      (await as('viewer').get('/settings').expect(200)).body,
    ).toMatchObject({
      defaultRate: 130.5,
      categories: expect.arrayContaining(['Other']),
    });
    expect((await entries.findById(entry._id))?.rate).toBe(125);
    expect(await audit.countDocuments({ entity: 'settings' })).toBe(1);
  });

  it('refuses to change or delete history, and still takes new rows', async () => {
    const rows = await audit.countDocuments();
    await expect(audit.deleteMany({})).rejects.toThrow(/never changed/);
    await expect(audit.updateMany({}, { actorName: 'x' })).rejects.toThrow(
      /never changed/,
    );
    await expect(entries.deleteMany({})).rejects.toThrow(/can't be deleted/);
    expect(await audit.countDocuments()).toBe(rows);

    // The bulkWrite hook has to let inserts through, not just block the rest.
    const sample = await audit.findOne().lean();
    const { _id, ...copy } = sample!;
    await audit.bulkWrite([{ insertOne: { document: copy as never } }]);
    expect(await audit.countDocuments()).toBe(rows + 1);
  });
});
