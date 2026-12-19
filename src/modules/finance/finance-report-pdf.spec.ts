import { Types } from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import PDFKit from 'pdfkit';
import {
  FinanceCurrency,
  FinanceEntryType,
  FinancePersonKind,
} from './finance.constants';
import { renderFinanceReport } from './finance-report-pdf';
import { monthlySnapshot, type MonthlyDetail } from './monthly-report';

function statement(count: number): MonthlyDetail {
  const month = '2026-01';
  const person = new Types.ObjectId();
  const snapshot = monthlySnapshot(month, {
    people: [
      {
        _id: person,
        name: 'Robin Example',
        kind: FinancePersonKind.PARTNER,
        active: true,
      },
    ],
    obligations: [],
    entries: Array.from({ length: count }, (_, i) => ({
      _id: new Types.ObjectId(),
      type: FinanceEntryType.EXPENSE,
      amount: 1250,
      currency: FinanceCurrency.BDT,
      rate: 125,
      category: 'Equipment',
      person,
      month,
      date: i ? new Date('2026-01-29T00:00:00Z') : null,
      description: 'Expense ' + (i + 1) + ' · ' + 'Office equipment '.repeat(5),
      clientSource: null,
      payerReviewRequired: false,
    })),
  });
  return {
    ...snapshot,
    month,
    version: 2,
    versions: [1, 2],
    hasDraft: false,
    isDraft: false,
    publishedAt: '2026-02-03T20:30:00Z',
    publisher: 'Editor',
    revision: '',
    blocked: 0,
    stale: false,
    commentary: 'Quarterly equipment renewal.',
  };
}

describe('Monthly financial PDF', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the release, currency and table context across pages without printing private details', async () => {
    const detail = statement(49);
    detail.entries[0].note = 'Internal note';
    detail.issues = [
      { id: '1', description: 'Private review', reason: 'Check' },
    ];
    detail.obligations.push({
      title: 'Fund contribution',
      amount: 100,
      status: 'Outstanding',
      currency: 'USD',
    });
    const draw = jest.spyOn(PDFKit.prototype, 'text');
    const bytes = await renderFinanceReport(detail);
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getAuthor()).toBe('WebLaud LLC');
    expect(pdf.getTitle()).toBe('Financial report · January 2026 · Version 2');
    expect(pdf.getPageCount()).toBeGreaterThan(3);
    const lines = draw.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual(
      expect.arrayContaining([
        'Dec 2025',
        'Published 4 Feb 2026 by Editor',
        'Month only',
        '29 Jan',
        'Operating result',
        '1,250.00',
        '$10.00',
        'Fund contribution',
        'USD 100.00',
        detail.commentary,
        detail.entries[48].description.trim(),
      ]),
    );
    expect(lines.filter((s) => s === 'Date / Type').length).toBeGreaterThan(1);
    expect(
      lines.filter((s) => s.startsWith('Confidential   /   Page ')),
    ).toHaveLength(pdf.getPageCount());
    expect(lines.join(' ')).not.toMatch(/Internal note|Private review/);
  });

  it('labels drafts, includes review issues and handles a zero-activity month', async () => {
    const detail = statement(0);
    detail.isDraft = true;
    detail.publishedAt = null;
    detail.publisher = null;
    detail.commentary = 'Review the statement before release. '.repeat(125);
    detail.issues = [
      { id: '1', description: 'Date missing', reason: 'Assign a month' },
    ];
    const draw = jest.spyOn(PDFKit.prototype, 'text');
    const pdf = await PDFDocument.load(await renderFinanceReport(detail));
    expect(pdf.getTitle()).toContain('DRAFT');
    const lines = draw.mock.calls.map(([line]) => String(line));
    expect(lines).toContain('Assign a month');
    expect(lines).toContain('Transactions · 0');
    expect(lines).not.toContain('Monthly activity in BDT');
  });
});
