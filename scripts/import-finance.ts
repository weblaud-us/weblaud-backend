/**
 * Moves the partners' finance spreadsheet into Finance. Runs once, at the
 * switch from the sheet to the dashboard.
 *
 *   Dry run (default; compares, reports, writes nothing):
 *     pnpm import:finance "../WEBLAUD_LLC_v17.xlsx"
 *   Import:
 *     pnpm import:finance "../WEBLAUD_LLC_v17.xlsx" --apply
 *   Local database (.env.local):
 *     pnpm import:finance:local "../WEBLAUD_LLC_v17.xlsx" [--apply]
 *   Upgrade an untouched earlier import (only metadata and historical items):
 *     pnpm import:finance:local "../WEBLAUD_LLC_v17.xlsx" --upgrade-import [--apply]
 *
 * Without :local it uses the database in .env, which may be production. It
 * prints the one it is about to use.
 *
 * A fresh import requires an empty ledger. An upgrade requires an exact
 * match to every original import audit and transaction. Both check the
 * workbook totals and write in one transaction.
 *
 * Talks to MongoDB directly. The Nest app is not booted, so schedulers, mail
 * and SeedModule do not run.
 */
import 'reflect-metadata';
import { lockWork } from '../src/modules/work/models';
import * as fs from 'fs';
import * as path from 'path';
import mongoose, { Types } from 'mongoose';
import {
  buildFinanceReport,
  FinanceReport,
  Money,
  toMoney,
} from '../src/modules/finance/finance-report';
import { entrySnapshot } from '../src/modules/finance/finance.service';
import { personSnapshot } from '../src/modules/finance/finance-setup.service';
import {
  FINANCE_CATEGORIES,
  FinanceCurrency,
  FinanceEntryType,
  FinancePersonKind,
} from '../src/modules/finance/finance.constants';
import {
  FinanceAction,
  FinanceAudit,
  FinanceAuditSchema,
  FinanceSubject,
} from '../src/modules/finance/schemas/finance-audit.schema';
import {
  FinanceEntry,
  FinanceEntrySchema,
} from '../src/modules/finance/schemas/finance-entry.schema';
import {
  FinanceObligation,
  FinanceObligationSchema,
} from '../src/modules/finance/schemas/finance-obligation.schema';
import {
  FinancePerson,
  FinancePersonSchema,
} from '../src/modules/finance/schemas/finance-person.schema';
import {
  FINANCE_SETTINGS_ID,
  FinanceSettings,
  FinanceSettingsSchema,
} from '../src/modules/finance/schemas/finance-settings.schema';
import { readXlsx, XlsxSheet } from './read-xlsx';

const IMPORTER = 'Spreadsheet import';

interface Person {
  _id: Types.ObjectId;
  name: string;
  kind: FinancePersonKind;
  active: boolean;
  note: string;
}

interface Entry {
  type: FinanceEntryType;
  clientSource?: string | null;
  amount: number;
  currency: FinanceCurrency;
  rate: number;
  month: string | null;
  date: Date | null;
  description: string;
  category: string | null;
  person: Types.ObjectId | null;
  note: string;
}

interface Row {
  entry: Entry;
  /** Where it came from, e.g. "Expenses row 34". */
  source: string;
  /** The sheet decided who paid, and the description doesn't name them. */
  payerIsGuess: boolean;
}

interface Workbook {
  rows: Row[];
  obligations: Array<
    Omit<FinanceObligation, 'version' | 'importSource'> & { source: string }
  >;
  people: Person[];
  rate: number;
  /** Anything that has to be fixed in the sheet first. */
  problems: string[];
}

// ---------------------------------------------------------------- the sheet

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

/** "October 2025", "Oct 21 2025", "21 October 2025", "2025-10-21" or a date cell. Null for anything else, ranges included. */
function readWhen(
  value: string | number | null,
): { month: string; date: Date | null } | null {
  const when = (year: string, month: number | string, day?: string) => {
    const number =
      typeof month === 'number'
        ? month
        : MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
    if (number < 1 || number > 12) return null;
    const iso = `${year}-${String(number).padStart(2, '0')}`;
    if (!day) return { month: iso, date: null };
    const date = new Date(`${iso}-${day.padStart(2, '0')}T00:00:00.000Z`);
    // JavaScript reads 31 February as 3 March.
    return date.getUTCDate() === Number(day) ? { month: iso, date } : null;
  };

  if (typeof value === 'number') {
    // Spreadsheets store dates as days since 30 December 1899.
    if (value < 40_000 || value > 60_000) return null;
    const date = new Date((Math.floor(value) - 25_569) * 86_400_000);
    return { month: date.toISOString().slice(0, 7), date };
  }
  const text = (value ?? '').trim();
  let match = /^([a-z]{3,9})\.? (\d{4})$/i.exec(text);
  if (match) return when(match[2], match[1]);
  match = /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})$/i.exec(text);
  if (match) return when(match[3], match[1], match[2]);
  match = /^(\d{1,2}) ([a-z]{3,9})\.?,? (\d{4})$/i.exec(text);
  if (match) return when(match[3], match[2], match[1]);
  match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) return when(match[1], Number(match[2]), match[3]);
  return null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** "Hridoy (Oct+Nov)" and "Hridoy (ex-member)" are both Hridoy. */
const cleanName = (text: string) =>
  text
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2);

const joinNote = (...parts: string[]) => parts.filter(Boolean).join('. ');

/** For rows with both currencies, where the sheet counts the USD. */
const paidAs = (bdt: number | null) =>
  bdt === null ? '' : `Paid as ${bdt.toLocaleString('en-US')} BDT`;

export function readWorkbook(sheets: Record<SheetName, XlsxSheet>): Workbook {
  const { Settings, Revenue, Expenses, Fund, Summary, Monthly } = sheets;
  const problems: string[] = [];
  const obligations: Workbook['obligations'] = [];
  const rows: Row[] = [];

  const rate = Settings.number(`B${Settings.rowWith('A', 'USD → BDT Rate')}`);
  if (!rate) throw new Error('The Settings sheet has no exchange rate.');

  const people: Person[] = [];
  const addPerson = (name: string, kind: FinancePersonKind) => {
    const person = {
      _id: new Types.ObjectId(),
      name,
      kind,
      active: kind !== FinancePersonKind.FORMER,
      note: '',
    };
    people.push(person);
    return person;
  };
  const firstPartner = Settings.rowWith('B', 'Partner Name') + 1;
  for (let row = firstPartner; Settings.text(`B${row}`); row++) {
    addPerson(cleanName(Settings.text(`B${row}`)), FinancePersonKind.PARTNER);
  }

  /** Finds someone by name, or adds them as `kind` if they are not a partner. */
  const findPerson = (
    text: string,
    source: string,
    kind?: FinancePersonKind,
  ): Types.ObjectId | null => {
    const name = cleanName(text);
    const known = people.find(
      (person) => person.name.toLowerCase() === name.toLowerCase(),
    );
    if (known) return known._id;
    // "Arif" is most likely Arif Ishtiaque, whom the sheet wouldn't count.
    const similar = people.find((person) =>
      words(person.name).some((word) => words(name).includes(word)),
    );
    if (!name || !kind || similar) {
      problems.push(
        `${source}: "${text}" is not on the list of people.` +
          (similar ? ` If this is ${similar.name}, write the full name.` : ''),
      );
      return null;
    }
    return addPerson(name, kind)._id;
  };

  /** Adds a row after checking that it is worth exactly what the sheet says. */
  const add = (
    source: string,
    entry: Entry,
    sheetUsd: number | null,
    payerIsGuess = false,
  ) => {
    if (!(entry.amount > 0)) {
      problems.push(`${source}: the amount is missing or not above 0.`);
    } else if (
      sheetUsd === null ||
      Math.abs(toMoney(entry).usd - sheetUsd) > 0.005
    ) {
      problems.push(
        `${source}: comes to $${toMoney(entry).usd.toFixed(2)}, but the sheet counts ${sheetUsd === null ? 'nothing' : `$${sheetUsd.toFixed(2)}`}.`,
      );
    }
    if (!entry.description || entry.description.length > 200) {
      problems.push(`${source}: the description is missing or too long.`);
    }
    rows.push({ source, entry, payerIsGuess });
  };

  // Revenue: client payments and what partners put in. Column C is the USD the
  // sheet counts, either typed or worked out from the BDT in column E.
  const lastRevenue = Revenue.rowWith('B', 'TOTAL REVENUE') - 1;
  for (
    let row = Revenue.rowWith('A', 'Month / Period') + 1;
    row <= lastRevenue;
    row++
  ) {
    const description = Revenue.text(`B${row}`);
    const usd = Revenue.number(`C${row}`);
    const bdt = Revenue.number(`E${row}`);
    if (!description && usd === null && bdt === null) continue;

    const source = `Revenue row ${row}`;
    const period = Revenue.value(`A${row}`);
    const when = readWhen(period);
    const isBdt = bdt !== null && Revenue.isFormula(`C${row}`);
    const contributor =
      /^(?:Fund Contribution|Initial Fund)\s*[–-]\s*(.+)$/i.exec(
        description,
      )?.[1];
    if (!contributor && !/^Client Payment/i.test(description)) {
      problems.push(
        `${source}: "${description}" starts with neither "Client Payment" nor "Fund Contribution", so it isn't clear what it is.`,
      );
    }
    add(
      source,
      {
        type: contributor
          ? FinanceEntryType.CONTRIBUTION
          : FinanceEntryType.INCOME,
        clientSource: contributor
          ? null
          : /^Client Payment[^–-]*[–-]\s*(.+)$/i
              .exec(description)?.[1]
              ?.trim() || null,
        amount: round2((isBdt ? bdt : usd) ?? 0),
        currency: isBdt ? FinanceCurrency.BDT : FinanceCurrency.USD,
        rate,
        month: when?.month ?? null,
        date: null,
        description,
        category: null,
        person: contributor
          ? findPerson(contributor, source, FinancePersonKind.FORMER)
          : null,
        // "Feb–Mar 2026" is no single month, but it helps whoever dates it.
        note: joinNote(
          !when && period ? `Sheet says: ${period}` : '',
          isBdt ? '' : paidAs(bdt) || Revenue.text(`E${row}`),
        ),
      },
      usd,
    );
  }

  // Expenses. F (USD) counts when both F and E (BDT) are filled in; H is the
  // USD the sheet counts.
  const lastExpense = Expenses.rowWith('C', 'GRAND TOTAL') - 1;
  for (
    let row = Expenses.rowWith('C', 'Description') + 1;
    row <= lastExpense;
    row++
  ) {
    const description = Expenses.text(`C${row}`);
    const bdt = Expenses.number(`E${row}`);
    const usd = Expenses.number(`F${row}`);
    if (!description && bdt === null && usd === null) continue;

    const source = `Expenses row ${row}`;
    const when = readWhen(Expenses.value(`B${row}`));
    if (!when) problems.push(`${source}: the month isn't readable.`);
    // Some notes are just the day, e.g. "Oct 21 2025". That is the date.
    const noteText = Expenses.text(`I${row}`);
    const noted = readWhen(Expenses.value(`I${row}`));
    const date = noted && noted.month === when?.month ? noted.date : null;

    const category = Expenses.text(`D${row}`);
    if (!(FINANCE_CATEGORIES as readonly string[]).includes(category)) {
      problems.push(`${source}: unknown category "${category}".`);
    }
    const payer = Expenses.text(`J${row}`);
    const paidByCompany = /^company/i.test(payer);
    const named = words(payer).some((word) =>
      words(description).includes(word),
    );
    add(
      source,
      {
        type: FinanceEntryType.EXPENSE,
        amount: round2(usd ?? bdt ?? 0),
        currency: usd === null ? FinanceCurrency.BDT : FinanceCurrency.USD,
        rate: Expenses.number(`G${row}`) ?? rate,
        month: when?.month ?? null,
        date,
        description,
        category,
        person: paidByCompany ? null : findPerson(payer, source),
        note: joinNote(date ? '' : noteText, usd === null ? '' : paidAs(bdt)),
      },
      Expenses.number(`H${row}`),
      !paidByCompany && Expenses.isFormula(`J${row}`) && !named,
    );
  }

  // The Fund sheet's log: money people took out.
  const lastTaken = Fund.rowWith('A', 'TOTAL WITHDRAWN') - 1;
  for (
    let row = Fund.rowWith('C', 'Member Name') + 1;
    row <= lastTaken;
    row++
  ) {
    const member = Fund.text(`C${row}`);
    const bdt = Fund.number(`E${row}`);
    const usd = Fund.number(`F${row}`);
    if (!member && bdt === null && usd === null) continue;

    const source = `Fund row ${row}`;
    const description = Fund.text(`D${row}`);
    const when = readWhen(Fund.value(`B${row}`));
    const isProfit = /^profit/i.test(description);
    add(
      source,
      {
        type: isProfit ? FinanceEntryType.WITHDRAWAL : FinanceEntryType.PAYOUT,
        amount: round2(usd ?? bdt ?? 0),
        currency: usd === null ? FinanceCurrency.BDT : FinanceCurrency.USD,
        rate,
        month: when?.month ?? null,
        date: when?.date ?? null,
        description: description || 'Taken from the fund',
        category: null,
        person: findPerson(member, source, FinancePersonKind.WORKER),
        note:
          !when && Fund.text(`B${row}`)
            ? `Sheet says: ${Fund.text(`B${row}`)}`
            : '',
      },
      Fund.number(`G${row}`),
    );
  }

  // The same payments could be typed into Monthly instead, where the Fund
  // balance ignores them. Importing both could count one payment twice.
  for (let row = 1; row <= Monthly.lastRow; row++) {
    if (!Monthly.text(`A${row}`).includes('TOTAL DISTRIBUTED')) continue;
    if (Monthly.number(`C${row}`) || Monthly.number(`D${row}`)) {
      problems.push(
        `Monthly row ${row}: "WHO GOT" has amounts. Move them to the log on the Fund sheet (or clear them if they are there already).`,
      );
    }
  }

  // What the company already paid back, typed by hand in Summary.
  const owedTitle = Summary.rowWith('A', 'MONEY OWED BACK');
  for (
    let row = Summary.rowWith('A', 'Person', owedTitle) + 1;
    Summary.text(`A${row}`) && Summary.text(`A${row}`) !== 'TOTAL';
    row++
  ) {
    const amount = Summary.number(`C${row}`);
    if (!amount) continue;
    const source = `Summary row ${row}`;
    add(
      source,
      {
        type: FinanceEntryType.REIMBURSEMENT,
        amount: round2(amount),
        currency: FinanceCurrency.BDT,
        rate,
        month: null,
        date: null,
        description: 'Paid back before the move from the spreadsheet',
        category: null,
        person: findPerson(Summary.text(`A${row}`), source),
        note: '',
      },
      amount / rate,
    );
  }

  // These are commitments and historical notes, not additional cash movements.
  // The October deficit is described twice, once for the partner and once for
  // the company. Preserve the latter as a note to avoid counting it twice.
  const items = Fund.rowWith('A', 'OUTSTANDING ITEMS') + 2;
  for (let row = items; Fund.text(`B${row}`); row++) {
    const source = `Fund row ${row}`;
    const description = Fund.text(`B${row}`);
    const bdt = Fund.number(`D${row}`);
    const amount = bdt ?? Fund.number(`E${row}`);
    const period = Fund.text(`F${row}`);
    // A fee owed over Oct+Nov is outstanding at the end of November.
    const month = readWhen(period.split('+').pop()!)?.month;
    const status = Fund.text(`G${row}`).replace(/^[^\p{L}\p{N}]+/u, '');
    const settled = /^Settled\s+(.+)$/i.exec(status);
    const settledMonth = settled ? readWhen(settled[1])?.month : null;
    const name = cleanName(Fund.text(`C${row}`)).toLowerCase();
    const person = people.find((p) => p.name.toLowerCase() === name);
    const kind =
      name === 'company'
        ? 'note'
        : /contribution/i.test(description)
          ? 'contribution'
          : /covered|advance/i.test(description)
            ? 'advance'
            : null;
    if (
      !kind ||
      (!person && kind !== 'note') ||
      !month ||
      !amount ||
      amount <= 0 ||
      (settled
        ? !settledMonth || settledMonth < month
        : !/^Owes\b/i.test(status))
    ) {
      problems.push(
        `${source}: check the obligation, amount, person, period and settlement status.`,
      );
      continue;
    }
    obligations.push({
      source,
      kind,
      description,
      month,
      amount,
      rate,
      person: person?._id ?? null,
      currency: bdt === null ? FinanceCurrency.USD : FinanceCurrency.BDT,
      note: joinNote(period, Fund.text(`H${row}`)),
      settledMonth: settledMonth ?? null,
      settlementNote: settled ? status : '',
      payments: [],
    });
  }

  return { rows, people, obligations, rate, problems };
}

// ---------------------------------------------------------------- comparing

interface Check {
  what: string;
  ours: number;
  sheet: number;
  /** How far apart they may be: the sheet shows some figures rounded. */
  within: number;
}

/** Reads "12,345 BDT  ($100.37)". */
function readMoney(text: string): Money | null {
  const match = /^(-?[\d,.]+) BDT\s+\(\$(-?[\d,.]+)\)$/.exec(text);
  if (!match) return null;
  const [bdt, usd] = match.slice(1).map((n) => Number(n.replaceAll(',', '')));
  return { bdt, usd };
}

/** Every total the workbook works out itself, next to ours. */
function compare(
  sheets: Record<SheetName, XlsxSheet>,
  report: FinanceReport,
): Check[] {
  const { Revenue, Expenses, Fund, Summary } = sheets;
  const checks: Check[] = [];
  const usd = (what: string, ours: Money, sheet: number | null) =>
    checks.push({
      what: `${what}, USD`,
      ours: ours.usd,
      sheet: sheet ?? NaN,
      within: 0.0051,
    });
  const both = (what: string, ours: Money, cell: string) => {
    const sheet = readMoney(Summary.text(cell));
    usd(what, ours, sheet?.usd ?? null);
    checks.push({
      what: `${what}, BDT`,
      ours: ours.bdt,
      sheet: sheet?.bdt ?? NaN,
      within: 0.51,
    });
  };
  const { now } = report;

  const revenueRow = Revenue.rowWith('B', 'TOTAL REVENUE');
  usd('Revenue total', now.revenue, Revenue.number(`C${revenueRow}`));
  checks.push({
    what: 'Revenue total, BDT',
    ours: now.revenue.bdt,
    sheet: Revenue.number(`D${revenueRow}`) ?? NaN,
    within: 0.0051,
  });
  usd(
    'Expenses total',
    now.expenses,
    Expenses.number(`H${Expenses.rowWith('C', 'GRAND TOTAL')}`),
  );
  usd(
    'Fund log total',
    now.takenOut,
    Fund.number(`G${Fund.rowWith('A', 'TOTAL WITHDRAWN')}`),
  );

  const overview: Array<[string, Money]> = [
    ['Total Revenue', now.revenue],
    ['Total Expenses', now.expenses],
    ['Net Fund', now.net],
    ['Total Taken Out', now.takenOut],
    ['CURRENT BALANCE', now.balance],
  ];
  for (const [label, ours] of overview) {
    usd(`Fund: ${label}`, ours, Fund.number(`E${Fund.rowWith('A', label)}`));
  }

  // Not compared: Summary's own totals, which leave out months after December
  // 2026, and its line for partner contributions, which is "all revenue less
  // the first six client payments" and so wrong from the seventh on.
  const section = (title: string, header: string) => {
    const from = Summary.rowWith('A', header, Summary.rowWith('A', title)) + 1;
    const found: Array<[string, number]> = [];
    for (let row = from; Summary.text(`A${row}`); row++) {
      const label = Summary.text(`A${row}`);
      if (label.startsWith('TOTAL')) break;
      found.push([label, row]);
    }
    return found;
  };
  const person = (name: string) =>
    report.people.find((p) => p.name.toLowerCase() === name.toLowerCase());
  const nothing: Money = { bdt: 0, usd: 0 };

  for (const [label, row] of section('EXPENSES BY MONTH', 'Month')) {
    const month = readWhen(label)?.month;
    const ours = report.months.find((m) => m.month === month)?.expenses;
    both(`Expenses in ${label}`, ours ?? nothing, `D${row}`);
  }
  for (const [label, row] of section('WHO PAID COMPANY', 'Paid by')) {
    const ours = /^company/i.test(label)
      ? report.paidByCompany
      : person(label)?.paidForCompany;
    both(`Paid by ${label}`, ours ?? nothing, `D${row}`);
  }
  for (const [label, row] of section('WHO TOOK MONEY', 'Person')) {
    const outsiders = report.people.filter((p) => p.kind !== 'partner');
    const ours = /^non-partners/i.test(label)
      ? outsiders.reduce(
          (sum, p) => ({
            bdt: sum.bdt + p.takenOut.bdt,
            usd: sum.usd + p.takenOut.usd,
          }),
          nothing,
        )
      : person(label)?.takenOut;
    both(`Taken by ${label}`, ours ?? nothing, `D${row}`);
  }
  for (const [label, row] of section('MONEY OWED BACK', 'Person')) {
    both(`Owed to ${label}`, person(label)?.owed ?? nothing, `D${row}`);
  }
  both(
    'Owed to everyone',
    now.owed,
    `D${Summary.rowWith('A', 'TOTAL', Summary.rowWith('A', 'MONEY OWED BACK'))}`,
  );
  return checks;
}

const differs = ({ ours, sheet, within }: Check) =>
  !(Math.abs(ours - sheet) <= within); // NaN counts as different

// ---------------------------------------------------------------- reporting

const money = ({ bdt, usd }: Money) =>
  `${bdt.toLocaleString('en-US', { maximumFractionDigits: 0 }).padStart(10)} BDT  ${`$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.padStart(10)}`;

function describe({ entry, source }: Row): string {
  const when =
    entry.date?.toISOString().slice(0, 10) ?? entry.month ?? 'no date';
  const amount = `${entry.amount.toLocaleString('en-US')} ${entry.currency}`;
  return `  ${when.padEnd(10)}  ${amount.padStart(12)}  ${entry.description}  (${source}${entry.note ? `; ${entry.note}` : ''})`;
}

function printReport(book: Workbook, report: FinanceReport, checks: Check[]) {
  const { rows, people, problems, obligations } = book;
  const count = (type: FinanceEntryType) =>
    rows.filter((row) => row.entry.type === type).length;
  console.log(
    `\n${rows.length} entries: ` +
      Object.values(FinanceEntryType)
        .map((type) => `${count(type)} ${type}`)
        .join(', '),
  );
  console.log(
    `${people.length} people: ${people.map((p) => `${p.name} (${p.kind})`).join(', ')}`,
  );

  const { now } = report;
  console.log(`
  Revenue        ${money(now.revenue)}
  Expenses       ${money(now.expenses)}
  Net            ${money(now.net)}
  Taken out      ${money(now.takenOut)}
  Balance        ${money(now.balance)}
  Owed to people ${money(now.owed)}`);

  const undated = rows.filter((row) => !row.entry.month);
  if (undated.length > 0) {
    console.log(
      `\n${undated.length} entries have no single month in the sheet. They count in the totals, but not in any month until someone adds a date:`,
    );
    undated.forEach((row) => console.log(describe(row)));
  }

  const guesses = rows.filter((row) => row.payerIsGuess);
  if (guesses.length > 0) {
    const name = (id: Types.ObjectId | null) =>
      people.find((p) => p._id === id)?.name ?? '?';
    const payers = [...new Set(guesses.map((row) => name(row.entry.person)))];
    for (const payer of payers) {
      const theirs = guesses.filter((row) => name(row.entry.person) === payer);
      const total = theirs.reduce((sum, r) => sum + toMoney(r.entry).bdt, 0);
      console.log(
        `\n${theirs.length} expenses (${Math.round(total).toLocaleString('en-US')} BDT) are credited to ${payer} by a formula, and the description doesn't say so. Check who really paid:`,
      );
      theirs.forEach((row) => console.log(describe(row)));
    }
  }

  console.log(
    `\n${obligations.length} fund items (${obligations.filter((o) => o.settledMonth).length} already closed).`,
  );

  const wrong = checks.filter(differs);
  console.log(
    `\nCompared ${checks.length} totals with the sheet's own: ${wrong.length === 0 ? 'all the same.' : `${wrong.length} differ.`}`,
  );
  wrong.forEach(({ what, ours, sheet }) =>
    console.log(`  ${what}: ${ours} here, ${sheet} in the sheet`),
  );
  if (problems.length > 0) {
    console.log(`\n${problems.length} things to fix in the sheet first:`);
    problems.forEach((problem) => console.log(`  ${problem}`));
  }
  return wrong.length === 0 && problems.length === 0;
}

// ------------------------------------------------------------------ writing

async function write(
  book: Workbook,
  fileName: string,
  sheets: Record<SheetName, XlsxSheet>,
) {
  const Entries = mongoose.model(FinanceEntry.name, FinanceEntrySchema);
  const Obligations = mongoose.model(
    FinanceObligation.name,
    FinanceObligationSchema,
  );
  const People = mongoose.model(FinancePerson.name, FinancePersonSchema);
  const Settings = mongoose.model(FinanceSettings.name, FinanceSettingsSchema);
  const Audit = mongoose.model(FinanceAudit.name, FinanceAuditSchema);
  const by = { name: IMPORTER };

  // A collection can't always be created inside a transaction.
  for (const model of [Entries, People, Settings, Audit, Obligations]) {
    await model.createCollection();
  }

  await mongoose.connection.transaction(async (session) => {
    await lockWork(mongoose.connection, session, 'account');
    if (await Entries.exists({}).session(session)) {
      throw new Error('Finance already has entries. Nothing was imported.');
    }
    if (await Obligations.exists({}).session(session)) {
      throw new Error('Finance already has fund items. Nothing was imported.');
    }
    const history: object[] = [];
    const record = (
      entity: FinanceSubject,
      entityId: Types.ObjectId,
      label: string,
      after: object,
      from: string,
    ) =>
      history.push({
        action: FinanceAction.IMPORTED,
        entity,
        entityId,
        label,
        before: null,
        after,
        reason: `${fileName}, ${from}`,
        actorName: IMPORTER,
      });

    // Someone may have added a person in the dashboard already.
    const ids = new Map<Types.ObjectId, Types.ObjectId>();
    for (const person of book.people) {
      const existing = await People.findOne({ name: person.name })
        .collation({ locale: 'en', strength: 2 })
        .session(session);
      if (existing && existing.kind !== person.kind) {
        throw new Error(
          `Participant type differs for ${person.name}. Review the existing person before importing.`,
        );
      }
      ids.set(person._id, existing?._id ?? person._id);
      if (existing) continue;
      await People.create([person], { session });
      record(
        FinanceSubject.PERSON,
        person._id,
        person.name,
        personSnapshot(person),
        'list of people',
      );
    }

    const settings =
      await Settings.findById(FINANCE_SETTINGS_ID).session(session);
    if (!settings?.defaultRate) {
      const after = { defaultRate: book.rate };
      await Settings.updateOne(
        { _id: FINANCE_SETTINGS_ID },
        { $set: after },
        { upsert: true, session },
      );
      record(
        FinanceSubject.SETTINGS,
        FINANCE_SETTINGS_ID,
        'Exchange rate for new entries',
        after,
        'Settings sheet',
      );
    }

    // Oldest first, so that within a month the latest ends up on top.
    const ordered = [...book.rows].sort((a, b) =>
      (a.entry.month ?? '').localeCompare(b.entry.month ?? ''),
    );
    const docs = ordered.map(({ entry, source, payerIsGuess }) => ({
      _id: new Types.ObjectId(),
      ...entry,
      importSource: `${fileName}, ${source}`,
      payerReviewRequired: payerIsGuess,
      person: entry.person && ids.get(entry.person),
      createdBy: by,
      updatedBy: by,
    }));
    await Entries.insertMany(docs, { session });
    ordered.forEach(({ entry, source }, i) =>
      record(
        FinanceSubject.ENTRY,
        docs[i]._id,
        entry.description,
        entrySnapshot(
          { ...docs[i], person: entry.person },
          book.people.find((p) => p._id === entry.person)?.name ?? null,
        ),
        source,
      ),
    );
    for (const { source, ...item } of book.obligations) {
      const data = {
        ...item,
        person: item.person && ids.get(item.person),
        importSource: `${fileName}, ${source}`,
      };
      const [saved] = await Obligations.create([data], { session });
      record(
        FinanceSubject.OBLIGATION,
        saved._id,
        item.description,
        data,
        source,
      );
    }
    await Audit.insertMany(history, { session });
    const stored = await Entries.find({ deletedAt: null })
      .session(session)
      .lean();
    const roster = await People.find().session(session).lean();
    if (
      stored.length !== docs.length ||
      compare(sheets, buildFinanceReport(stored, roster)).some(differs)
    ) {
      throw new Error(
        'Stored values differ from the workbook. The import has been rolled back.',
      );
    }
  });

  // Read it all back, to compare what is stored and not what was meant to be.
  const [entries, people, rows] = await Promise.all([
    Entries.find({ deletedAt: null }).lean(),
    People.find().lean(),
    Audit.countDocuments({ action: FinanceAction.IMPORTED }),
  ]);
  console.log(
    `\nWrote ${entries.length} entries and ${rows} history rows. Reading them back:`,
  );
  return buildFinanceReport(entries, people);
}

// --------------------------------------------------------------------- main

const SHEETS = [
  'Summary',
  'Fund',
  'Settings',
  'Revenue',
  'Expenses',
  'Monthly',
] as const;
type SheetName = (typeof SHEETS)[number];

/** Upgrade only the cohort identified by the original import audit. Live
 * entries, people, exchange settings and prior history are left untouched. */
async function upgradeImport(
  book: Workbook,
  sheets: Record<SheetName, XlsxSheet>,
  file: string,
  apply: boolean,
) {
  const Entries = mongoose.model(FinanceEntry.name, FinanceEntrySchema);
  const People = mongoose.model(FinancePerson.name, FinancePersonSchema);
  const Audit = mongoose.model(FinanceAudit.name, FinanceAuditSchema);
  const Obligations = mongoose.model(
    FinanceObligation.name,
    FinanceObligationSchema,
  );
  const reason = (source: string) => `${file}, ${source}`;
  const actorName = 'Spreadsheet import upgrade';
  const verifyAndUpgrade = async (session: mongoose.ClientSession | null) => {
    if (session) await lockWork(mongoose.connection, session, 'account');
    if (await Obligations.exists({}).session(session)) {
      throw new Error(
        'Fund items already exist. The import cannot be upgraded again.',
      );
    }
    const originals = (
      await Audit.find({
        action: FinanceAction.IMPORTED,
        entity: FinanceSubject.ENTRY,
        actorName: IMPORTER,
      })
        .session(session)
        .lean()
    ).filter((row) => row.reason?.startsWith(`${file}, `));
    const bySource = new Map(originals.map((row) => [row.reason, row]));
    const cohort = await Entries.find({
      _id: { $in: originals.map((row) => row.entityId) },
    })
      .session(session)
      .lean();
    if (
      !book.rows.length ||
      originals.length !== book.rows.length ||
      bySource.size !== book.rows.length ||
      cohort.length !== book.rows.length
    ) {
      throw new Error(
        'Missing or duplicate original import records. Check the workbook name and rows.',
      );
    }
    const byId = new Map(cohort.map((entry) => [String(entry._id), entry]));
    const people = await People.find({
      name: { $in: book.people.map((p) => p.name) },
    })
      .session(session)
      .lean();
    const ids = new Map(
      book.people.map((p) => {
        const person = people.find(
          (actual) => actual.name === p.name && actual.kind === p.kind,
        );
        if (!person)
          throw new Error(`Missing or changed participant: ${p.name}.`);
        return [p._id, person._id] as const;
      }),
    );
    const history: object[] = [];
    const updates = book.rows.map(({ entry, source, payerIsGuess }) => {
      const original = bySource.get(reason(source));
      const current = byId.get(String(original?.entityId));
      if (
        !original?.after ||
        !current ||
        current.version !== 1 ||
        current.deletedAt ||
        current.importSource ||
        current.payerReviewRequired ||
        current.clientSource ||
        current.source ||
        current.createdBy.name !== IMPORTER ||
        current.updatedBy.name !== IMPORTER ||
        String(current.person) !== String(entry.person && ids.get(entry.person))
      ) {
        throw new Error(
          `${source}: original entry missing, changed or already upgraded.`,
        );
      }
      const person =
        book.people.find((p) => p._id === entry.person)?.name ?? null;
      const expected = entrySnapshot(entry, person);
      const actual = entrySnapshot(current, person);
      for (const key of [
        'type',
        'amount',
        'currency',
        'rate',
        'month',
        'date',
        'category',
        'description',
        'person',
        'note',
      ] as const) {
        if (
          expected[key] !== actual[key] ||
          expected[key] !== original.after[key]
        ) {
          throw new Error(
            `${source}: ${key} differs from the original import.`,
          );
        }
      }
      const fields = {
        clientSource: entry.clientSource ?? null,
        importSource: reason(source),
        payerReviewRequired: payerIsGuess,
      };
      history.push({
        actorName,
        action: FinanceAction.UPDATED,
        entity: FinanceSubject.ENTRY,
        entityId: current._id,
        label: current.description,
        before: actual,
        after: { ...actual, ...fields },
        reason: reason(source),
      });
      return {
        updateOne: {
          filter: {
            _id: current._id,
            version: 1,
            deletedAt: null,
            importSource: null,
          },
          update: {
            $set: { ...fields, updatedBy: { name: actorName } },
            $inc: { version: 1 },
          },
        },
      };
    });
    const checks = compare(sheets, buildFinanceReport(cohort, people));
    if (checks.some(differs))
      throw new Error(
        'The original import totals no longer match the workbook.',
      );
    if (!session) {
      console.log(
        `Verified ${updates.length} unchanged entries and ${checks.length} totals. ${book.obligations.length} fund items will be added.`,
      );
      return;
    }
    const result = await Entries.bulkWrite(updates, { session });
    if (result.modifiedCount !== updates.length)
      throw new Error('An entry changed during the upgrade.');
    for (const { source, ...item } of book.obligations) {
      const data = {
        ...item,
        person: item.person && ids.get(item.person),
        importSource: reason(source),
      };
      const [saved] = await Obligations.create([data], { session });
      history.push({
        actorName,
        action: FinanceAction.IMPORTED,
        entity: FinanceSubject.OBLIGATION,
        entityId: saved._id,
        label: item.description,
        before: null,
        after: data,
        reason: reason(source),
      });
    }
    await Audit.insertMany(history, { session });
  };

  await verifyAndUpgrade(null);
  if (!apply) {
    console.log(
      'Nothing was written. Repeat with --upgrade-import --apply to upgrade.',
    );
    return;
  }
  await Obligations.createCollection();
  await mongoose.connection.transaction(verifyAndUpgrade, {
    writeConcern: { w: 'majority' },
  });
  console.log('Import upgraded. No transactions were added or removed.');
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const upgrade = args.includes('--upgrade-import');
  // Joined, because scripts/local.js passes a path with spaces on in pieces.
  const file = args.filter((arg) => !arg.startsWith('--')).join(' ');
  if (!file || !fs.existsSync(file)) {
    throw new Error(
      `${file ? `There is no file "${file}".` : 'Which file?'} Usage: pnpm import:finance "path/to/sheet.xlsx" [--apply]`,
    );
  }

  const all = readXlsx(file);
  const sheets = Object.fromEntries(
    SHEETS.map((name) => {
      const sheet = all.find((s) => s.name.includes(name));
      if (!sheet) throw new Error(`The file has no "${name}" sheet.`);
      return [name, sheet];
    }),
  ) as Record<SheetName, XlsxSheet>;

  const book = readWorkbook(sheets);
  const report = buildFinanceReport(
    book.rows.map((row) => row.entry),
    book.people,
  );
  const isGood = printReport(book, report, compare(sheets, report));

  const envFile = process.env.ENV_FILE || '.env';
  if (!process.env.MONGODB_URI && fs.existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error(`MONGODB_URI is not set (looked in ${envFile})`);
  const dbName = process.env.DB_NAME || 'weblaud';

  await mongoose.connect(uri, { dbName, autoIndex: false, autoCreate: false });
  try {
    console.log(`\nDatabase: ${dbName} on ${mongoose.connection.host}`);
    if (!isGood) {
      throw new Error('Nothing was written. See above for what is wrong.');
    }
    if (upgrade) {
      await upgradeImport(book, sheets, path.basename(file), apply);
      return;
    }
    const existing = await mongoose.connection
      .collection('financeentries')
      .countDocuments();
    if (existing > 0) {
      throw new Error(
        `Finance already has ${existing} entries, so the sheet can't be imported here.`,
      );
    }
    if (
      await mongoose.connection.collection('financeobligations').findOne({})
    ) {
      throw new Error(
        'Finance already has fund items, so the sheet cannot be imported here.',
      );
    }
    if (!apply) {
      console.log(
        'Finance is empty here and the sheet is ready. Nothing was written: run it again with --apply to import.',
      );
      return;
    }
    const stored = await write(book, path.basename(file), sheets);
    const wrong = compare(sheets, stored).filter(differs);
    if (wrong.length > 0) {
      throw new Error(
        `What was stored doesn't match the sheet: ${wrong.map((c) => c.what).join(', ')}`,
      );
    }
    console.log('Every total matches the sheet. The import is done.');
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`\n${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
