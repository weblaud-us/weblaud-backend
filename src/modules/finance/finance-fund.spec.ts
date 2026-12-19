import { Types } from 'mongoose';
import { FinanceCurrency, FinanceEntryType as Type } from './finance.constants';
import { fundLedger, matchesObligation, obligationAt } from './finance-fund';
import { buildFinanceReport } from './finance-report';
import { FinanceFundService } from './finance-fund.service';
import type { FinanceChange } from './finance-history.service';

const person = new Types.ObjectId();
const first = new Types.ObjectId();
const second = new Types.ObjectId();
const entry = (
  type: Type,
  amount: number,
  month: string | null = '2026-01',
) => ({
  _id: new Types.ObjectId(),
  type,
  amount,
  month,
  person,
  currency: FinanceCurrency.BDT,
  rate: 123,
  description: 'Entry',
  date: null,
  deletedAt: null,
});
const item = {
  kind: 'contribution' as const,
  amount: 20,
  currency: FinanceCurrency.BDT,
  person,
  month: '2026-01',
  payments: [first, second],
  settledMonth: null,
};

describe('Company Fund', () => {
  it('links and unlinks one existing transaction with audited, versioned changes', async () => {
    const payment = entry(Type.CONTRIBUTION, 8.33);
    const current = {
      ...item,
      _id: new Types.ObjectId(),
      version: 1,
      description: 'November contribution',
      payments: [] as Types.ObjectId[],
      save: jest.fn(),
    };
    const rows: FinanceChange<unknown>['row'][] = [];
    const actor = { name: 'Admin' };
    const service = new FinanceFundService(
      {
        findById: () => ({ session: () => current }),
        exists: () => ({ session: () => current.payments.length > 0 }),
      } as never,
      {
        find: () => ({
          session: () => ({
            lean: () => (current.payments.length ? [payment] : []),
          }),
        }),
        findById: () => ({ session: () => ({ lean: () => payment }) }),
      } as never,
      {} as never,
      {
        save: async (
          _: unknown,
          change: (session: object) => Promise<FinanceChange<unknown>>,
        ) => {
          const { saved, row } = await change({});
          rows.push(row);
          return saved;
        },
      } as never,
    );
    const id = String(current._id);
    const link = {
      operation: 'link' as const,
      payment: String(payment._id),
      version: 1,
    };
    await service.settle(id, link, actor);
    expect(current.payments).toEqual([payment._id]);
    expect(current.version).toBe(2);
    await expect(service.settle(id, link, actor)).rejects.toThrow('changed');
    await expect(
      service.settle(id, { ...link, version: 2 }, actor),
    ).rejects.toThrow('already been linked');
    await expect(
      service.settle(
        id,
        {
          ...link,
          operation: 'unlink',
          version: 2,
        },
        actor,
      ),
    ).rejects.toThrow('Explain');
    await service.settle(
      id,
      {
        ...link,
        operation: 'unlink',
        version: 2,
        reason: 'Wrong month',
      },
      actor,
    );
    expect(current.payments).toEqual([]);
    expect(current.version).toBe(3);
    expect(rows.map((row) => row?.after?.payments)).toEqual([
      [String(payment._id)],
      [],
    ]);
    expect(current.save).toHaveBeenCalledTimes(2);
  });
  it('agrees with the live ledger for expenses, distributions, payments, reimbursements and undated money', () => {
    const rows = [
      entry(Type.INCOME, 500),
      entry(Type.CONTRIBUTION, 20),
      entry(Type.EXPENSE, 15),
      {
        ...entry(Type.EXPENSE, 1),
        currency: FinanceCurrency.USD,
        person: null,
      },
      entry(Type.REIMBURSEMENT, 10),
      entry(Type.WITHDRAWAL, 8),
      entry(Type.PAYOUT, 12, null),
    ];
    const result = fundLedger(rows);
    const report = buildFinanceReport(rows, []);
    expect(result.balance).toEqual(report.now.balance);
    expect(result.cash).toEqual(report.now.cash);
    expect(result.balance.bdt).toBe(362);
    expect(result.cash.bdt).toBe(367);
    expect(result.rows[0].balance).toBeNull();
    expect(result.rows[1].balance?.bdt).toBe(374);
    expect(
      result.rows.find((e) => e.type === Type.REIMBURSEMENT)?.change.bdt,
    ).toBe(0);
  });

  it('recognises partial and full settlements only in the paid months', () => {
    const entries = [
      { _id: first, month: '2026-01', amount: 13.99 },
      { _id: second, month: '2026-02', amount: 6.01 },
    ];
    expect(obligationAt(item, entries, '2026-01')).toEqual({
      paid: 13.99,
      remaining: 6.01,
      settled: false,
    });
    expect(obligationAt(item, entries, '2026-02')).toEqual({
      paid: 20,
      remaining: 0,
      settled: true,
    });
    expect(
      obligationAt(item, [entries[0], { ...entries[1], deletedAt: new Date() }])
        .remaining,
    ).toBe(6.01);
    expect(
      obligationAt({ ...item, settledMonth: '2026-02' }, [], '2026-01')
        .remaining,
    ).toBe(20);
    expect(
      obligationAt({ ...item, settledMonth: '2026-02' }, [], '2026-02')
        .remaining,
    ).toBe(0);
    expect(
      obligationAt({ ...item, kind: 'note' }, [], '2026-01').remaining,
    ).toBe(0);
  });

  it('only links a dated payment of the right type, person, currency and size', () => {
    const payment = entry(Type.CONTRIBUTION, 20);
    expect(matchesObligation(item, 20, payment)).toBe(true);
    expect(
      matchesObligation({ ...item, kind: 'advance' }, 20, {
        ...payment,
        type: Type.REIMBURSEMENT,
      }),
    ).toBe(true);
    expect(matchesObligation(item, 19.99, payment)).toBe(false);
    for (const invalid of [
      { type: Type.PAYOUT },
      { currency: FinanceCurrency.USD },
      { person: new Types.ObjectId() },
      { month: null },
      { month: '2025-12' },
      { deletedAt: new Date() },
    ]) {
      expect(matchesObligation(item, 20, { ...payment, ...invalid })).toBe(
        false,
      );
    }
  });
});
