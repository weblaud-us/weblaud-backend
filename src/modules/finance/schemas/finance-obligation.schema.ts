import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import { FinanceCurrency } from '../finance.constants';
import { keepForever } from './append-only';
import { FinanceEntry } from './finance-entry.schema';
import { FinancePerson } from './finance-person.schema';

export const OBLIGATION_KINDS = ['contribution', 'advance', 'note'] as const;
export type ObligationKind = (typeof OBLIGATION_KINDS)[number];

/** A commitment or historical note. Only ledger entries move money. */
@Schema({ timestamps: true, versionKey: false })
export class FinanceObligation {
  @Prop({ type: String, enum: OBLIGATION_KINDS, required: true })
  kind: ObligationKind;

  @Prop({ required: true })
  description: string;

  @Prop({ required: true })
  month: string;

  @Prop({
    type: MongoSchema.Types.ObjectId,
    ref: FinancePerson.name,
    default: null,
  })
  person: Types.ObjectId | null;

  @Prop({ required: true })
  amount: number;

  @Prop({ type: String, enum: FinanceCurrency, required: true })
  currency: FinanceCurrency;

  @Prop({ required: true })
  rate: number;

  @Prop({ default: '' })
  note: string;

  @Prop({ type: String, default: null })
  importSource: string | null;

  /** Documentary settlements from the workbook, non-cash closures and waivers. */
  @Prop({ type: String, default: null })
  settledMonth: string | null;

  @Prop({ default: '' })
  settlementNote: string;

  @Prop({
    type: [{ type: MongoSchema.Types.ObjectId, ref: FinanceEntry.name }],
    default: [],
  })
  payments: Types.ObjectId[];

  @Prop({ default: 1 })
  version: number;
}

export const FinanceObligationSchema =
  SchemaFactory.createForClass(FinanceObligation);
keepForever(FinanceObligationSchema, 'Finance obligations');
