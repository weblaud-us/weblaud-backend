import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import {
  FinanceEntryDto,
  UpdateFinanceEntryDto,
} from './dto/finance-entry.dto';
import { FinanceChange } from './finance-history.service';
import { FinanceService } from './finance.service';
import { FinanceCurrency, FinanceEntryType as Type } from './finance.constants';

/**
 * The rules for a single save. That a save and its history row really share
 * one transaction, and what happens when two people save at once, needs a
 * database: see test/finance.integration.spec.ts.
 */
const ali = { _id: new Types.ObjectId(), name: 'Ali' };
const actor = { id: new Types.ObjectId(), name: 'Edit Or', ip: '203.0.113.5' };

/** A query that resolves to `result` whatever is chained onto it. */
function query<T>(result: T) {
  const chain = {
    session: () => chain,
    lean: () => Promise.resolve(result),
    then: (resolve: (value: T) => unknown) =>
      Promise.resolve(result).then(resolve),
  };
  return chain;
}

function setup(stored: Record<string, unknown> | null = null) {
  const current = stored && {
    _id: new Types.ObjectId(),
    type: Type.EXPENSE,
    amount: 500,
    currency: FinanceCurrency.BDT,
    rate: 120,
    month: '2026-03',
    date: null,
    description: 'Hosting',
    category: 'Domain & Hosting',
    person: null,
    note: '',
    version: 4,
    deletedAt: null,
    ...stored,
  };
  const entries = {
    db: { collection: () => ({ findOne: async () => null }) },
    create: jest.fn(async ([doc]: any[]) => [
      { _id: new Types.ObjectId(), ...doc },
    ]),
    findById: jest.fn(() => query(current)),
    findOneAndUpdate: jest.fn(async (_filter, update) => ({
      ...current,
      ...update.$set,
    })),
  };
  const people = {
    findById: jest.fn((id: unknown) =>
      query(String(id) === String(ali._id) ? ali : null),
    ),
  };
  const rows: Array<FinanceChange<unknown>['row']> = [];
  const history = {
    save: async (_actor: unknown, change: any) => {
      const { saved, row } = await change({});
      rows.push(row);
      return saved;
    },
  };
  const service = new FinanceService(
    entries as any,
    people as any,
    history as any,
  );
  return { service, entries, rows };
}

const expense: FinanceEntryDto = {
  type: Type.EXPENSE,
  amount: 500,
  currency: FinanceCurrency.BDT,
  rate: 120,
  date: '2026-03-01',
  monthOnly: true,
  description: 'Hosting',
  category: 'Domain & Hosting',
};

describe('adding an entry', () => {
  it('stores what was entered, with who did it, and records it', async () => {
    const { service, entries, rows } = setup();
    await service.createEntry(
      { ...expense, date: '2026-03-14', monthOnly: false, note: 'Yearly' },
      actor,
    );
    const by = { user: actor.id, name: 'Edit Or' };
    expect(entries.create.mock.calls[0][0][0]).toEqual({
      type: Type.EXPENSE,
      amount: 500,
      currency: FinanceCurrency.BDT,
      rate: 120,
      month: '2026-03',
      date: new Date('2026-03-14T00:00:00.000Z'),
      description: 'Hosting',
      category: 'Domain & Hosting',
      person: null,
      note: 'Yearly',
      createdBy: by,
      updatedBy: by,
    });
    expect(rows).toEqual([
      expect.objectContaining({
        action: 'created',
        entity: 'entry',
        label: 'Hosting',
        before: null,
        after: expect.objectContaining({ amount: 500, date: '2026-03-14' }),
      }),
    ]);
  });

  it('keeps only the month when that is all anyone knows', async () => {
    const { service, entries } = setup();
    await service.createEntry(expense, actor);
    expect(entries.create.mock.calls[0][0][0]).toMatchObject({
      month: '2026-03',
      date: null,
    });
  });

  it.each([
    [Type.CONTRIBUTION, 'Choose who put the money in.'],
    [Type.WITHDRAWAL, 'Choose who took the money.'],
    [Type.PAYOUT, 'Choose who was paid.'],
    [Type.REIMBURSEMENT, 'Choose who was paid back.'],
  ])('needs a person for a %s', async (type, message) => {
    const { service, entries } = setup();
    await expect(
      service.createEntry({ ...expense, type }, actor),
    ).rejects.toThrow(new BadRequestException(message));
    await service.createEntry(
      { ...expense, type, person: String(ali._id) },
      actor,
    );
    // A category left over from switching the type is dropped.
    expect(entries.create.mock.calls[0][0][0]).toMatchObject({
      person: ali._id,
      category: null,
    });
  });

  it('takes a client payment without a person or category', async () => {
    const { service, entries } = setup();
    await service.createEntry(
      { ...expense, type: Type.INCOME, person: String(ali._id) },
      actor,
    );
    expect(entries.create.mock.calls[0][0][0]).toMatchObject({
      person: null,
      category: null,
    });
  });

  it('records who paid an expense by name', async () => {
    const { service, rows } = setup();
    await service.createEntry({ ...expense, person: String(ali._id) }, actor);
    expect(rows[0]?.after).toMatchObject({ person: 'Ali' });
  });

  it.each([
    ['an expense without a category', { category: undefined }],
    ['a person who is not on the list', { person: String(actor.id) }],
    ['no date', { date: undefined }],
    ['a day that does not exist', { date: '2026-02-30' }],
    ['a mistyped year', { date: '2062-03-01' }],
    ['a date before the company existed', { date: '1926-03-01' }],
  ])('refuses %s', async (_what, change) => {
    const { service, entries, rows } = setup();
    await expect(
      service.createEntry({ ...expense, ...change }, actor),
    ).rejects.toThrow(BadRequestException);
    expect(entries.create).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });
});

describe('editing an entry', () => {
  const edit = (change: Partial<UpdateFinanceEntryDto> = {}) => ({
    ...expense,
    version: 4,
    ...change,
  });

  it('records the entry before and after, and moves the version on', async () => {
    const { service, entries, rows } = setup({});
    await service.updateEntry('id', edit({ amount: 650 }), actor);
    expect(entries.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ version: 4 }),
      expect.objectContaining({ $inc: { version: 1 } }),
      expect.anything(),
    );
    expect(rows[0]).toMatchObject({
      action: 'updated',
      before: { amount: 500 },
      after: { amount: 650 },
    });
  });

  it('records nothing when nothing changed', async () => {
    const { service, entries, rows } = setup({});
    await service.updateEntry('id', edit(), actor);
    expect(entries.findOneAndUpdate).not.toHaveBeenCalled();
    expect(rows).toEqual([null]);
  });

  it('refuses a save that started from an older version', async () => {
    const { service, entries, rows } = setup({});
    await expect(
      service.updateEntry('id', edit({ version: 3, amount: 1 }), actor),
    ).rejects.toThrow(ConflictException);
    expect(entries.findOneAndUpdate).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it('refuses when the version moves on during the save', async () => {
    const { service, entries, rows } = setup({});
    entries.findOneAndUpdate.mockResolvedValueOnce(null as never);
    await expect(
      service.updateEntry('id', edit({ amount: 650 }), actor),
    ).rejects.toThrow(ConflictException);
    expect(rows).toEqual([]);
  });

  it('refuses to edit a deleted entry', async () => {
    const { service } = setup({ deletedAt: new Date() });
    await expect(
      service.updateEntry('id', edit({ amount: 650 }), actor),
    ).rejects.toThrow(/Restore it/);
  });

  it('lets an imported entry stay undated, but takes no date away', async () => {
    const undated = setup({ month: null });
    await undated.service.updateEntry(
      'id',
      edit({ date: undefined, amount: 650 }),
      actor,
    );
    expect(undated.rows[0]?.after).toMatchObject({ month: null, date: null });

    await expect(
      setup({}).service.updateEntry('id', edit({ date: undefined }), actor),
    ).rejects.toThrow('Choose a date.');
  });

  it('answers 404 for an entry that does not exist', async () => {
    await expect(
      setup().service.updateEntry('id', edit(), actor),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('deleting and restoring', () => {
  it('marks the entry with who and why, and records what it was', async () => {
    const { service, entries, rows } = setup({});
    await service.deleteEntry('id', { version: 4, reason: 'Twice' }, actor);
    expect(entries.findOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      deletedAt: expect.any(Date),
      deletedBy: { user: actor.id, name: 'Edit Or' },
      deleteReason: 'Twice',
    });
    expect(rows[0]).toMatchObject({
      action: 'deleted',
      before: { amount: 500 },
      after: null,
      reason: 'Twice',
    });
  });

  it('brings a deleted entry back', async () => {
    const { service, entries, rows } = setup({ deletedAt: new Date() });
    await service.restoreEntry('id', { version: 4 }, actor);
    expect(entries.findOneAndUpdate.mock.calls[0][1].$set).toMatchObject({
      deletedAt: null,
      deletedBy: null,
      deleteReason: null,
    });
    expect(rows[0]).toMatchObject({
      action: 'restored',
      before: null,
      after: { amount: 500 },
    });
  });

  it('refuses to do either twice, or from an older version', async () => {
    const reason = 'Twice';
    await expect(
      setup({ deletedAt: new Date() }).service.deleteEntry(
        'id',
        { version: 4, reason },
        actor,
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      setup({}).service.restoreEntry('id', { version: 4 }, actor),
    ).rejects.toThrow(ConflictException);
    await expect(
      setup({}).service.deleteEntry('id', { version: 3, reason }, actor),
    ).rejects.toThrow(ConflictException);
  });
});

describe('what the API accepts', () => {
  const problems = async (change: Record<string, unknown>) => {
    const dto = plainToInstance(
      FinanceEntryDto,
      { ...expense, ...change },
      { enableImplicitConversion: true },
    );
    const errors = await validate(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    return errors.map((error) => error.property);
  };

  it('takes a complete entry', async () => {
    expect(await problems({})).toEqual([]);
    expect(await problems({ amount: 8.78, rate: 122.75 })).toEqual([]);
  });

  it.each([
    ['amount', 0],
    ['amount', -5],
    ['amount', 1.005],
    ['amount', 'ten'],
    ['amount', null],
    ['rate', 0],
    ['rate', 123456],
    ['currency', 'EUR'],
    ['type', 'loan'],
    ['date', '14/03/2026'],
    ['description', '   '],
    ['description', 'x'.repeat(201)],
    ['category', 'x'.repeat(61)],
    ['person', 'Ali'],
    ['version', 1], // only an edit has one
    ['deletedAt', null],
    ['createdBy', { name: 'Someone else' }],
  ])('refuses %s: %p', async (field, value) => {
    expect(await problems({ [field]: value })).toEqual([field]);
  });
});
