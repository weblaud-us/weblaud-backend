import { Schema, Types, Connection, ClientSession } from 'mongoose';
import { ServiceUnavailableException } from '@nestjs/common';
import { defaultRule } from './calendar';
const id = Schema.Types.ObjectId,
  mixed = Schema.Types.Mixed;
const user = { type: id, ref: 'User', required: true };
const common = { user, month: { type: String, required: true } };
const options = { timestamps: true, versionKey: false } as const;
export const controlId = new Types.ObjectId('000000000000000000000002');
export const workSchemas = {
  EmploymentProfile: new Schema(
    {
      user,
      startDate: String,
      endDate: String,
      firstPayrollMonth: String,
      revision: Number,
      history: [mixed],
    },
    options,
  ).index({ user: 1 }, { unique: true }),
  EmploymentTerms: new Schema(
    {
      user,
      effectiveMonth: String,
      revision: Number,
      employmentType: { type: String, enum: ['remote', 'onsite'] },
      salary: {
        type: new Schema(
          { basic: Number, houseRent: Number, otherBenefits: Number },
          { _id: false },
        ),
        select: false,
      },
      setBy: id,
      setByName: String,
      at: Date,
    },
    options,
  ).index({ user: 1, effectiveMonth: 1, revision: 1 }, { unique: true }),
  WorkSettings: new Schema(
    {
      rules: { type: [mixed], default: () => [defaultRule] },
      calendarRevision: { type: Number, default: 0 },
      counter: { type: Number, default: 0 },
      updatedByName: String,
      enabled: Boolean,
      posting: Boolean,
      cutover: Boolean,
      changedAt: Date,
    },
    options,
  ),
  WorkHoliday: new Schema(
    { date: String, name: String, active: Boolean, history: [mixed] },
    options,
  ).index({ date: 1 }, { unique: true }),
  TimesheetDay: new Schema(
    {
      ...common,
      date: Date,
      status: { type: String, enum: ['draft', 'submitted', 'returned'] },
      note: String,
      minutes: Number,
      submittedAt: Date,
      submitted: mixed,
      returned: mixed,
    },
    options,
  )
    .index({ user: 1, date: 1 }, { unique: true })
    .index({ month: 1, user: 1 }),
  WorkMonth: new Schema(
    {
      ...common,
      revision: Number,
      status: String,
      approval: mixed,
      payment: { type: id, ref: 'PayrollPayment', default: null },
      events: [mixed],
    },
    options,
  )
    .index({ user: 1, month: 1 }, { unique: true })
    .index({ month: 1, status: 1 }),
  PayrollPayment: new Schema(
    {
      ...common,
      status: { type: String, enum: ['paid', 'voided'] },
      snapshot: mixed,
      amount: Number,
      paidOn: String,
      paidBy: { user, name: String },
      requestId: String,
      fingerprint: String,
      rate: Number,
      note: String,
      financePerson: id,
      financeEntry: id,
      voidedAt: Date,
      voidedBy: mixed,
      voidReason: String,
    },
    options,
  )
    .index(
      { user: 1, month: 1 },
      { unique: true, partialFilterExpression: { status: 'paid' } },
    )
    .index({ 'paidBy.user': 1, requestId: 1 }, { unique: true })
    .index({ financeEntry: 1 }, { unique: true })
    .index({ month: 1 }),
};
export const workModels = Object.entries(workSchemas).map(([name, schema]) => ({
  name,
  schema,
}));
// A single shared write serializes configuration, identity and payroll changes.
export async function lockWork(
  db: Connection,
  session: ClientSession,
  mode: 'account' | 'work' | 'post' = 'work',
) {
  const control = await db.collection('worksettings').findOneAndUpdate(
    { _id: controlId },
    { $inc: { counter: 1 } },
    // Finance can run before work setup. Create only its lock counter,
    // leaving cutover, workspace and payroll posting disabled.
    { session, returnDocument: 'after', upsert: mode === 'account' },
  );
  if (
    mode !== 'account' &&
    (!control?.cutover ||
      !control.enabled ||
      (mode === 'post' && !control.posting))
  )
    throw new ServiceUnavailableException('Workspace writes are paused.');
}
export async function verifyWorkIndexes(db: Connection) {
  await Promise.all(
    workModels.map(async ({ name, schema }) => {
      const required = schema.indexes().filter(([, opts]) => opts.unique);
      if (!required.length) return;
      const indexes = await db.model(name).collection.listIndexes().toArray();
      for (const [key, opts] of required) {
        if (
          !indexes.some(
            (i) =>
              i.unique &&
              !i.sparse &&
              JSON.stringify(i.key) === JSON.stringify(key) &&
              JSON.stringify(i.partialFilterExpression) ===
                JSON.stringify(opts.partialFilterExpression),
          )
        )
          throw new Error('Missing unique index on ' + name);
      }
    }),
  );
}
