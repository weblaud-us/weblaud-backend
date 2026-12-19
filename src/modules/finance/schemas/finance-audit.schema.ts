import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';
import { keepForever } from './append-only';

export type FinanceAuditDocument = FinanceAudit & Document<Types.ObjectId>;

export enum FinanceAction {
  CREATED = 'created',
  IMPORTED = 'imported',
  UPDATED = 'updated',
  DELETED = 'deleted',
  RESTORED = 'restored',
}

export enum FinanceSubject {
  REPORT = 'report',
  OBLIGATION = 'obligation',
  ENTRY = 'entry',
  PERSON = 'person',
  SETTINGS = 'settings',
  /** Someone's access to Finance. `entityId` is the user. */
  ACCESS = 'access',
}

/**
 * The finance history: one row per change, with the record before and after.
 *
 * Not the general AuditLog. AuditLogService.record() deliberately swallows
 * failures, and here a change must not go through without its row; and every
 * admin can read that log, while the books are only for people with finance
 * access. Rows are written by FinanceHistoryService, in the same transaction
 * as the change.
 */
@Schema({
  timestamps: { createdAt: 'at', updatedAt: false },
  versionKey: false,
})
export class FinanceAudit {
  /** Empty for the spreadsheet import, which no account ran. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  actor?: Types.ObjectId;

  /** As it was at the time. Accounts can be renamed or deleted. */
  @Prop({ required: true })
  actorName: string;

  @Prop({ type: String, enum: FinanceAction, required: true })
  action: FinanceAction;

  @Prop({ type: String, enum: FinanceSubject, required: true })
  entity: FinanceSubject;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  entityId: Types.ObjectId;

  /** What it was about, readable on its own: the description, or the person's name. */
  @Prop({ required: true })
  label: string;

  /** Null when there was nothing before: created, or restored after a delete. */
  @Prop({ type: Object, default: null })
  before: Record<string, unknown> | null;

  /** Null after a delete. */
  @Prop({ type: Object, default: null })
  after: Record<string, unknown> | null;

  /** Why, for a delete. For an import, the sheet and row it came from. */
  @Prop()
  reason?: string;

  @Prop()
  ip?: string;

  at: Date;
}

export const FinanceAuditSchema = SchemaFactory.createForClass(FinanceAudit);

FinanceAuditSchema.index({ at: -1, _id: -1 });
FinanceAuditSchema.index({ entityId: 1, at: -1 });

keepForever(FinanceAuditSchema, 'Finance history', { updates: true });
