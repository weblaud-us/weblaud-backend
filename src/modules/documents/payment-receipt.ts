import { Letterhead } from './letterhead';

export function paymentReceipt(payment: {
  invoice: string;
  billTo?: string;
  subject?: string;
  issueDate?: Date;
  id: string;
  amount: number;
  currency: string;
  provider: string;
  date?: Date;
}) {
  const doc = new Letterhead('Payment receipt', 'Client billing');
  const amount = payment.amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  doc.heading('Invoice ' + payment.invoice, {
    label: 'AMOUNT RECEIVED',
    value: payment.currency + ' ' + amount,
  });
  doc.section('Invoice details');
  if (payment.billTo) doc.row('Billed to', payment.billTo, { bold: true });
  if (payment.subject) doc.row('Description', payment.subject);
  if (payment.issueDate)
    doc.row(
      'Invoice date',
      payment.issueDate.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }),
    );
  doc.row('Issued by', 'WebLaud LLC');
  doc.section('Payment details');
  if (payment.date) doc.row('Payment date', payment.date.toUTCString());
  doc.row(
    'Payment record',
    payment.provider === 'manual' ? 'Recorded manually' : 'Stripe',
  );
  doc.row('Payment reference', payment.id);
  doc.note(
    'This receipt confirms the payment shown above. For the current invoice balance, see Billing in your WebLaud portal.',
  );
  return doc.finish();
}
