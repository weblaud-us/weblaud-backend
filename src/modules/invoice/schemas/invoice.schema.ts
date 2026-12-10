import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { PaymentMethod } from 'src/modules/invoice-settings/payment-methods';

export type InvoiceDocument = Invoice & Document;

export enum InvoiceType {
  ONE_OFF = 'one_off',
  DEPOSIT = 'deposit',
  MILESTONE = 'milestone',
  RETAINER = 'retainer',
}

export enum InvoiceStatus {
  DRAFT = 'draft',
  SENT = 'sent',
  PAID = 'paid',
  PARTIALLY_PAID = 'partially_paid',
  OVERDUE = 'overdue',
  VOID = 'void',
}

/** What `qty` counts, which decides the PDF's column headings: Hours/Rate or Qty/Price. */
export enum InvoiceUnit {
  HOURS = 'hours',
  QTY = 'qty',
}

/** An invoice a client can pay now. */
export const PAYABLE_STATUSES = [
  InvoiceStatus.SENT,
  // OVERDUE: flipped purely on the calendar (past dueDate) by
  // InvoiceService.sendOverdueReminders — says nothing about payment, and the
  // overdue invoice is the one a client is most motivated to pay now.
  InvoiceStatus.OVERDUE,
  // PARTIALLY_PAID: charged only the remaining balance (getBalanceDue).
  InvoiceStatus.PARTIALLY_PAID,
];

@Schema({ _id: false })
export class InvoiceLineItem {
  @Prop({ required: true })
  description: string;

  /** Smaller text under the description on the PDF — what the line covers. */
  @Prop({ default: '' })
  detail?: string;

  @Prop({ required: true, min: 0 })
  qty: number;

  @Prop({ required: true, min: 0 })
  unitPrice: number;

  @Prop({ min: 0 })
  amount?: number;
}
export const InvoiceLineItemSchema =
  SchemaFactory.createForClass(InvoiceLineItem);

export interface InvoiceCheckoutAttempt {
  id: string;
  createdAt: Date;
  amount: number;
  currency: string;
  description: string;
  returnUrl: string;
  providerRef?: string;
}

export interface InvoiceBillingLock {
  id: string;
  expiresAt: Date;
}

@Schema({ timestamps: true })
export class Invoice {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Organization',
    required: true,
  })
  organization: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'ClientProject',
    required: true,
  })
  project: Types.ObjectId;

  // Assigned once at creation (InvoiceService.create) — never regenerated on
  // edit, so a draft that's revised repeatedly keeps the same number a
  // client may have already seen quoted to them.
  @Prop({ required: true, unique: true })
  number: string;

  @Prop({ enum: InvoiceType, default: InvoiceType.ONE_OFF })
  type: InvoiceType;

  /** One line saying what this invoice is for. The PDF falls back to the project name. */
  @Prop({ default: '' })
  subject: string;

  /** What the client agreed to, e.g. "Proposal, 17 Nov 2026". */
  @Prop({ default: '' })
  reference: string;

  /** The person the invoice is addressed to; the organization is printed under it. */
  @Prop({ default: '' })
  billToName: string;

  @Prop({ enum: InvoiceUnit, default: InvoiceUnit.QTY })
  unit: InvoiceUnit;

  @Prop({ type: [InvoiceLineItemSchema], default: [] })
  lineItems: InvoiceLineItem[];

  // subtotal/discount/total are server-computed from lineItems,
  // discountPercent and tax on every create/update
  // (InvoiceService.computeTotals) — never trusted from the request body, so
  // a client can't submit a mismatched total.
  @Prop({ required: true, default: 0 })
  subtotal: number;

  @Prop({ default: 0, min: 0, max: 100 })
  discountPercent: number;

  /** The amount discountPercent takes off the subtotal, in whole cents. */
  @Prop({ default: 0 })
  discount: number;

  @Prop({ default: 0 })
  tax: number;

  @Prop({ required: true, default: 0 })
  total: number;

  @Prop({ default: 'USD' })
  currency: string;

  @Prop({ enum: InvoiceStatus, default: InvoiceStatus.DRAFT })
  status: InvoiceStatus;

  @Prop({ required: true })
  issueDate: Date;

  @Prop({ required: true })
  dueDate: Date;

  /**
   * Shown to the client as "Due upon receipt". dueDate is still required: it
   * is when sendOverdueReminders starts treating the invoice as late.
   */
  @Prop({ default: false })
  dueOnReceipt: boolean;

  @Prop()
  paidAt?: Date;

  // Bounds InvoiceService.sendOverdueReminders: an invoice overdue for
  // months shouldn't re-notify its client daily forever. lastReminderAt is
  // informational (surfaced on the invoice), reminderCount is what the job
  // actually gates on.
  @Prop({ default: 0 })
  reminderCount: number;

  @Prop()
  lastReminderAt?: Date;

  @Prop({ default: '' })
  notes: string;

  /**
   * Copied from InvoiceSettings.defaultTerms when the invoice is made, so
   * changing the defaults never rewrites an invoice a client already has.
   * `{client}` and `{due}` are filled in on the PDF — see fillTerm.
   */
  @Prop({ type: [String], default: [] })
  terms: string[];

  /**
   * Ways to pay offered on this invoice. `default: undefined` matters: an
   * invoice from before this existed must read as "never chosen" (use the
   * defaults in InvoiceSettings), not as the empty list, which means "none".
   */
  @Prop({ type: [String], enum: PaymentMethod, default: undefined })
  paymentMethods?: PaymentMethod[];

  /**
   * Opens the public card page for this invoice (InvoiceService.
   * ensurePayToken). Kept readable, unlike a contract's hashed signing token,
   * because the PDF is drawn afresh on every download and must carry the same
   * link each time. Never selected by default, so no list or detail response
   * can leak it.
   */
  @Prop({ select: false })
  payToken?: string;

  @Prop({ type: MongooseSchema.Types.Mixed, select: false })
  checkoutAttempt?: InvoiceCheckoutAttempt;

  @Prop({ type: MongooseSchema.Types.Mixed, select: false })
  billingLock?: InvoiceBillingLock;

  @Prop({ default: false })
  paymentArrangedSeparately?: boolean;

  @Prop()
  voidedBeforeIssue?: boolean;

  // --- Retainer recurrence (only meaningful when type === RETAINER) ---

  /** Marks this invoice as the template a scheduled job clones from — see InvoiceService.generateDueRetainers. */
  @Prop({ default: false })
  recurring: boolean;

  @Prop()
  recurrenceIntervalDays?: number;

  /** Set only on a generated clone, pointing back at its template. Templates never have this set — that distinction is what stops the job from cloning a clone. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Invoice' })
  recurringSourceId?: Types.ObjectId;

  /** Set only on the template, each time the job clones it — drives "is the next one due yet". */
  @Prop()
  lastGeneratedAt?: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;
}

export const InvoiceSchema = SchemaFactory.createForClass(Invoice);

InvoiceSchema.index({ organization: 1, createdAt: -1 });
InvoiceSchema.index({ project: 1, createdAt: -1 });
// Dashboard query indexes. autoIndex is off in production
// (config/database.config.ts), so run `pnpm sync:indexes` after deploying.
InvoiceSchema.index({ status: 1, createdAt: -1 });
InvoiceSchema.index({ project: 1, status: 1, paidAt: -1 });
