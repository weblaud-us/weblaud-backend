import {
  buildFinanceReport,
  ReportEntry,
  ReportPerson,
  roundMoney,
  toMoney,
} from './finance-report';
import {
  FinanceCurrency,
  FinanceEntryType as Type,
  FinancePersonKind,
} from './finance.constants';

// Made-up people and amounts. Real figures never belong in this repository.
const people: ReportPerson[] = [
  {
    _id: 'w',
    name: 'Worker',
    kind: FinancePersonKind.WORKER,
    active: true,
  },
  { _id: 'b', name: 'Bea', kind: FinancePersonKind.PARTNER, active: true },
  { _id: 'a', name: 'Ali', kind: FinancePersonKind.PARTNER, active: true },
];

function entry(
  type: Type,
  amount: number,
  more: Partial<ReportEntry> = {},
): ReportEntry {
  return {
    type,
    amount,
    currency: FinanceCurrency.BDT,
    rate: 100,
    month: '2030-01',
    ...more,
  };
}

const usd = { currency: FinanceCurrency.USD };

describe('toMoney', () => {
  it('converts both ways at the rate saved on the entry', () => {
    expect(toMoney(entry(Type.INCOME, 50, { ...usd, rate: 120 }))).toEqual({
      bdt: 6000,
      usd: 50,
    });
    expect(toMoney(entry(Type.INCOME, 6000, { rate: 120 }))).toEqual({
      bdt: 6000,
      usd: 50,
    });
  });
});

describe('roundMoney', () => {
  it('rounds halves away from zero and never returns -0', () => {
    expect(roundMoney({ bdt: 1.005, usd: -1.005 })).toEqual({
      bdt: 1.01,
      usd: -1.01,
    });
    expect(Object.is(roundMoney({ bdt: -0.001, usd: 0 }).bdt, 0)).toBe(true);
  });
});

describe('buildFinanceReport', () => {
  const entries = [
    entry(Type.INCOME, 1000, usd), // 100,000
    entry(Type.CONTRIBUTION, 20_000, { person: 'a' }),
    entry(Type.EXPENSE, 30_000, { person: 'a', category: 'Equipment' }),
    entry(Type.EXPENSE, 100, {
      ...usd,
      person: 'b',
      category: 'AI Tools',
      month: '2030-03',
    }), // 10,000
    entry(Type.EXPENSE, 5_000, { category: 'AI Tools', month: '2031-02' }),
    entry(Type.WITHDRAWAL, 15_000, { person: 'a', month: null }),
    entry(Type.PAYOUT, 7_000, { person: 'w', month: null }),
    entry(Type.REIMBURSEMENT, 12_000, { person: 'a', month: '2030-03' }),
  ];
  const report = buildFinanceReport(entries, people);

  it('counts contributions as revenue, and payments for work as taken out', () => {
    expect(report.now.clientIncome.bdt).toBe(100_000);
    expect(report.now.contributions.bdt).toBe(20_000);
    expect(report.now.revenue.bdt).toBe(120_000);
    expect(report.now.expenses.bdt).toBe(45_000);
    expect(report.now.net.bdt).toBe(75_000);
    expect(report.now.takenOut.bdt).toBe(22_000);
    expect(report.now.balance).toEqual({ bdt: 53_000, usd: 530 });
  });

  it('owes people what they spent, less what they got back', () => {
    const [ali, bea, worker] = report.people;
    expect([ali.name, bea.name, worker.name]).toEqual(['Ali', 'Bea', 'Worker']);
    expect(ali).toMatchObject({
      contributed: { bdt: 20_000, usd: 200 },
      paidForCompany: { bdt: 30_000, usd: 300 },
      paidBack: { bdt: 12_000, usd: 120 },
      owed: { bdt: 18_000, usd: 180 },
      withdrawn: { bdt: 15_000, usd: 150 },
      takenOut: { bdt: 15_000, usd: 150 },
    });
    expect(bea.owed.bdt).toBe(10_000);
    expect(worker.paidForWork.bdt).toBe(7_000);
    expect(report.now.owed.bdt).toBe(28_000);
    expect(report.paidByCompany.bdt).toBe(5_000);
  });

  it('says how much cash there should be: money in, less money that left', () => {
    const left = 5_000 + 15_000 + 7_000 + 12_000; // paid by the company, taken, paid for work, paid back
    expect(report.now.cash.bdt).toBe(120_000 - left);
  });

  it('does not change the balance when someone is paid back', () => {
    const without = buildFinanceReport(
      entries.filter((e) => e.type !== Type.REIMBURSEMENT),
      people,
    );
    expect(without.now.balance).toEqual(report.now.balance);
    expect(without.now.cash.bdt).toBe(report.now.cash.bdt + 12_000);
  });

  it('lists every month between the first and the last, then the undated', () => {
    expect(report.months).toHaveLength(15);
    expect(report.months[0]).toMatchObject({
      month: '2030-01',
      revenue: { bdt: 120_000 },
      expenses: { bdt: 30_000 },
      net: { bdt: 90_000 },
    });
    expect(report.months[1]).toMatchObject({
      month: '2030-02',
      net: { bdt: 0 },
    });
    expect(report.months[13].month).toBe('2031-02');
    expect(report.months[14]).toMatchObject({
      month: null,
      takenOut: { bdt: 22_000 },
    });
    expect(report.undated).toBe(2);
    expect(report.years).toEqual(['2031', '2030']);
  });

  it('limits the period figures to a year, but not where things stand now', () => {
    const year = buildFinanceReport(entries, people, '2030');
    expect(year.months.map((m) => m.month)).toEqual(
      Array.from(
        { length: 12 },
        (_, i) => `2030-${String(i + 1).padStart(2, '0')}`,
      ),
    );
    expect(year.flows.expenses.bdt).toBe(40_000);
    expect(year.flows.takenOut.bdt).toBe(0); // the undated ones belong to no year
    expect(year.now).toEqual(report.now);
    expect(year.people).toEqual(report.people);
  });

  it('splits the period’s expenses by category, largest first', () => {
    const { categories } = buildFinanceReport(entries, people, '2030');
    expect(categories).toEqual([
      {
        category: 'Equipment',
        total: { bdt: 30_000, usd: 300 },
        share: 0.75,
      },
      { category: 'AI Tools', total: { bdt: 10_000, usd: 100 }, share: 0.25 },
    ]);
  });

  it('keeps old totals when a later entry uses another rate', () => {
    const later = buildFinanceReport(
      [...entries, entry(Type.INCOME, 10, { ...usd, rate: 130 })],
      people,
    );
    expect(later.now.revenue).toEqual({ bdt: 121_300, usd: 1_210 });
  });

  it('rounds the total, not the entries', () => {
    // 1 BDT at 3 BDT per USD is 0.3333…; rounded one by one, three make 0.99.
    const thirds = Array.from({ length: 3 }, () =>
      entry(Type.INCOME, 1, { rate: 3 }),
    );
    expect(buildFinanceReport(thirds, []).now.revenue.usd).toBe(1);
  });

  it('copes with no entries at all', () => {
    const empty = buildFinanceReport([], people);
    expect(empty.months).toEqual([]);
    expect(empty.categories).toEqual([]);
    expect(empty.now.balance).toEqual({ bdt: 0, usd: 0 });
    expect(buildFinanceReport([], [], '2030').months).toHaveLength(12);
  });
});
