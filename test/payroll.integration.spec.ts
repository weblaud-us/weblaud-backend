import 'reflect-metadata';
import { PDFDocument } from 'pdf-lib';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { MongooseModule } from '@nestjs/mongoose';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import * as clock from '../src/modules/work/calendar';
import { WorkStore } from '../src/modules/work/store';
import {
  workControllers,
  workProviders,
} from '../src/modules/work/work.module';
import { workModels, controlId } from '../src/modules/work/models';
import { FinanceModule } from '../src/modules/finance/finance.module';
import { AuditLogService } from '../src/modules/audit-log/audit-log.service';
import { NotificationService } from '../src/modules/notification/notification.service';
const dbName = 'weblaud_work_test_' + randomUUID().replaceAll('-', '');
let app: INestApplication, store: WorkStore;
const ids: Record<string, string> = {};
const notify = jest.fn();
const call = (who: string) => ({
  get: (path: string) =>
    request(app.getHttpServer()).get(path).set('x-test-user', who),
  put: (path: string, b: object) =>
    request(app.getHttpServer()).put(path).set('x-test-user', who).send(b),
  post: (path: string, b: object) =>
    request(app.getHttpServer()).post(path).set('x-test-user', who).send(b),
});
beforeAll(async () => {
  const mod = await Test.createTestingModule({
    imports: [
      MongooseModule.forRoot('mongodb://127.0.0.1:27018', {
        dbName,
        monitorCommands: true,
        serverSelectionTimeoutMS: 5000,
      }),
      MongooseModule.forFeature(workModels),
      FinanceModule,
    ],
    controllers: workControllers,
    providers: [
      ...workProviders,
      { provide: AuditLogService, useValue: { record: jest.fn() } },
      { provide: NotificationService, useValue: { notify } },
    ],
  }).compile();
  store = mod.get(WorkStore);
  app = mod.createNestApplication();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.use(async (req, _res, next) => {
    req.user = await store.users.findById(ids[req.headers['x-test-user']]);
    next();
  });
  await app.init();
  await Promise.all(Object.values(store.db.models).map((m) => m.init()));
  await store
    .model('WorkSettings')
    .create({ _id: controlId, cutover: true, enabled: true, posting: true });
  for (const k of ['A', 'B', 'R', 'O', 'C', 'D', 'E', 'F']) {
    const user = await store.users.create({
      role: ['A', 'C', 'D'].includes(k) ? 'admin' : 'employee',
      email: k + '@example.org',
      firstName: k,
      lastName: 'Work',
      hasActivated: true,
      isPartner: ['A', 'B', 'C', 'D'].includes(k),
    });
    ids[k] = String(user._id);
  }
});
afterAll(async () => {
  if (
    store?.db.name === dbName &&
    /^weblaud_work_test_[a-f0-9]{32}$/.test(dbName)
  )
    await store.db.dropDatabase();
  await app?.close();
});
it('reads three months once and keeps each employee, rate and month separate', async () => {
  const today = jest.spyOn(clock, 'todayIn').mockReturnValue('2024-01-11');
  try {
    const months = ['2023-12', '2023-11', '2023-10'];
    const people = await store.users.create(
      ['P', 'Q'].map((firstName) => ({
        firstName,
        lastName: 'Test',
        email: firstName + '@example.test',
        role: 'employee',
        hasActivated: true,
      })),
    );
    const [p, q] = people;
    for (const user of [p._id, q._id]) {
      await store.model('EmploymentProfile').create({
        user,
        startDate: '2023-10-01',
        endDate: '2023-12-31',
        firstPayrollMonth: '2023-10',
      });
      await store.model('EmploymentTerms').insertMany(
        ['2023-10', '2023-12'].map((effectiveMonth, index) => ({
          user,
          effectiveMonth,
          revision: index + 1,
          employmentType: 'remote',
          salary: {
            basic: (index + 1) * 10000,
            houseRent: 0,
            otherBenefits: 0,
          },
        })),
      );
      await store.model('TimesheetDay').insertMany(
        months.map((month, i) => ({
          user,
          month,
          date: new Date(month + '-01'),
          note: String(user),
          status: i === 1 ? 'draft' : 'submitted',
          minutes: 120 + i,
        })),
      );
    }
    const commands: string[] = [];
    const record = (event: { commandName: string }) =>
      commands.push(event.commandName);
    const client = store.db.getClient();
    client.on('commandStarted', record);
    try {
      const result = await app.get(WorkStore).periods(months, String(p._id));
      expect(commands.filter((c) => c === 'find')).toHaveLength(8);
      expect(result.map((ctx) => ctx.calendar.month)).toEqual(months);
      expect(result.map((ctx) => ctx.rows[0].snapshot.salary.basic)).toEqual([
        20000, 10000, 10000,
      ]);
      for (const [i, ctx] of result.entries()) {
        expect(ctx.rows).toHaveLength(1);
        expect(ctx.rows[0].entries).toMatchObject([
          { note: String(p._id), minutes: 120 + i },
        ]);
      }
    } finally {
      client.off('commandStarted', record);
    }
    const pending = await call('A').get('/timesheets/team/pending').expect(200);
    expect(pending.body).toEqual({ count: 4 });
    await call('R').get('/timesheets/team/pending').expect(403);
  } finally {
    today.mockRestore();
  }
});
it('keeps drafts private, locks reviewed months and atomically posts, replays and reverses payouts', async () => {
  const a = call('A'),
    r = call('R'),
    b = call('B');
  await r.get('/payroll').expect(403);
  await r.get('/finance/report').expect(403);
  await b.get('/finance/report').expect(200);
  await b.get('/payroll').expect(200);
  const m = '2024-11';
  for (const k of ['R', 'O'])
    await a
      .put('/users/' + ids[k] + '/employment', {
        revision: 0,
        startDate: m + '-01',
        endDate: null,
        firstPayrollMonth: m,
        terms: {
          effectiveMonth: m,
          employmentType: k === 'R' ? 'remote' : 'onsite',
          salary: { basic: 12500, houseRent: 6250, otherBenefits: 6250 },
        },
      })
      .expect(200);
  const path = '/timesheets/team/' + ids.R,
    review = async () => (await a.get(path + '?month=' + m).expect(200)).body;
  const write = (revision: number, action: string, note: string, date = '01') =>
    r.put('/timesheets/me/days/' + m + '-' + date, {
      revision,
      action,
      note,
      minutes: 480,
    });
  await write(0, 'save', 'private draft').expect(200);
  expect(JSON.stringify(await review())).not.toContain('private draft');
  await write(1, 'submit', 'Work').expect(200);
  const old = await review();
  await a
    .post(path + '/days/' + m + '-01/return', { revision: 2, note: 'Clarify' })
    .expect(201);
  await write(3, 'save', 'secret correction').expect(200);
  expect(JSON.stringify(await review())).not.toContain('secret correction');
  await write(4, 'submit', 'Revised work').expect(200);
  const approve = (state, acknowledgeExclusions = true) =>
    b.post(path + '/months/' + m + '/approve', {
      revision: state.revision,
      calculationRevision: state.calculationRevision,
      acknowledgeExclusions,
    });
  await approve(old.state).expect(409);
  const current = await review();
  await approve(current.state, false).expect(409);
  await approve(current.state).expect(201);
  await write(6, 'save', 'locked', '03').expect(409);
  const person = (
    await a
      .post('/finance/people', { name: 'Remote', kind: 'worker' })
      .expect(201)
  ).body;
  const rows = async () =>
    (await a.get('/payroll?month=' + m).expect(200)).body.rows;
  const pay = async (k: string, actor = a) => {
    const row = (await rows()).find((r) => r.user._id === ids[k]);
    const body = {
      revision: row.revision,
      calculationRevision: row.calculationRevision,
      requestId: randomUUID(),
      expectedAmount: row.computedAmount,
      financePerson: person._id,
      rate: 123,
      expectedRate: 123,
      paidOn: '2024-12-05',
    };
    return (extra = {}) =>
      actor.post('/payroll/' + ids[k] + '/months/' + m + '/pay', {
        ...body,
        ...extra,
      });
  };
  await (await pay('R', b))().expect(403);
  expect(await store.db.model('FinanceEntry').countDocuments()).toBe(0);
  const run = await pay('R');
  const results = await Promise.all([run(), run()]);
  expect(results.map((x) => x.status)).toEqual([200, 200]);
  const first = results[0].body;
  expect(first).toEqual(results[1].body);
  await run({ note: 'changed' }).expect(409);
  await a
    .post('/finance/entries/' + first.entryId + '/delete', {
      version: 1,
      reason: 'manual',
    })
    .expect(409);
  expect(await store.db.model('FinanceEntry').countDocuments()).toBe(1);
  const undo = (actor = call('C')) =>
    actor.post('/payroll/payments/' + first.paymentId + '/undo', {
      reason: 'Wrong date',
    });
  await undo(b).expect(403);
  const failedUndo = jest
    .spyOn(store, 'advance')
    .mockRejectedValueOnce(new Error('injected undo failure'));
  await undo().expect(500);
  failedUndo.mockRestore();
  await r.get('/payroll/me/' + m).expect(200);
  const pdfPath = '/payroll/me/' + m + '/pdf';
  const response = await r
    .get(pdfPath)
    .expect(200)
    .expect('Content-Type', /application\/pdf/);
  expect(response.headers['cache-control']).toContain('no-store');
  const payslip = await PDFDocument.load(response.body);
  expect(payslip.getAuthor()).toBe('WebLaud LLC');
  expect(payslip.getTitle()).toBe('Payslip');
  expect(payslip.getPageCount()).toBe(1);
  await b.get(pdfPath).expect(404);
  expect(
    await store.db.model('FinanceEntry').countDocuments({ deletedAt: null }),
  ).toBe(1);
  expect(
    await store
      .model('WorkMonth')
      .exists({ user: ids.R, month: m, payment: first.paymentId }),
  ).toBeTruthy();
  await undo().expect(200);
  await r.get('/payroll/me/' + m).expect(404);
  await r.get(pdfPath).expect(404);
  const replace = await pay('R');
  await replace().expect(200);
  await undo().expect(409);
  expect((await run()).body.status).toBe('voided');
  expect((await r.get('/payroll/me/' + m)).body.payslip.amount).toBe(1000); // November 2024 has five Fridays and 200 expected hours.
  const onsite = await pay('O');
  const fail = jest
    .spyOn(store, 'advance')
    .mockRejectedValueOnce(new Error('injected failure'));
  await onsite().expect(500);
  fail.mockRestore();
  expect(
    await store.db.model('FinanceEntry').countDocuments({ deletedAt: null }),
  ).toBe(1);
  const competing = await Promise.all([
    onsite(),
    onsite({ requestId: randomUUID() }),
  ]);
  expect(competing.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(
    await store.model('PayrollPayment').countDocuments({ status: 'paid' }),
  ).toBe(2);
  expect(
    await store.db
      .model('FinanceAudit')
      .countDocuments({ entity: 'entry', action: 'created' }),
  ).toBe(3);
  expect(
    notify.mock.calls.filter(([n]) => n.type === 'salary_paid'),
  ).toHaveLength(3);
});

it('previews effective revisions and keeps approved amounts frozen until another partner reopens', async () => {
  const a = call('A'),
    b = call('B'),
    m = '2025-02';
  const path = '/users/' + ids.B + '/employment';
  const data = {
    revision: 0,
    startDate: '2025-02-08',
    endDate: null,
    firstPayrollMonth: '2025-03',
    terms: {
      effectiveMonth: m,
      employmentType: 'remote',
      salary: { basic: 24000, houseRent: 0, otherBenefits: 0 },
    },
  };
  await a.put(path, { ...data, preview: true }).expect(200);
  expect((await a.get(path)).body.profile).toBeNull();
  await b.get(path).expect(403);
  await a.put(path, data).expect(200);
  await b
    .put('/timesheets/me/days/2025-02-07', {
      action: 'submit',
      revision: 0,
      minutes: 480,
      note: 'Early',
    })
    .expect(400);
  const date = '/timesheets/me/days/2025-02-08';
  await b
    .put(date, { action: 'submit', revision: 0, minutes: 480, note: 'Work' })
    .expect(200);
  await b.put(date, { action: 'withdraw', revision: 1 }).expect(409);
  await a
    .put(path, {
      ...data,
      revision: 1,
      terms: { ...data.terms, employmentType: 'onsite' },
    })
    .expect(409);
  const team = '/timesheets/team/' + ids.B;
  const review = async () =>
    (await a.get(team + '?month=' + m).expect(200)).body;
  const approve = async (who: typeof a, row) =>
    who.post(team + '/months/' + m + '/approve', {
      revision: row.state.revision,
      calculationRevision: row.state.calculationRevision,
      acknowledgeExclusions: true,
    });
  const old = await review();
  expect(old.computedAmount).toBe(1000);
  expect((await approve(b, old)).status).toBe(403);
  const settings = (await a.get('/payroll/settings?year=2025')).body;
  const holiday = {
    calendarRevision: settings.calendarRevision,
    name: 'Day off',
  };
  await a.put('/payroll/settings/holidays/2025-02-09', holiday).expect(200);
  await a.put('/payroll/settings/holidays/2025-02-10', holiday).expect(409);
  expect((await approve(a, old)).status).toBe(409);
  const updated = await review();
  expect(updated.computedAmount).toBe(1043);
  expect((await approve(a, updated)).status).toBe(201);
  const change = {
    ...data,
    revision: 1,
    terms: { ...data.terms, salary: { ...data.terms.salary, basic: 46000 } },
  };
  expect(
    (await a.put(path, { ...change, preview: true })).body.lockedMonths,
  ).toEqual([m]);
  await a.put(path, change).expect(200);
  const frozen = await review();
  expect(frozen.state.inputsChanged).toBe(true);
  expect(frozen.computedAmount).toBe(1043);
  const row = (await a.get('/payroll?month=' + m)).body.rows.find(
    (r) => r.user._id === ids.B,
  );
  expect(row.blocker).toBe('before-payroll-start');
  const reopen = team + '/months/' + m + '/reopen',
    reason = { reason: 'Terms corrected', revision: frozen.state.revision };
  await b.post(reopen, reason).expect(403);
  await a.post(reopen, reason).expect(201);
  expect((await review()).computedAmount).toBe(2000);
});

it('reconciles the November payroll with December Finance and individual payslips', async () => {
  const now = jest.spyOn(clock, 'todayIn').mockReturnValue('2026-12-16');
  try {
    const a = call('A'),
      r = call('E'),
      m = '2026-11';
    const salary = { basic: 12500, houseRent: 6250, otherBenefits: 6250 };
    for (const k of ['E', 'F']) {
      await a
        .put('/users/' + ids[k] + '/employment', {
          revision: 0,
          startDate: '2026-11-01',
          firstPayrollMonth: m,
          endDate: null,
          terms: {
            effectiveMonth: m,
            employmentType: k === 'E' ? 'remote' : 'onsite',
            salary,
          },
        })
        .expect(200);
    }
    for (let i = 1; i <= 20; i++)
      await r
        .put('/timesheets/me/days/' + m + '-' + String(i).padStart(2, '0'), {
          action: 'submit',
          minutes: 540,
          note: 'Work log',
          revision: i - 1,
        })
        .expect(200);
    const team = '/timesheets/team/' + ids.E;
    const { state, totals } = (await a.get(team + '?month=' + m)).body;
    expect(totals.submittedMinutes).toBe(10800);
    await a
      .post(team + '/months/' + m + '/approve', {
        revision: state.revision,
        calculationRevision: state.calculationRevision,
        acknowledgeExclusions: true,
      })
      .expect(201);
    const payroll = async () =>
      (await a.get('/payroll?month=' + m).expect(200)).body;
    for (const k of ['E', 'F']) {
      const row = (await payroll()).rows.find((r) => r.user._id === ids[k]);
      const person = (
        await a
          .post('/finance/people', { name: 'Payee ' + k, kind: 'worker' })
          .expect(201)
      ).body;
      const expectedAmount = k === 'E' ? 21635 : 26000;
      const data = {
        requestId: randomUUID(),
        revision: row.revision,
        calculationRevision: row.calculationRevision,
        expectedAmount,
        paidOn: '2026-12-05',
        financePerson: person._id,
        rate: 123,
        expectedRate: 123,
        ...(k === 'F' && { adjustment: 1000, adjustmentReason: 'Bonus' }),
      };
      await a
        .post('/payroll/' + ids[k] + '/months/' + m + '/pay', data)
        .expect(200);
      expect(
        (
          await call(k)
            .get('/payroll/me/' + m)
            .expect(200)
        ).body.payslip.amount,
      ).toBe(expectedAmount);
    }
    const ledger = (
      await a.get('/finance/entries?period=2026-12&type=payout').expect(200)
    ).body;
    expect(ledger.meta.total).toBe(2);
    expect(ledger.totals.out.bdt).toBe(47635);
    expect((await payroll()).totals.paid).toBe(47635);
  } finally {
    now.mockRestore();
  }
}, 20000);

it('serializes competing partner admin revocations and rejects self-management', async () => {
  const patch = (who: string, target: string, value: unknown = false) =>
    request(app.getHttpServer())
      .patch('/finance/access/' + ids[target])
      .set('x-test-user', who)
      .send({ isPartner: value });
  await patch('C', 'C').expect(403);
  await patch('D', 'C', 'false').expect(400);
  const responses = await Promise.all([patch('C', 'D'), patch('D', 'C')]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 403]);
  expect(
    await store.users.countDocuments({
      _id: { $in: [ids.C, ids.D] },
      isPartner: true,
    }),
  ).toBe(1);
});

it('separates employment downloads and approval requests from payroll endpoints', async () => {
  const admin = call('A'),
    employee = call('R'),
    other = call('O');
  const requestBody = {
    from: '2099-03-01',
    through: '2099-03-02',
    reviewer: ids.A,
    reason: 'Private request',
  };
  await employee.post('/work/services/request', requestBody).expect(201);
  const queue = (await admin.get('/work/services/leave').expect(200)).body
    .review;
  expect(queue[0].reason).toBe(requestBody.reason);
  await other
    .post('/work/services/decide', {
      id: queue[0].id,
      owner: ids.R,
      state: 'approved',
      decision: 'Wrong reviewer',
    })
    .expect(403);
  await admin
    .post('/work/services/decide', {
      id: queue[0].id,
      owner: ids.R,
      state: 'approved',
      decision: 'Covered',
    })
    .expect(201);
  const calendar = (
    await other.get('/work/services/calendar?month=2099-03').expect(200)
  ).body;
  expect(calendar.availability[0].name).toBe('R Work');
  expect(JSON.stringify(calendar)).not.toContain(requestBody.reason);
  const pdf = Buffer.from('%PDF-1.4\nPrivate document\n%%EOF');
  await request(app.getHttpServer())
    .post('/work/services/publish')
    .set('x-test-user', 'A')
    .field('owner', ids.R)
    .field('title', 'Employment letter')
    .attach('file', pdf, 'letter.pdf')
    .expect(201);
  const doc = (await employee.get('/work/services/documents').expect(200)).body
    .files[0];
  const path = '/work/services/documents/' + doc._id;
  await other.get(path).expect(404);
  expect((await employee.get(path).expect(200)).body).toEqual(pdf);
  expect(
    (await employee.get('/work/services/documents')).body.files[0].access,
  ).toHaveLength(1);
  await employee
    .post('/work/services/goal', {
      title: 'Review cycle',
      text: 'Private objective',
      requestId: 'abc123'.repeat(4),
      reviewer: ids.A,
      due: '2099-12-31',
    })
    .expect(201);
  expect((await admin.get('/work/services/reviews')).body.goals).toHaveLength(
    1,
  );
  expect((await other.get('/work/services/reviews')).body.goals).toHaveLength(
    0,
  );
});

it('keeps staff pages readable and blocks submissions while the workspace is paused or uninitialized', async () => {
  const settings = store.model('WorkSettings');
  const employee = call('R'),
    admin = call('A');
  const filter = { _id: controlId };
  const previous = await settings.findOne(filter).lean();
  try {
    for (const flags of [
      { enabled: false, cutover: true },
      { enabled: true, cutover: false },
    ]) {
      await settings.updateOne(filter, { $set: flags });
      await employee.get('/work/services/reviews').expect(200);
      await admin.get('/work/services/leave').expect(200);
      await employee
        .post('/work/services/request', {
          from: '2099-12-10',
          through: '2099-12-11',
          reason: 'Pause check',
          reviewer: ids.A,
        })
        .expect(503);
      for (const action of ['goal', 'review'])
        await employee.post('/work/services/' + action, {}).expect(503);
      for (const action of ['decide', 'announce', 'publish'])
        await admin.post('/work/services/' + action, {}).expect(503);
    }
  } finally {
    await settings.updateOne(filter, {
      $set: { enabled: previous!.enabled, cutover: previous!.cutover },
    });
  }
});
