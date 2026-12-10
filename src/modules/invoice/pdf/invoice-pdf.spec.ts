import { PDFDocument, PDFArray, PDFDict, PDFName, PDFString } from 'pdf-lib';
import {
  ALL_PAYMENT_METHODS,
  PaymentMethod,
  paymentOptions,
  PaymentSettings,
} from 'src/modules/invoice-settings/payment-methods';
import { InvoiceStatus, InvoiceUnit } from '../schemas/invoice.schema';
import {
  buildInvoicePdfModel,
  formatInvoiceDate,
  InvoicePdfInvoice,
  InvoicePdfSettings,
} from './invoice-pdf.model';
import { renderInvoicePdf } from './invoice-pdf.renderer';

/** Made-up account: real bank details never belong in the repository. */
const settings: InvoicePdfSettings & PaymentSettings = {
  companyName: 'Weblaud LLC',
  companyAddress: '1621 Central Ave, Cheyenne, WY 82001, USA',
  companyEmail: 'info@weblaud.com',
  companyPhone: '+1 (307) 220 9766',
  paymentHeading: 'Bank transfer to our USD account',
  paymentCurrency: 'USD',
  accountHolder: 'Example Holder',
  accountType: 'Deposit',
  routingNumber: '000000000',
  accountNumber: '111122223333',
  swiftBic: 'EXAMPLEXXX',
  paymentHint: 'Use the routing number from the US.',
  paymentNotes: 'ACH is preferred.\n\nFees are paid by the sender.',
  closingLine: 'Thank you for choosing Weblaud.',
  wiseLink: 'https://wise.com/pay/business/example',
  paypalLink: 'https://paypal.me/example',
  otherName: 'Payoneer',
  otherLink: 'https://example.com/pay',
  defaultPaymentMethods: ALL_PAYMENT_METHODS,
};
const CARD_URL = 'https://weblaud.com/portal/pay/id/token';

const invoice: InvoicePdfInvoice = {
  number: 'WL-SN-002',
  status: InvoiceStatus.SENT,
  subject: 'Phase 1 Acceptance & Phase 2 Feature Completion (50%)',
  reference: 'Proposal, 17 Nov 2026',
  billToName: 'Cole Patton',
  unit: InvoiceUnit.HOURS,
  lineItems: [
    {
      description: 'Phase 1',
      detail: 'Remaining Phase 1 balance. '.repeat(6),
      qty: 36,
      unitPrice: 20,
    },
    {
      description: 'Phase 2',
      detail: 'First half of Phase 2. '.repeat(6),
      qty: 72,
      unitPrice: 20,
    },
  ],
  subtotal: 2160,
  discountPercent: 10,
  discount: 216,
  tax: 0,
  total: 1944,
  currency: 'USD',
  issueDate: new Date('2026-12-07T00:00:00Z'),
  dueDate: new Date('2026-12-21T00:00:00Z'),
  dueOnReceipt: true,
  terms: ['Payment is due {due}.', 'Owned exclusively by {client}.'],
};

const build = (
  overrides: Partial<InvoicePdfInvoice> = {},
  amountPaid = 0,
  paymentMethods: PaymentMethod[] = [PaymentMethod.BANK],
) => {
  const merged = { ...invoice, ...overrides };
  return buildInvoicePdfModel({
    invoice: merged,
    organization: { name: 'SiteNorm', address: '' },
    project: { name: 'SiteNorm App' },
    settings,
    amountPaid,
    options: paymentOptions({
      invoice: { ...merged, paymentMethods },
      settings,
      balance: merged.total - amountPaid,
      cardUrl: CARD_URL,
    }),
  });
};

async function load(model: ReturnType<typeof build>) {
  const chunks: Buffer[] = [];
  for await (const chunk of renderInvoicePdf(model)) {
    chunks.push(chunk as Buffer);
  }
  return PDFDocument.load(Buffer.concat(chunks));
}

describe('buildInvoicePdfModel', () => {
  it('produces the wording of the approved design', () => {
    const model = build();

    expect(model.runningHead).toBe('SiteNorm · Invoice WL-SN-002');
    expect(model.amount).toEqual({
      label: 'AMOUNT DUE',
      value: '$1,944.00',
      note: 'USD · Due upon receipt',
    });
    expect(model.meta.map((m) => m.value)).toEqual([
      '7 Dec 2026',
      'Upon receipt',
      'Proposal, 17 Nov 2026',
    ]);
    expect(model.billTo).toEqual(['Cole Patton', 'SiteNorm']);
    expect(model.columns).toEqual({ quantity: 'Hours', price: 'Rate' });
    expect(model.totals).toEqual([
      { label: 'Subtotal', value: '$2,160.00' },
      { label: 'Discount (10% flat)', value: '−$216.00', accent: true },
    ]);
    expect(model.grandTotal).toEqual({
      label: 'Total due (USD)',
      value: '$1,944.00',
    });
    expect(model.payment?.callToAction).toBe('PAY $1,944.00');
    expect(model.payment?.notes).toEqual([
      'ACH is preferred.',
      'Fees are paid by the sender.',
    ]);
    expect(model.terms).toEqual([
      'Payment is due upon receipt.',
      'Owned exclusively by SiteNorm.',
    ]);
    expect(model.filename).toBe('Weblaud_Invoice_WL-SN-002_SiteNorm.pdf');
  });

  it('prints the due date when there is one', () => {
    const model = build({ dueOnReceipt: false });
    expect(model.amount.note).toBe('USD · Due by 21 December 2026');
    expect(model.meta[1].value).toBe('21 Dec 2026');
    expect(model.terms[0]).toBe('Payment is due by 21 December 2026.');
  });

  it('asks only for the balance once part has been paid', () => {
    const model = build({ status: InvoiceStatus.PARTIALLY_PAID }, 900.1);
    expect(model.amount.value).toBe('$1,043.90');
    expect(model.totals.slice(-2)).toEqual([
      { label: 'Total', value: '$1,944.00' },
      { label: 'Paid to date', value: '−$900.10', accent: true },
    ]);
    expect(model.grandTotal.label).toBe('Balance due (USD)');
    expect(model.payment?.callToAction).toBe('PAY $1,043.90');
  });

  it.each([
    [InvoiceStatus.PAID, 'PAID', 1944],
    [InvoiceStatus.VOID, 'VOID', 0],
  ])('never asks for money on a %s invoice', (status, label, paid) => {
    const model = build({ status }, paid);
    expect(model.amount.label).toBe(label);
    expect(model.amount.value).toBe('$1,944.00');
    expect(model.payment).toBeNull();
  });

  it('leaves the section out when there is no way to pay', () => {
    expect(build({}, 0, []).payment).toBeNull();
    expect(build({ currency: 'EUR' }).payment).toBeNull();
    expect(build({ currency: 'usd' }).payment).not.toBeNull();
  });

  it('adds no buttons to the approved bank-only design', () => {
    expect(build().payment?.buttons).toEqual([]);
  });

  it('prints no bank details when bank transfer is not ticked', () => {
    const { payment } = build({}, 0, [PaymentMethod.PAYPAL]);
    expect(payment?.heading).toBe('Pay online');
    expect(payment?.buttons).toEqual([
      { label: 'Pay with PayPal', url: 'https://paypal.me/example/1944USD' },
    ]);
    const printed = JSON.stringify(payment);
    expect(printed).toContain('WL-SN-002');
    expect(printed).not.toContain(settings.accountNumber);
    expect(printed).not.toContain(settings.routingNumber);
  });

  it('copes with an invoice made before these fields existed', () => {
    const model = build({
      subject: undefined,
      reference: undefined,
      billToName: undefined,
      unit: undefined,
      discountPercent: undefined,
      discount: undefined,
      dueOnReceipt: undefined,
      terms: undefined,
      lineItems: [{ description: 'Work', qty: 1, unitPrice: 2160 }],
    });
    expect(model.subject).toBe('SiteNorm App');
    expect(model.meta[2].value).toBe('—');
    expect(model.billTo).toEqual(['SiteNorm']);
    expect(model.columns).toEqual({ quantity: 'Qty', price: 'Price' });
    expect(model.totals).toHaveLength(1);
    expect(model.terms).toEqual([]);
  });

  it('keeps the filename safe for a header', () => {
    const model = buildInvoicePdfModel({
      invoice,
      organization: { name: 'Müller "&" Söhne;\r\nGmbH' },
      project: null,
      settings,
      amountPaid: 0,
      options: { bank: false, links: [] },
    });
    expect(model.filename).toMatch(/^[\w.-]+$/);
  });
});

describe('formatInvoiceDate', () => {
  it('reads the stored date in UTC and abbreviates every month to three letters', () => {
    const date = new Date('2026-09-01T00:00:00Z');
    expect(formatInvoiceDate(date)).toBe('1 September 2026');
    expect(formatInvoiceDate(date, true)).toBe('1 Sep 2026');
  });
});

describe('renderInvoicePdf', () => {
  it('marks draft previews and omits payment instructions', () => {
    const model = build({ status: InvoiceStatus.DRAFT }, 0, ALL_PAYMENT_METHODS);
    expect(model.runningHead).toContain('DRAFT');
    expect(model.payment).toBeNull();
  });
  it('fits the approved design on one US Letter page', async () => {
    const pdf = await load(build());
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
  });

  it('still fits on one page with every payment method, each button a working link', async () => {
    const model = build(
      {
        // The approved invoice's shape: 3 + 2 detail lines and 4 terms.
        terms: ['One.', 'Two.', 'Three.', 'Four.'],
        lineItems: [
          { ...invoice.lineItems[0], detail: 'word '.repeat(36) },
          { ...invoice.lineItems[1], detail: 'word '.repeat(24) },
        ],
      },
      0,
      ALL_PAYMENT_METHODS,
    );
    const pdf = await load(model);
    expect(pdf.getPageCount()).toBe(1);

    const annots = pdf.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
    const links = annots.asArray().map((ref) => {
      const annot = pdf.context.lookup(ref, PDFDict);
      const rect = annot.lookup(PDFName.of('Rect'), PDFArray);
      return {
        url: annot
          .lookup(PDFName.of('A'), PDFDict)
          .lookup(PDFName.of('URI'), PDFString)
          .asString(),
        box: rect.asArray().map((n) => Number(String(n))),
      };
    });
    expect(links.map((l) => l.url)).toEqual(
      model.payment?.buttons.map((b) => b.url),
    );
    // Side by side and inside the page's margins, in PDF points.
    for (const [i, { box }] of links.entries()) {
      expect(box[0]).toBeGreaterThanOrEqual(61);
      expect(box[2]).toBeLessThanOrEqual(551);
      if (i > 0) expect(box[0]).toBeGreaterThanOrEqual(links[i - 1].box[2]);
    }
  });

  it('continues on further pages when there are many items', async () => {
    const lineItems = Array.from({ length: 15 }, () => invoice.lineItems[0]);
    const pdf = await load(build({ lineItems }));
    expect(pdf.getPageCount()).toBe(3);
  });

  it('splits an item that is longer than a page', async () => {
    const detail = 'lorem ipsum dolor '.repeat(500) + 'x'.repeat(300);
    const lineItems = [{ ...invoice.lineItems[0], detail }];
    const pdf = await load(build({ lineItems }));
    expect(pdf.getPageCount()).toBeGreaterThan(2);
  });
});
