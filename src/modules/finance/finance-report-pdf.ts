import { Letterhead } from '../documents/letterhead';
import { LOGO_BLUE } from '../invoice/pdf/logo';
import type { Flows, Money } from './finance-report';
import { FinanceEntryType } from './finance.constants';
import type { MonthlyDetail } from './monthly-report';

const ink = '#142239';
const muted = '#50617a';
const rule = '#d8e2f0';
const accent = '#0658af';
const number = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const amount = (n: number) => number.format(n === 0 ? 0 : n);
const dollars = (n: number) => (n < 0 ? '−$' : '$') + amount(Math.abs(n));
const pair = (m: Money) => [amount(m.bdt), dollars(m.usd)] as const;
const change = (a: Money, b: Money) =>
  pair({ bdt: a.bdt - b.bdt, usd: a.usd - b.usd });
const dates = (value: string, year = true) =>
  new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: year ? 'numeric' : undefined,
    timeZone: 'Asia/Dhaka',
  });
const types: Record<FinanceEntryType, string> = {
  [FinanceEntryType.INCOME]: 'Client payment',
  [FinanceEntryType.CONTRIBUTION]: 'Contribution',
  [FinanceEntryType.EXPENSE]: 'Expense',
  [FinanceEntryType.WITHDRAWAL]: 'Profit withdrawal',
  [FinanceEntryType.PAYOUT]: 'Work payment',
  [FinanceEntryType.REIMBURSEMENT]: 'Reimbursement',
};

type Cell = string | readonly [string, string];
type Row = { cells: Cell[]; total?: boolean };
type Column = [label: string, percent: number, numeric?: boolean];

/** Only uses the stored statement. Later edits, rates and renames cannot affect a release. */
class FinanceStatement extends Letterhead {
  private readonly period: string;
  private readonly edition: string;
  private readonly prior: string;

  constructor(private readonly detail: MonthlyDetail) {
    super('Financial report', 'Confidential   /   WebLaud partners');
    const date = new Date(detail.month + '-01T00:00:00Z');
    this.period = date.toLocaleDateString('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    date.setUTCMonth(date.getUTCMonth() - 1);
    this.prior = date.toLocaleDateString('en-GB', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    this.edition = detail.isDraft ? 'DRAFT' : 'Version ' + detail.version;
    const running = this.period + '   /   ' + this.edition;
    this.doc.info.Title =
      'Financial report · ' + this.period + ' · ' + this.edition;
    this.doc.on('pageAdded', () => {
      const d = this.doc;
      this.style(9, true, accent).text(running, d.page.margins.left, 78, {
        lineBreak: false,
      });
      d.x = d.page.margins.left;
      d.y = 99;
      // PDFKit resumes a long commentary with the font left by this handler.
      this.style(10, false, muted);
    });
  }

  private style(size: number, bold = false, color = ink) {
    return this.doc
      .font(bold ? 'bold' : 'body')
      .fontSize(size)
      .fillColor(color);
  }

  private paragraph(text: string) {
    const d = this.doc;
    const left = d.page.margins.left;
    if (d.y + 25 > d.page.height - d.page.margins.bottom) d.addPage();
    this.style(10, false, muted).text(text, left, d.y + 4, {
      width: this.width,
      lineGap: 2,
      paragraphGap: 3,
    });
    d.y += 4;
  }

  /** Measure wrapped names and descriptions before moving a whole row to the next page. */
  private table(
    title: string,
    columns: Column[],
    rows: Row[],
    empty = 'No activity recorded for this month.',
  ) {
    const d = this.doc;
    const left = d.page.margins.left;
    const bottom = d.page.height - d.page.margins.bottom;
    const headerHeight = 21;
    const header = () => {
      const y = d.y;
      d.rect(left, y, this.width, headerHeight).fill('#eff4fb');
      let x = left;
      for (const [label, percent, numeric] of columns) {
        const width = (this.width * percent) / 100;
        this.style(8.5, true, muted).text(label, x + 5, y + 5, {
          width: width - 10,
          align: numeric ? 'right' : 'left',
        });
        x += width;
      }
      d.y = y + headerHeight;
    };
    if (!rows.length) {
      this.section(title, 72);
      this.paragraph(empty);
      return;
    }
    for (const [index, row] of rows.entries()) {
      const cells = row.cells.map((value, i) => {
        const [, percent, numeric] = columns[i];
        const width = (this.width * percent) / 100;
        const opts = {
          width: width - 10,
          align: numeric ? ('right' as const) : ('left' as const),
          lineGap: 0.3,
        };
        const lines = (typeof value === 'string' ? [value] : value)
          .map((line) => line.replace(/\s+/gu, ' ').trim())
          .filter(Boolean)
          .map((text, line) => {
            const bold = line === 0 && (row.total || i === 0);
            const color = line > 0 ? muted : row.total ? accent : ink;
            let size = line ? 8.3 : 9.5;
            if (numeric) {
              const natural = this.style(size, bold).widthOfString(text);
              if (natural > opts.width) size *= (opts.width - 1) / natural;
            }
            const height = this.style(size, bold).heightOfString(text, opts);
            return { text, bold, color, size, height };
          });
        return {
          opts,
          width,
          lines,
          height: lines.reduce((h, l) => h + l.height, 0),
        };
      });
      const height = 8 + Math.max(...cells.map((c) => c.height));
      if (!index) {
        this.section(title, 42 + headerHeight + height);
        header();
      } else if (d.y + height > bottom) {
        d.addPage();
        this.style(12, true).text(title + '   /   Continued', left, d.y, {
          lineBreak: false,
        });
        d.y += 21;
        header();
      }
      const y = d.y;
      if (row.total) d.rect(left, y, this.width, height).fill('#f3f8ff');
      let x = left;
      for (const cell of cells) {
        let top = y + (height - cell.height) / 2;
        for (const line of cell.lines) {
          this.style(line.size, line.bold, line.color).text(
            line.text,
            x + 5,
            top,
            cell.opts,
          );
          top += line.height;
        }
        x += cell.width;
      }
      d.y = y + height;
      d.rect(left, d.y, this.width, 0.5).fill(rule);
    }
  }

  private chart() {
    const { report, previous } = this.detail;
    const items = [
      ['Revenue', report.flows.revenue.bdt, previous.revenue.bdt],
      ['Expenses', report.flows.expenses.bdt, previous.expenses.bdt],
      ['Taken out', report.flows.takenOut.bdt, previous.takenOut.bdt],
    ] as const;
    const maximum = Math.max(...items.flatMap(([, a, b]) => [a, b]));
    if (!maximum) return;
    this.section('Monthly activity in BDT', 122);
    const d = this.doc;
    const left = d.page.margins.left;
    const y = d.y;
    const bar = (x: number, top: number, length: number, color: string) =>
      d.rect(x, top, length, 5).fill(color);
    const light = '#91adc9';
    for (const [i, label] of [this.period, this.prior].entries()) {
      const x = left + i * 135;
      bar(x, y + 4, 13, i ? light : LOGO_BLUE);
      this.style(9, true, muted).text(label, x + 18, y, { lineBreak: false });
    }
    items.forEach(([label, current, prior], i) => {
      const top = y + 19 + i * 21;
      this.style(9, true).text(label, left, top + 1, { lineBreak: false });
      const scale = (this.width - 86) / maximum;
      bar(left + 86, top, scale * current, LOGO_BLUE);
      bar(left + 86, top + 7, scale * prior, light);
    });
    d.y = y + 82;
  }

  private summary() {
    const { report, previous, publishedAt, publisher } = this.detail;
    this.heading(this.period + '   /   ' + this.edition, {
      label: 'CLOSING FUND BALANCE · BDT',
      value: amount(report.now.balance.bdt),
    });
    this.paragraph(
      this.detail.isDraft
        ? 'Draft for review. Figures may change before publication.'
        : [
            'Published',
            publishedAt && dates(publishedAt),
            publisher && 'by ' + publisher,
          ]
            .filter(Boolean)
            .join(' '),
    );
    const metrics: [string, keyof Flows, boolean?][] = [
      ['Client payments', 'clientIncome'],
      ['Expenses', 'expenses'],
      ['Payments for work', 'payouts'],
      ['Operating result', 'operating', true],
      ['Partner contributions', 'contributions'],
      ['Revenue including contributions', 'revenue', true],
      ['Net after expenses', 'net'],
      ['Profit withdrawals', 'withdrawals'],
      ['Total taken out', 'takenOut', true],
      ['Reimbursements', 'reimbursements'],
    ];
    this.table(
      'Operating results and fund activity',
      [
        ['BDT / USD', 34],
        ['This month', 22, true],
        [this.prior, 22, true],
        ['Change', 22, true],
      ],
      metrics.map(([label, key, total]) => ({
        total,
        cells: [
          label,
          pair(report.flows[key]),
          pair(previous[key]),
          change(report.flows[key], previous[key]),
        ],
      })),
    );
    this.paragraph(
      'Operating result equals client payments less expenses and payments for work. Total taken out includes both work payments and profit withdrawals. Reimbursements reduce cash and the amount owed.',
    );
    this.chart();
  }

  private breakdown() {
    const { report, opening, commentary, obligations, issues, isDraft } =
      this.detail;
    const { now } = report;
    this.doc.addPage();
    const balances = [
      ['Fund balance', 'balance'],
      ['Owed to people', 'owed'],
      ['Expected cash', 'cash'],
    ] as const;
    this.table(
      'Opening and closing balances',
      [
        ['BDT / USD', 28],
        ['Opening', 24, true],
        ['Change', 24, true],
        ['Closing', 24, true],
      ],
      balances.map(([label, key]) => ({
        total: key === 'cash',
        cells: [
          label,
          pair(opening[key]),
          change(now[key], opening[key]),
          pair(now[key]),
        ],
      })),
    );
    this.paragraph(
      'Expected cash is the fund balance plus expenses still owed to people. Both amounts are calculated from the ledger.',
    );
    if (commentary.trim()) {
      this.section('Management commentary', 82);
      this.paragraph(
        commentary
          .trim()
          .replace(/\r\n?/g, '\n')
          .replace(/\n{3,}/g, '\n\n'),
      );
    }
    if (isDraft && issues.length) {
      this.table(
        'Review before publication',
        [
          ['Item', 50],
          ['Reason', 50],
        ],
        issues.map((i) => ({ cells: [i.description, i.reason] })),
      );
    }
    this.table(
      'Expenses by category',
      [
        ['Category', 44],
        ['Share', 14, true],
        ['BDT', 21, true],
        ['USD', 21, true],
      ],
      report.categories.map(({ category, total, share }) => ({
        cells: [
          category,
          (share * 100).toFixed(1) + '%',
          amount(total.bdt),
          dollars(total.usd),
        ],
      })),
    );
    this.paragraph(
      'Paid directly by WebLaud this month   ·   BDT ' +
        amount(report.paidByCompany.bdt) +
        '   /   ' +
        dollars(report.paidByCompany.usd),
    );
    this.table(
      'People and reimbursements',
      [
        ['Person', 22],
        ['Put in', 13, true],
        ['Expenses¹', 13, true],
        ['Repaid', 13, true],
        ['Profit', 13, true],
        ['Work', 13, true],
        ['Owed²', 13, true],
      ],
      report.people.map((p) => ({
        cells: [
          p.name,
          pair(p.contributed),
          pair(p.paidForCompany),
          pair(p.paidBack),
          pair(p.withdrawn),
          pair(p.paidForWork),
          pair(p.owed),
        ],
      })),
    );
    this.paragraph(
      '¹ Company costs paid personally this month.   ² Amount still owed at month end. Values show BDT above USD.',
    );
    this.table(
      'Open obligations at month end',
      [
        ['Item', 54],
        ['Status', 22],
        ['Remaining', 24, true],
      ],
      obligations.map((item) => ({
        cells: [
          item.title,
          item.status.replace(/[-_]/g, ' '),
          item.currency + ' ' + amount(item.amount),
        ],
      })),
      'No open obligations at month end.',
    );
    if (obligations.length)
      this.paragraph(
        'These items are listed for reference. Only recorded transactions affect the totals.',
      );
  }

  private ledger() {
    const { entries } = this.detail;
    // Keep room for the ledger heading and its first few rows. A short
    // obligations table can share this page with the transactions.
    if (
      entries.length &&
      this.doc.y + 185 > this.doc.page.height - this.doc.page.margins.bottom
    )
      this.doc.addPage();
    this.table(
      'Transactions · ' + entries.length,
      [
        ['Date / Type', 19],
        ['Description and source', 36],
        ['Original', 17, true],
        ['Rate', 10, true],
        ['BDT / USD', 18, true],
      ],
      entries.map((e) => {
        const source =
          e.person?.name ||
          (e.type === FinanceEntryType.EXPENSE ? 'WebLaud' : '');
        const context = [e.clientSource, source, e.category]
          .filter(Boolean)
          .join(' · ');
        return {
          cells: [
            [e.date ? dates(e.date, false) : 'Month only', types[e.type]],
            [e.description, context],
            [amount(e.amount), e.currency],
            e.rate.toLocaleString('en-US', { maximumFractionDigits: 4 }),
            pair(e.value),
          ],
        };
      }),
    );
    if (entries.length)
      this.paragraph(
        'Rates show BDT per USD as recorded on each transaction. Totals use full precision before rounding.',
      );
  }

  render() {
    this.summary();
    this.breakdown();
    this.ledger();
    return this.finish();
  }
}

export async function renderFinanceReport(
  detail: MonthlyDetail,
): Promise<Buffer> {
  return new FinanceStatement(detail).render();
}
