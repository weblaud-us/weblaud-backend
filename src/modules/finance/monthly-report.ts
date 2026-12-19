import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { todayIn } from '../work/calendar';
import { obligationAt } from './finance-fund';
import {
  buildFinanceReport,
  roundMoney,
  toMoney,
  type FinanceReport,
  type Flows,
  type Money,
  type ReportPerson,
} from './finance-report';
import type { FinanceEntry } from './schemas/finance-entry.schema';
import type { FinanceObligation } from './schemas/finance-obligation.schema';

type LedgerRow = Pick<
  FinanceEntry,
  | 'type'
  | 'amount'
  | 'currency'
  | 'rate'
  | 'category'
  | 'person'
  | 'month'
  | 'date'
  | 'description'
  | 'clientSource'
  | 'payerReviewRequired'
> & { _id: Types.ObjectId };
export type Ledger = {
  entries: LedgerRow[];
  people: ReportPerson[];
  obligations: FinanceObligation[];
};
export type MonthlyEntry = Pick<
  LedgerRow,
  | 'type'
  | 'description'
  | 'month'
  | 'amount'
  | 'currency'
  | 'rate'
  | 'category'
  | 'clientSource'
> & {
  _id: string;
  date: string | null;
  value: Money;
  person: { _id: string; name: string } | null;
  note: string;
};
export interface MonthlySummary {
  month: string;
  version: number;
  publishedAt: string | null;
  hasDraft: boolean;
  stale: boolean;
  blocked: number;
}
export interface MonthlySnapshot {
  opening: Pick<FinanceReport['now'], 'balance' | 'cash' | 'owed'>;
  report: FinanceReport;
  previous: Flows;
  entries: MonthlyEntry[];
  issues: Array<{ id: string; description: string; reason: string }>;
  obligations: Array<{
    title: string;
    status: string;
    amount: number;
    currency: string;
  }>;
}
export interface MonthlyDetail extends MonthlySummary, MonthlySnapshot {
  isDraft: boolean;
  revision: string;
  commentary: string;
  publisher: string | null;
  versions: number[];
}

export function shiftMonth(month: string, offset: number) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export function closedMonths(first: string, now = new Date()) {
  const months: string[] = [];
  const openMonth = todayIn(now).slice(0, 7);
  for (let m = first; m < openMonth; m = shiftMonth(m, 1)) months.push(m);
  return months;
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Only dated rows through the close contribute to this statement. Unknown
 * months may affect even its opening balance, so they block publication. */
export function monthlySnapshot(
  month: string,
  ledger: Ledger,
): MonthlySnapshot {
  const { entries, people, obligations } = ledger;
  const through = entries.filter((e) => e.month && e.month <= month);
  const current = through.filter((e) => e.month === month);
  const previousMonth = shiftMonth(month, -1);
  const earlier = through.filter((e) => e.month !== month);
  const names = new Map(people.map((p) => [String(p._id), p.name]));
  const issues = entries.flatMap((e) => {
    const reason = !e.month
      ? 'Assign a month'
      : e.month <= month && e.payerReviewRequired
        ? 'Confirm who paid'
        : null;
    return reason
      ? [{ id: String(e._id), description: e.description, reason }]
      : [];
  });
  const { balance, owed, cash } = buildFinanceReport(
    earlier,
    [],
    previousMonth,
  ).now;
  const closing = buildFinanceReport(through, people, month);
  const report = buildFinanceReport(current, people, month);
  report.now = closing.now;
  // Adding a future participant must not invalidate an earlier statement.
  const activeIds = new Set(
    current.flatMap((e) => (e.person ? [String(e.person)] : [])),
  );
  const closingOwed = new Map(closing.people.map((p) => [p._id, p.owed]));
  report.people = report.people.flatMap((p) => {
    const due = closingOwed.get(p._id)!;
    return activeIds.has(p._id) || due.bdt || due.usd
      ? [{ ...p, note: '', owed: due }]
      : [];
  });
  const previous = buildFinanceReport(
    earlier.filter((e) => e.month === previousMonth),
    [],
  ).flows;
  return {
    opening: { balance, owed, cash },
    report,
    previous,
    issues,
    obligations: obligations.flatMap((item) => {
      if (item.month > month || item.kind === 'note') return [];
      const { remaining, paid, settled } = obligationAt(item, through, month);
      if (settled) return [];
      const name = item.person && names.get(String(item.person));
      return [
        {
          title: [name, item.description].filter(Boolean).join(' · '),
          amount: remaining,
          currency: item.currency,
          status: paid ? 'Partially paid' : 'Outstanding',
        },
      ];
    }),
    // Deliberately omit private notes, audit data and live account fields.
    entries: current.map((e) => ({
      _id: String(e._id),
      type: e.type,
      description: e.description,
      month: e.month,
      date: e.date?.toISOString().slice(0, 10) ?? null,
      category: e.category,
      amount: e.amount,
      rate: e.rate,
      currency: e.currency,
      value: roundMoney(toMoney(e)),
      clientSource: e.clientSource ?? null,
      note: '',
      person: e.person
        ? {
            _id: String(e.person),
            name: names.get(String(e.person)) ?? 'Unknown person',
          }
        : null,
    })),
  };
}
