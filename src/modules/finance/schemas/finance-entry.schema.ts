import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { FinanceCurrency, FinanceEntryType } from '../finance.constants';
import { keepForever } from './append-only';

export type FinanceEntryDocument = FinanceEntry & Document<Types.ObjectId>;

/** Who did something to an entry. The name is kept because accounts can be deleted and the books still have to say who it was. */
@Schema({ _id: false })
export class FinanceBy {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  user?: Types.ObjectId;

  @Prop({ required: true })
  name: string;
}
export const FinanceBySchema = SchemaFactory.createForClass(FinanceBy);

/**
 * One movement of money. Everything in Finance is added up from these — see
 * finance-report.ts. Deleting sets `deletedAt`: the entry leaves every total
 * but can be looked at and restored.
 */
@Schema({ timestamps: true, versionKey: false })
export class FinanceEntry {
  @Prop({
    type: new MongooseSchema(
      {
        kind: { type: String, enum: ['payroll'] },
        payment: MongooseSchema.Types.ObjectId,
        month: String,
      },
      { _id: false },
    ),
    default: null,
  })
  source?: { kind: 'payroll'; payment: Types.ObjectId; month: string } | null;

  @Prop({ type: String, default: null })
  clientSource?: string | null;

  /** Workbook provenance survives edits, including when the payer is confirmed. */
  @Prop({ type: String, default: null })
  importSource?: string | null;

  @Prop({ type: Boolean, default: false })
  payerReviewRequired?: boolean;

  @Prop({ type: String, enum: FinanceEntryType, required: true })
  type: FinanceEntryType;

  /** In `currency`, always above 0. The type says which way the money went. */
  @Prop({ required: true })
  amount: number;

  @Prop({ type: String, enum: FinanceCurrency, required: true })
  currency: FinanceCurrency;

  /** BDT for 1 USD. Saved on the entry so that a new rate never changes old totals. */
  @Prop({ required: true })
  rate: number;

  /** 'YYYY-MM'. Null only on entries that came from the spreadsheet without one. */
  @Prop({ type: String, default: null })
  month: string | null;

  /** Midnight UTC. Null when only the month is known. */
  @Prop({ type: Date, default: null })
  date: Date | null;

  @Prop({ required: true })
  description: string;

  /** Expenses only. */
  @Prop({ type: String, default: null })
  category: string | null;

  /** Who it came from or went to. On an expense, who paid; null means the company did. */
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'FinancePerson',
    default: null,
  })
  person: Types.ObjectId | null;

  @Prop({ default: '' })
  note: string;

  /** Goes up with every change. A save must name the version it started from, so two editors can't overwrite each other. */
  @Prop({ default: 1 })
  version: number;

  @Prop({ type: FinanceBySchema, required: true })
  createdBy: FinanceBy;

  @Prop({ type: FinanceBySchema, required: true })
  updatedBy: FinanceBy;

  @Prop({ type: Date, default: null })
  deletedAt: Date | null;

  @Prop({ type: FinanceBySchema, default: null })
  deletedBy: FinanceBy | null;

  @Prop({ type: String, default: null })
  deleteReason: string | null;

  createdAt: Date;
  updatedAt: Date;
}

export const FinanceEntrySchema = SchemaFactory.createForClass(FinanceEntry);

// The transactions list: not deleted, newest month first.
FinanceEntrySchema.index({ deletedAt: 1, month: -1, date: -1, _id: -1 });

keepForever(FinanceEntrySchema, 'Finance entries');
