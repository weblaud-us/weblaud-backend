import {
  FinanceCurrency,
  FinanceEntryType,
  FinancePersonKind,
} from './finance.constants';

/**
 * Every finance total in one place: the API, the spreadsheet import and the
 * tests all go through buildFinanceReport, so there is only one definition of
 * "balance".
 *
 * The definitions are the ones the partners' spreadsheet used, so the figures
 * stay comparable: partner contributions count as revenue, and payments for
 * work count as money taken out, not as expenses. Both are reported on their
 * own lines too, for anyone who needs to regroup them.
 */
export interface Money {
  bdt: number;
  usd: number;
}

type Id = { toString(): string };

export interface ReportEntry {
  payerReviewRequired?: boolean;
  type: FinanceEntryType;
  amount: number;
  currency: FinanceCurrency;
  rate: number;
  month?: string | null;
  category?: string | null;
  person?: Id | null;
}

export interface ReportPerson {
  _id: Id;
  name: string;
  kind: FinancePersonKind;
  active: boolean;
  note?: string;
}

export interface Flows {
  operating: Money;
  reimbursements: Money;
  clientIncome: Money;
  contributions: Money;
  /** clientIncome + contributions */
  revenue: Money;
  expenses: Money;
  /** revenue − expenses */
  net: Money;
  withdrawals: Money;
  payouts: Money;
  /** withdrawals + payouts */
  takenOut: Money;
}

export interface FinanceReport {
  entryCount: number;
  reviewCount: number;
  /** 'all', 'custom', a calendar year or a month in YYYY-MM format. */
  period: string;
  /** Years that have entries, newest first. */
  years: string[];
  /** Entries without a month. They count in `now` and in the 'all' period only. */
  undated: number;
  /** Where things stand today. Never limited to the period. */
  now: Flows & {
    /** net − takenOut: what is left once everyone has been paid back. */
    balance: Money;
    /** Expenses people paid themselves, less what they got back. */
    owed: Money;
    /** balance + owed: what should be in the company's accounts right now. */
    cash: Money;
  };
  /** The period only. */
  flows: Flows;
  /** In calendar order without gaps; `month: null` collects undated entries. */
  months: Array<
    { month: string | null } & Pick<
      Flows,
      'revenue' | 'expenses' | 'net' | 'takenOut'
    >
  >;
  /** The period's expenses, largest first. `share` is 0–1. */
  categories: Array<{ category: string; total: Money; share: number }>;
  /** Expenses the company paid itself, all time. */
  paidByCompany: Money;
  /** Everyone, all time. */
  people: Array<{
    _id: string;
    name: string;
    kind: FinancePersonKind;
    active: boolean;
    note: string;
    contributed: Money;
    paidForCompany: Money;
    paidBack: Money;
    /** paidForCompany − paidBack. Below zero when too much was paid back. */
    owed: Money;
    withdrawn: Money;
    paidForWork: Money;
    /** withdrawn + paidForWork */
    takenOut: Money;
  }>;
}

const zero = (): Money => ({ bdt: 0, usd: 0 });
const plus = (a: Money, b: Money): Money => ({
  bdt: a.bdt + b.bdt,
  usd: a.usd + b.usd,
});
const minus = (a: Money, b: Money): Money => ({
  bdt: a.bdt - b.bdt,
  usd: a.usd - b.usd,
});

/** Two decimals, halves away from zero. The nudge undoes 1.005 being stored as 1.00499…; `|| 0` avoids −0. */
function round2(value: number): number {
  return (
    (Math.sign(value) * Math.round(Math.abs(value) * 100 + 1e-6)) / 100 || 0
  );
}

export function roundMoney({ bdt, usd }: Money): Money {
  return { bdt: round2(bdt), usd: round2(usd) };
}

/** What an entry is worth in both currencies, at the rate saved on it. Not rounded, so it can be added up. */
export function toMoney(
  entry: Pick<ReportEntry, 'amount' | 'currency' | 'rate'>,
): Money {
  return entry.currency === FinanceCurrency.USD
    ? { bdt: entry.amount * entry.rate, usd: entry.amount }
    : { bdt: entry.amount, usd: entry.amount / entry.rate };
}

/** Adds entries up at full precision. Round the result, never the parts. */
export function sumMoney(entries: ReportEntry[]): Money {
  return entries.reduce((sum, entry) => plus(sum, toMoney(entry)), zero());
}

const ofType = (entries: ReportEntry[], type: FinanceEntryType) =>
  sumMoney(entries.filter((entry) => entry.type === type));

function flowsOf(entries: ReportEntry[]): Flows {
  const clientIncome = ofType(entries, FinanceEntryType.INCOME);
  const contributions = ofType(entries, FinanceEntryType.CONTRIBUTION);
  const expenses = ofType(entries, FinanceEntryType.EXPENSE);
  const withdrawals = ofType(entries, FinanceEntryType.WITHDRAWAL);
  const payouts = ofType(entries, FinanceEntryType.PAYOUT);
  const revenue = plus(clientIncome, contributions);
  return {
    operating: minus(minus(clientIncome, expenses), payouts),
    reimbursements: ofType(entries, FinanceEntryType.REIMBURSEMENT),
    clientIncome,
    contributions,
    revenue,
    expenses,
    net: minus(revenue, expenses),
    withdrawals,
    payouts,
    takenOut: plus(withdrawals, payouts),
  };
}

function roundAll<T extends object>(figures: T): T {
  return Object.fromEntries(
    Object.entries(figures).map(([key, value]) => [
      key,
      roundMoney(value as Money),
    ]),
  ) as T;
}

function nextMonth(month: string): string {
  const [year, number] = month.split('-').map(Number);
  return number === 12
    ? `${year + 1}-01`
    : `${year}-${String(number + 1).padStart(2, '0')}`;
}

/** All twelve months of a year, or everything from the first entry to the last. */
function monthsIn(period: string, dated: string[]): string[] {
  if (period.length === 7) return [period];
  const sorted = [...dated].sort();
  const first = period === 'all' ? sorted[0] : `${period}-01`;
  const last = period === 'all' ? sorted[sorted.length - 1] : `${period}-12`;
  const months: string[] = [];
  for (let month = first; month && month <= last; month = nextMonth(month)) {
    months.push(month);
  }
  return months;
}

const KIND_ORDER = [
  FinancePersonKind.PARTNER,
  FinancePersonKind.WORKER,
  FinancePersonKind.FORMER,
];

/**
 * @param entries Everything that hasn't been deleted.
 * @param period A year, month, or 'all'.
 */
export function buildFinanceReport(
  entries: ReportEntry[],
  people: ReportPerson[],
  period = 'all',
): FinanceReport {
  const expenses = entries.filter(
    (entry) => entry.type === FinanceEntryType.EXPENSE,
  );
  const reimbursed = ofType(entries, FinanceEntryType.REIMBURSEMENT);
  const allTime = flowsOf(entries);
  const balance = minus(allTime.net, allTime.takenOut);
  const owed = minus(
    sumMoney(expenses.filter((entry) => entry.person)),
    reimbursed,
  );

  const dated = entries.flatMap((entry) => (entry.month ? [entry.month] : []));
  const undated = entries.filter((entry) => !entry.month);
  const inPeriod =
    period === 'all'
      ? entries
      : entries.filter((entry) => entry.month?.startsWith(period));

  const monthRow = (month: string | null, rows: ReportEntry[]) => {
    const { revenue, expenses: spent, net, takenOut } = flowsOf(rows);
    return { month, ...roundAll({ revenue, expenses: spent, net, takenOut }) };
  };
  const months = monthsIn(period, dated).map((month) =>
    monthRow(
      month,
      inPeriod.filter((entry) => entry.month === month),
    ),
  );
  if (period === 'all' && undated.length > 0) {
    months.push(monthRow(null, undated));
  }

  const periodExpenses = inPeriod.filter(
    (entry) => entry.type === FinanceEntryType.EXPENSE,
  );
  const periodSpend = sumMoney(periodExpenses).bdt;
  const categories = [
    ...new Set(periodExpenses.map((entry) => entry.category || 'Other')),
  ]
    .map((category) => {
      const total = sumMoney(
        periodExpenses.filter(
          (entry) => (entry.category || 'Other') === category,
        ),
      );
      return {
        category,
        total: roundMoney(total),
        share: periodSpend ? total.bdt / periodSpend : 0,
      };
    })
    .sort((a, b) => b.total.bdt - a.total.bdt);

  return {
    entryCount: entries.length,
    reviewCount: entries.filter((e) => !e.month || e.payerReviewRequired)
      .length,
    period,
    years: [...new Set(dated.map((month) => month.slice(0, 4)))]
      .sort()
      .reverse(),
    undated: undated.length,
    now: roundAll({ ...allTime, balance, owed, cash: plus(balance, owed) }),
    flows: roundAll(flowsOf(inPeriod)),
    months,
    categories,
    paidByCompany: roundMoney(
      sumMoney(expenses.filter((entry) => !entry.person)),
    ),
    people: [...people]
      .sort(
        (a, b) =>
          KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
          a.name.localeCompare(b.name),
      )
      .map((person) => {
        const id = String(person._id);
        const own = entries.filter(
          (entry) => entry.person && String(entry.person) === id,
        );
        const paidForCompany = ofType(own, FinanceEntryType.EXPENSE);
        const paidBack = ofType(own, FinanceEntryType.REIMBURSEMENT);
        const withdrawn = ofType(own, FinanceEntryType.WITHDRAWAL);
        const paidForWork = ofType(own, FinanceEntryType.PAYOUT);
        return {
          _id: id,
          name: person.name,
          kind: person.kind,
          active: person.active,
          note: person.note ?? '',
          ...roundAll({
            contributed: ofType(own, FinanceEntryType.CONTRIBUTION),
            paidForCompany,
            paidBack,
            owed: minus(paidForCompany, paidBack),
            withdrawn,
            paidForWork,
            takenOut: plus(withdrawn, paidForWork),
          }),
        };
      }),
  };
}
