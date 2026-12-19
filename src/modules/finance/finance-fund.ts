import { FinanceEntryType } from './finance.constants';
import { roundMoney, toMoney } from './finance-report';
import type { FinanceEntry } from './schemas/finance-entry.schema';
import type { FinanceObligation } from './schemas/finance-obligation.schema';

type Payment = {
  _id: unknown;
  amount: number;
  month?: string | null;
  deletedAt?: Date | null;
};
type Commitment = Pick<
  FinanceObligation,
  'kind' | 'month' | 'amount' | 'payments' | 'settledMonth'
>;

/** Linked entries use the commitment currency. A later settlement must not
 * affect an earlier statement, even if that statement is regenerated today. */
export function obligationAt(
  item: Commitment,
  entries: readonly Payment[],
  throughMonth?: string,
) {
  const ids = new Set(item.payments.map(String));
  const paidCents = entries.reduce((total, e) => {
    if (
      !ids.has(String(e._id)) ||
      e.deletedAt ||
      !e.month ||
      (throughMonth && e.month > throughMonth)
    ) {
      return total;
    }
    return total + Math.round(e.amount * 100);
  }, 0);
  const closed =
    !!item.settledMonth && (!throughMonth || item.settledMonth <= throughMonth);
  const outstanding = Math.max(0, Math.round(item.amount * 100) - paidCents);
  const settled = closed || (item.kind !== 'note' && outstanding === 0);
  return {
    paid: paidCents / 100,
    remaining:
      settled ||
      item.kind === 'note' ||
      (throughMonth && item.month > throughMonth)
        ? 0
        : outstanding / 100,
    settled,
  };
}

type MatchingEntry = Pick<
  FinanceEntry,
  'month' | 'person' | 'currency' | 'type' | 'amount' | 'deletedAt'
>;

/** Only existing, same-person, same-currency entries can settle a commitment. */
export function matchesObligation(
  item: Pick<FinanceObligation, 'kind' | 'month' | 'person' | 'currency'>,
  remaining: number,
  entry: MatchingEntry,
) {
  return (
    item.kind !== 'note' &&
    !entry.deletedAt &&
    !!entry.month &&
    entry.month >= item.month &&
    !!item.person &&
    String(entry.person) === String(item.person) &&
    item.currency === entry.currency &&
    entry.amount <= remaining &&
    entry.type ===
      (item.kind === 'advance'
        ? FinanceEntryType.REIMBURSEMENT
        : FinanceEntryType.CONTRIBUTION)
  );
}

type FundEntry = Pick<
  FinanceEntry,
  | 'date'
  | 'month'
  | 'type'
  | 'description'
  | 'person'
  | 'amount'
  | 'currency'
  | 'rate'
> & { _id: unknown };

/** Compute running fund and expected cash independently. A reimbursement
 * releases a reserve, so it reduces cash without expensing the same cost twice. */
export function fundLedger(entries: readonly FundEntry[]) {
  const sorted = [...entries].sort(
    (a, b) =>
      (a.month ?? '9999-99').localeCompare(b.month ?? '9999-99') ||
      (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) ||
      String(a._id).localeCompare(String(b._id)),
  );
  const balance = { bdt: 0, usd: 0 };
  const cash = { bdt: 0, usd: 0 };
  const rows = sorted.map((entry) => {
    const inflow =
      entry.type === FinanceEntryType.INCOME ||
      entry.type === FinanceEntryType.CONTRIBUTION;
    const sign = inflow ? 1 : -1;
    const fundSign = entry.type === FinanceEntryType.REIMBURSEMENT ? 0 : sign;
    const cashSign =
      entry.type === FinanceEntryType.EXPENSE && entry.person ? 0 : sign;
    const value = toMoney(entry);
    for (const key of ['bdt', 'usd'] as const) {
      balance[key] += value[key] * fundSign;
      cash[key] += value[key] * cashSign;
    }
    return {
      _id: String(entry._id),
      month: entry.month,
      date: entry.date,
      description: entry.description,
      type: entry.type,
      amount: entry.amount,
      currency: entry.currency,
      person: entry.person,
      change: roundMoney({
        bdt: value.bdt * fundSign,
        usd: value.usd * fundSign,
      }),
      balance: entry.month ? roundMoney(balance) : null,
    };
  });
  return {
    rows: rows.reverse(),
    balance: roundMoney(balance),
    cash: roundMoney(cash),
  };
}
