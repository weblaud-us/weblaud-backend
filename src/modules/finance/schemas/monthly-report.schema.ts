import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema } from 'mongoose';
import type { MonthlySnapshot } from '../monthly-report';
import { keepForever } from './append-only';

/** A single workspace per month. Published copies never live in this record. */
@Schema({ timestamps: true, versionKey: false })
export class FinanceMonth {
  @Prop({ required: true, unique: true }) month: string;
  @Prop({ default: 0 }) version: number;
  @Prop({ default: true }) hasDraft: boolean;
  @Prop({ default: '' }) commentary: string;
  @Prop({ default: '' }) digest: string;
  @Prop({ default: 0 }) sequence: number;
  @Prop({ type: String, default: null }) publishedAt: string | null;
}
export const FinanceMonthSchema = SchemaFactory.createForClass(FinanceMonth);
keepForever(FinanceMonthSchema, 'Finance months');

@Schema({ versionKey: false })
export class FinancePublication {
  @Prop({ required: true }) month: string;
  @Prop({ required: true }) version: number;
  @Prop({ required: true }) publishedAt: string;
  @Prop({ required: true }) publisher: string;
  @Prop({ default: '' }) commentary: string;
  @Prop({ type: MongoSchema.Types.Mixed, required: true })
  snapshot: MonthlySnapshot;
}
export const FinancePublicationSchema =
  SchemaFactory.createForClass(FinancePublication);
FinancePublicationSchema.index({ month: 1, version: -1 }, { unique: true });
keepForever(FinancePublicationSchema, 'Published financial reports', {
  updates: true,
});
