import { PaymentOptions } from 'src/modules/invoice-settings/payment-methods';
import { InvoiceStatus, InvoiceUnit } from '../schemas/invoice.schema';
import { balanceOf } from '../invoice-money';

/** What the PDF needs from an invoice. Structural, so a document, a lean object or a test fixture all fit. */
export interface InvoicePdfInvoice {
  number: string;
  status: InvoiceStatus;
  subject?: string;
  reference?: string;
  billToName?: string;
  unit?: InvoiceUnit;
  lineItems: {
    description: string;
    detail?: string;
    qty: number;
    unitPrice: number;
    amount?: number;
  }[];
  subtotal: number;
  discountPercent?: number;
  discount?: number;
  tax?: number;
  total: number;
  currency: string;
  issueDate: Date;
  dueDate: Date;
  dueOnReceipt?: boolean;
  paidAt?: Date;
  terms?: string[];
  notes?: string;
}

/** What the PDF needs from InvoiceSettings. */
export interface InvoicePdfSettings {
  companyName: string;
  companyAddress: string;
  companyEmail: string;
  companyPhone: string;
  paymentHeading: string;
  accountHolder: string;
  accountType: string;
  routingNumber: string;
  accountNumber: string;
  swiftBic: string;
  paymentHint: string;
  paymentNotes: string;
  closingLine: string;
}

export interface LabelledValue {
  label: string;
  value: string;
}

/** Every string on the page, already formatted. The renderer only places them. */
export interface InvoicePdfModel {
  draft: boolean;
  number: string;
  issueDate: string;
  subject: string;
  runningHead: string;
  amount: { label: string; value: string; note: string };
  meta: LabelledValue[];
  from: string[];
  billTo: string[];
  columns: { quantity: string; price: string };
  items: {
    title: string;
    detail: string;
    quantity: string;
    price: string;
    amount: string;
  }[];
  totals: (LabelledValue & { accent?: boolean })[];
  grandTotal: LabelledValue;
  payment: {
    heading: string;
    left: LabelledValue[];
    right: LabelledValue[];
    hint: string;
    callToAction: string;
    notes: string[];
    buttons: { label: string; url: string }[];
  } | null;
  terms: string[];
  notes: string;
  closingLine: string;
  footer: string;
  filename: string;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * "7 December 2026" / "7 Dec 2026". Read in UTC: dates picked in the admin form
 * are stored as UTC midnight, so a server west of Greenwich would otherwise
 * print the day before. Month names are spelled out here because en-GB
 * abbreviates September as "Sept".
 */
export function formatInvoiceDate(date: Date, short = false): string {
  const month = MONTHS[date.getUTCMonth()];
  return `${date.getUTCDate()} ${short ? month.slice(0, 3) : month} ${date.getUTCFullYear()}`;
}

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
    }).format(amount);
  } catch {
    // `currency` is free text on the invoice form, not a checked ISO code.
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/** A true minus sign (U+2212), not a hyphen. */
const negative = (amount: number, currency: string) =>
  `−${formatMoney(amount, currency)}`;

const trimNumber = (value: number) =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);

const slug = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '_');

/** Ready for Content-Disposition: ASCII letters, digits, "-", "_" and "." only. */
export function invoiceFilename(number: string, client: string): string {
  return (
    ['Weblaud_Invoice', slug(number), slug(client)].filter(Boolean).join('_') +
    '.pdf'
  );
}

/** Terms can mention the client and the due date, so one default text suits every invoice. */
export function fillTerm(term: string, client: string, due: string): string {
  return term
    .replace(/\{client\}/gi, () => client)
    .replace(/\{due\}/gi, () => due);
}

export function buildInvoicePdfModel(params: {
  invoice: InvoicePdfInvoice;
  organization: { name?: string; address?: string } | null;
  project: { name?: string } | null;
  settings: InvoicePdfSettings;
  /** Σ succeeded payments — see InvoiceService.sumSucceededPayments. */
  amountPaid: number;
  /** Which ways to pay to print — see paymentOptions. */
  options: PaymentOptions;
}): InvoicePdfModel {
  const { invoice, settings, amountPaid, options } = params;
  const client = params.organization?.name ?? '';
  const { currency } = invoice;
  const money = (amount: number) => formatMoney(amount, currency);

  const isPaid = invoice.status === InvoiceStatus.PAID;
  const isVoid = invoice.status === InvoiceStatus.VOID;
  const draft = invoice.status === InvoiceStatus.DRAFT;
  const isPartlyPaid = !isPaid && !isVoid && amountPaid > 0;
  const balance = balanceOf(invoice.total, amountPaid, currency);

  const issueDate = formatInvoiceDate(invoice.issueDate);
  const due = invoice.dueOnReceipt
    ? 'upon receipt'
    : `by ${formatInvoiceDate(invoice.dueDate)}`;

  const totals: InvoicePdfModel['totals'] = [
    { label: 'Subtotal', value: money(invoice.subtotal) },
  ];
  if (invoice.discount) {
    totals.push({
      label: `Discount (${trimNumber(invoice.discountPercent ?? 0)}% flat)`,
      value: negative(invoice.discount, currency),
      accent: true,
    });
  }
  if (invoice.tax) totals.push({ label: 'Tax', value: money(invoice.tax) });
  if (isPartlyPaid) {
    totals.push({ label: 'Total', value: money(invoice.total) });
    totals.push({
      label: 'Paid to date',
      value: negative(amountPaid, currency),
      accent: true,
    });
  }

  let amount: InvoicePdfModel['amount'];
  let grandTotal: LabelledValue;
  if (isPaid) {
    amount = {
      label: 'PAID',
      value: money(invoice.total),
      note: invoice.paidAt
        ? `${currency} · Paid ${formatInvoiceDate(invoice.paidAt)}`
        : `${currency} · Paid in full`,
    };
    grandTotal = {
      label: `Total paid (${currency})`,
      value: money(invoice.total),
    };
  } else if (isVoid) {
    amount = {
      label: 'VOID',
      value: money(invoice.total),
      note: `${currency} · No payment due`,
    };
    grandTotal = {
      label: `Total, void (${currency})`,
      value: money(invoice.total),
    };
  } else {
    amount = {
      label: 'AMOUNT DUE',
      value: money(balance),
      note: `${currency} · Due ${due}`,
    };
    grandTotal = {
      label: `${isPartlyPaid ? 'Balance' : 'Total'} due (${currency})`,
      value: money(balance),
    };
  }

  const showPayment =
    !draft &&
    !isPaid &&
    !isVoid &&
    balance > 0 &&
    (options.bank || options.links.length > 0);
  const present = (rows: LabelledValue[]) => rows.filter((row) => row.value);

  return {
    draft,
    number: invoice.number,
    issueDate,
    subject: invoice.subject || params.project?.name || '',
    runningHead: [draft ? 'DRAFT' : '', client, `Invoice ${invoice.number}`]
      .filter(Boolean)
      .join(' · '),
    amount,
    meta: [
      {
        label: 'INVOICE DATE',
        value: formatInvoiceDate(invoice.issueDate, true),
      },
      {
        label: 'DUE DATE',
        value: invoice.dueOnReceipt
          ? 'Upon receipt'
          : formatInvoiceDate(invoice.dueDate, true),
      },
      {
        label: 'REFERENCE',
        // The project name stands in unless it is already the subject line.
        value:
          invoice.reference || (invoice.subject && params.project?.name) || '—',
      },
    ],
    from: [
      settings.companyName,
      settings.companyAddress,
      [settings.companyEmail, settings.companyPhone]
        .filter(Boolean)
        .join(' · '),
    ].filter(Boolean),
    billTo: [invoice.billToName, client, params.organization?.address].filter(
      (line): line is string => Boolean(line),
    ),
    columns:
      invoice.unit === InvoiceUnit.HOURS
        ? { quantity: 'Hours', price: 'Rate' }
        : { quantity: 'Qty', price: 'Price' },
    items: invoice.lineItems.map((item) => ({
      title: item.description,
      detail: item.detail ?? '',
      quantity: trimNumber(item.qty),
      price: money(item.unitPrice),
      amount: money(item.amount ?? item.qty * item.unitPrice),
    })),
    totals,
    grandTotal,
    payment: showPayment
      ? {
          ...(options.bank
            ? {
                heading: settings.paymentHeading,
                left: present([
                  { label: 'Account holder', value: settings.accountHolder },
                  {
                    label: 'Routing (ACH & wire)',
                    value: settings.routingNumber,
                  },
                  { label: 'Account number', value: settings.accountNumber },
                ]),
                right: present([
                  { label: 'Account type', value: settings.accountType },
                  { label: 'Swift / BIC', value: settings.swiftBic },
                  { label: 'Reference', value: invoice.number },
                ]),
                hint: settings.paymentHint,
                notes: settings.paymentNotes
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean),
              }
            : {
                heading: 'Pay online',
                left: [],
                right: [],
                hint: `Click a button below. Please give ${invoice.number} as the reference.`,
                // The saved notes are about bank transfers.
                notes: [],
              }),
          callToAction: `PAY ${money(balance)}`,
          buttons: options.links.map(({ label, url }) => ({ label, url })),
        }
      : null,
    terms: (invoice.terms ?? []).map((term) => fillTerm(term, client, due)),
    notes: invoice.notes ?? '',
    closingLine: settings.closingLine,
    footer: [settings.companyName, settings.companyEmail, settings.companyPhone]
      .filter(Boolean)
      .join(' · '),
    filename: invoiceFilename(invoice.number, client),
  };
}
