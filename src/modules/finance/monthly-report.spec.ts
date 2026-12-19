import { Types } from 'mongoose';
import {
  FinanceCurrency as Currency,
  FinanceEntryType as Type,
  FinancePersonKind,
} from './finance.constants';
import { closedMonths, monthlySnapshot, type Ledger } from './monthly-report';

describe('monthly finance statements', () => {
  const person = new Types.ObjectId();
  const people = [
    {
      _id: person,
      name: 'Member',
      kind: FinancePersonKind.PARTNER,
      active: true,
      note: 'private note',
    },
  ];
  const row = (
    type: Type,
    amount: number,
    month: string | null,
    personal = false,
  ) => ({
    _id: new Types.ObjectId(),
    type,
    amount,
    month,
    person: personal ? person : null,
    rate: 100,
    currency: Currency.BDT,
    date: null,
    category: type === Type.EXPENSE ? 'Equipment' : null,
    description: 'Sample',
  });
  const ledger: Ledger = {
    people,
    obligations: [],
    entries: [
      row(Type.CONTRIBUTION, 500, '2024-12', true),
      row(Type.EXPENSE, 100, '2024-12', true),
      row(Type.INCOME, 1000, '2025-01'),
      row(Type.EXPENSE, 200, '2025-01'),
      row(Type.EXPENSE, 30, '2025-01', true),
      row(Type.REIMBURSEMENT, 50, '2025-01', true),
      row(Type.WITHDRAWAL, 300, '2025-01', true),
      row(Type.PAYOUT, 125, '2025-01', true),
      row(Type.PAYOUT, 450, '2025-02', true),
    ],
  };
  it('uses Dhaka midnight and skips the open month', () => {
    expect(closedMonths('2024-12', new Date('2025-01-31T17:59:59Z'))).toEqual([
      '2024-12',
    ]);
    expect(closedMonths('2024-12', new Date('2025-01-31T18:00:00Z'))).toEqual([
      '2024-12',
      '2025-01',
    ]);
  });
  it('carries closing balances forward and keeps operating and fund movements separate', () => {
    const previous = monthlySnapshot('2024-12', ledger);
    const { opening, report, entries } = monthlySnapshot('2025-01', ledger);
    expect(opening).toMatchObject({
      balance: previous.report.now.balance,
      owed: { bdt: 100 },
      cash: { bdt: 500 },
    });
    expect(report.flows).toMatchObject({
      operating: { bdt: 645 },
      net: { bdt: 770 },
      takenOut: { bdt: 425 },
      reimbursements: { bdt: 50 },
    });
    expect(report.now).toMatchObject({
      balance: { bdt: 745 },
      owed: { bdt: 80 },
      cash: { bdt: 825 },
    });
    expect(report.paidByCompany.bdt).toBe(200);
    expect(report.people[0]).toMatchObject({
      contributed: { bdt: 0 },
      paidForCompany: { bdt: 30 },
      paidBack: { bdt: 50 },
      owed: { bdt: 80 },
      note: '',
    });
    expect(entries).toHaveLength(6);
    const empty = monthlySnapshot('2025-03', ledger);
    expect(empty.entries).toHaveLength(0);
    expect(empty.opening.balance).toEqual(empty.report.now.balance);
  });
  it('keeps unrelated new people out of earlier reports and carries debts through quiet months', () => {
    const worker = {
      ...people[0],
      _id: new Types.ObjectId(),
      name: 'Later hire',
    };
    const prior = monthlySnapshot('2025-03', ledger);
    expect(prior.report.people[0].owed.bdt).toBe(80);
    expect(
      monthlySnapshot('2025-03', { ...ledger, people: [...people, worker] }),
    ).toEqual(prior);
  });
  it('surfaces unknown months and unconfirmed past payers but excludes future flags', () => {
    const pending = {
      ...ledger,
      entries: [
        ...ledger.entries,
        row(Type.INCOME, 10, null),
        { ...row(Type.EXPENSE, 2, '2024-12'), payerReviewRequired: true },
        { ...row(Type.EXPENSE, 3, '2025-03'), payerReviewRequired: true },
      ],
    };
    const view = monthlySnapshot('2025-01', pending);
    expect(view.issues.map((i) => i.reason)).toEqual([
      'Assign a month',
      'Confirm who paid',
    ]);
    expect(view.report.flows.clientIncome.bdt).toBe(1000);
  });
});
