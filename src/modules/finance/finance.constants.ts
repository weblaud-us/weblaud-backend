/** What an entry is. The type decides which totals it counts in — see finance-report.ts. */
export enum FinanceEntryType {
  /** A client paid the company. */
  INCOME = 'income',
  /** A partner put their own money into the company. */
  CONTRIBUTION = 'contribution',
  /** A company cost, whoever paid for it. */
  EXPENSE = 'expense',
  /** A partner took profit out. */
  WITHDRAWAL = 'withdrawal',
  /** Someone was paid for work. */
  PAYOUT = 'payout',
  /** The company returned what someone had spent on an expense. */
  REIMBURSEMENT = 'reimbursement',
}

export enum FinanceCurrency {
  BDT = 'BDT',
  USD = 'USD',
}

export enum FinancePersonKind {
  PARTNER = 'partner',
  /** Paid for work, not a partner. */
  WORKER = 'worker',
  /** Was a partner. */
  FORMER = 'former',
}

export const FINANCE_CATEGORIES = [
  'AI Tools',
  'Communication',
  'Domain & Hosting',
  'Equipment',
  'Legal & Compliance',
  'Marketing',
  'Platform Fees',
  'Software & Subscriptions',
  'Other',
] as const;

/**
 * The types that need a person, with what to tell an editor who left it out.
 * On an expense the person is optional: empty means the company paid. A client
 * payment uses clientSource without creating a financial participant.
 */
export const PERSON_REQUIRED: Partial<Record<FinanceEntryType, string>> = {
  [FinanceEntryType.CONTRIBUTION]: 'Choose who put the money in.',
  [FinanceEntryType.WITHDRAWAL]: 'Choose who took the money.',
  [FinanceEntryType.PAYOUT]: 'Choose who was paid.',
  [FinanceEntryType.REIMBURSEMENT]: 'Choose who was paid back.',
};
