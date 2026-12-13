import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { ALL_PAYMENT_METHODS, PaymentMethod } from '../payment-methods';

export type InvoiceSettingsDocument = InvoiceSettings & Document;

/**
 * One record: what every invoice PDF says about Weblaud itself. The company
 * details are already public, so they have defaults; the bank account has
 * none and is only ever entered in the dashboard. Until an account number is
 * saved, the PDF leaves out its "How to Pay" section.
 */
@Schema({ timestamps: true })
export class InvoiceSettings {
  @Prop({ default: 'Weblaud LLC' })
  companyName: string;

  @Prop({ default: '1621 Central Ave, Cheyenne, WY 82001, USA' })
  companyAddress: string;

  @Prop({ default: 'info@weblaud.com' })
  companyEmail: string;

  @Prop({ default: '+1 (307) 220 9766' })
  companyPhone: string;

  @Prop({ default: 'Bank transfer to our Wise USD account' })
  paymentHeading: string;

  /** Invoices in any other currency don't show this account. */
  @Prop({ default: 'USD' })
  paymentCurrency: string;

  @Prop({ default: '' })
  accountHolder: string;

  @Prop({ default: '' })
  accountType: string;

  @Prop({ default: '' })
  routingNumber: string;

  @Prop({ default: '' })
  accountNumber: string;

  @Prop({ default: '' })
  swiftBic: string;

  /** Small print under the account details. */
  @Prop({
    default:
      'Use the routing number from the US; use Swift/BIC from outside the US.',
  })
  paymentHint: string;

  /** Under "PAY $…" in the black box, one sentence per line. */
  @Prop({
    default:
      'ACH is preferred: it is free to receive.\nAny transfer or wire fees are paid by the sender.',
  })
  paymentNotes: string;

  /** https://wise.com/pay/business/NAME — checked by normalizeWiseLink. */
  @Prop({ default: '' })
  wiseLink: string;

  /** https://paypal.me/NAME — checked by normalizePaypalLink. */
  @Prop({ default: '' })
  paypalLink: string;

  /** One more method of the admin's own, shown as "Pay with {otherName}". */
  @Prop({ default: '' })
  otherName: string;

  @Prop({ default: '' })
  otherLink: string;

  /** Ticked on a new invoice. One that isn't set up is never printed, ticked or not. */
  @Prop({
    type: [String],
    enum: PaymentMethod,
    default: () => [...ALL_PAYMENT_METHODS],
  })
  defaultPaymentMethods: PaymentMethod[];

  /** Starting terms for a new invoice. `{client}` and `{due}` are filled in on the PDF. */
  @Prop({
    type: [String],
    default: [
      'Payment is due {due}. Unpaid invoices pause the schedule for the work that follows.',
      'On payment, all custom code, designs and deliverables covered by this invoice are owned exclusively by {client}.',
    ],
  })
  defaultTerms: string[];

  @Prop({ default: 'Thank you for choosing Weblaud.' })
  closingLine: string;
}

export const InvoiceSettingsSchema =
  SchemaFactory.createForClass(InvoiceSettings);
