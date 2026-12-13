import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { FinancePersonKind } from '../finance.constants';
import { keepForever } from './append-only';

export type FinancePersonDocument = FinancePerson & Document<Types.ObjectId>;

/**
 * Someone money comes from or goes to. Not a user account: former partners
 * and outside workers have none, and the books must outlive an account that
 * gets deleted. Someone who is no longer involved is made inactive.
 */
@Schema({ timestamps: true, versionKey: false })
export class FinancePerson {
  @Prop({ required: true })
  name: string;

  @Prop({ type: String, enum: FinancePersonKind, required: true })
  kind: FinancePersonKind;

  /** Inactive people keep their history but aren't offered on new entries. */
  @Prop({ default: true })
  active: boolean;

  @Prop({ default: '' })
  note: string;
}

export const FinancePersonSchema = SchemaFactory.createForClass(FinancePerson);

// Case-insensitive: "arif" and "Arif" would split one person's balance in two.
FinancePersonSchema.index(
  { name: 1 },
  { unique: true, collation: { locale: 'en', strength: 2 } },
);

keepForever(FinancePersonSchema, 'People in Finance');
