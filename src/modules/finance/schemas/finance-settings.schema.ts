import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type FinanceSettingsDocument = FinanceSettings &
  Document<Types.ObjectId>;

/** One record, always under this id. */
export const FINANCE_SETTINGS_ID = new Types.ObjectId(
  '000000000000000000000001',
);

@Schema({ timestamps: true, versionKey: false })
export class FinanceSettings {
  @Prop({ type: [String], default: [] }) extraCategories?: string[];
  /** BDT for 1 USD, filled in on new entries. Null until someone sets it. */
  @Prop({ type: Number, default: null })
  defaultRate: number | null;
}

export const FinanceSettingsSchema =
  SchemaFactory.createForClass(FinanceSettings);
