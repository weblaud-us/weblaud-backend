import { createConnection, Types } from 'mongoose';
import { FinanceAudit, FinanceAuditSchema } from './finance-audit.schema';
import { FinanceEntry, FinanceEntrySchema } from './finance-entry.schema';
import { FinancePerson, FinancePersonSchema } from './finance-person.schema';

/**
 * Never connected. The hooks refuse before anything would be sent, and an
 * operation that got past them would wait for the connection and time out.
 */
const connection = createConnection();
const audit = connection.model(FinanceAudit.name, FinanceAuditSchema);
const entries = connection.model(FinanceEntry.name, FinanceEntrySchema);
const people = connection.model(FinancePerson.name, FinancePersonSchema);

afterAll(() => connection.close());

const id = new Types.ObjectId();
const deletesOf = (model: typeof audit | typeof entries | typeof people) => {
  const any = model as typeof audit;
  return [
    ['deleteOne', () => any.deleteOne({ _id: id })],
    ['deleteMany', () => any.deleteMany({})],
    ['findByIdAndDelete', () => any.findByIdAndDelete(id)],
    ['findOneAndDelete', () => any.findOneAndDelete({})],
    ['document.deleteOne', () => any.hydrate({ _id: id }).deleteOne()],
    [
      'bulkWrite deleteOne',
      () => any.bulkWrite([{ deleteOne: { filter: { _id: id } } }]),
    ],
    [
      'bulkWrite deleteMany',
      () => any.bulkWrite([{ deleteMany: { filter: {} } }]),
    ],
  ] as Array<[string, () => Promise<unknown>]>;
};

describe('the finance history', () => {
  it.each(deletesOf(audit))('refuses %s', async (_name, run) => {
    await expect(run()).rejects.toThrow(/never changed or deleted/);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      'updateOne',
      async () => audit.updateOne({ _id: id }, { actorName: 'Someone else' }),
    ],
    ['updateMany', async () => audit.updateMany({}, { reason: 'x' })],
    ['replaceOne', async () => audit.replaceOne({ _id: id }, { label: 'x' })],
    [
      'findByIdAndUpdate',
      async () => audit.findByIdAndUpdate(id, { label: 'x' }),
    ],
    [
      'findOneAndReplace',
      async () => audit.findOneAndReplace({ _id: id }, { label: 'x' }),
    ],
    [
      'document.updateOne',
      async () => audit.hydrate({ _id: id }).updateOne({ label: 'x' }),
    ],
    [
      'save of an existing row',
      async () => {
        const row = audit.hydrate({ _id: id, label: 'before' });
        row.label = 'after';
        await row.save({ validateBeforeSave: false });
      },
    ],
    [
      'bulkWrite updateOne',
      async () =>
        audit.bulkWrite([
          { updateOne: { filter: { _id: id }, update: { label: 'x' } } },
        ]),
    ],
  ])('refuses %s', async (_name, run) => {
    await expect(run()).rejects.toThrow(/never changed or deleted/);
  });
});

describe('finance entries', () => {
  it.each(deletesOf(entries))('refuse %s', async (_name, run) => {
    await expect(run()).rejects.toThrow(/can't be deleted/);
  });
});

describe('people in Finance', () => {
  it.each(deletesOf(people))('refuse %s', async (_name, run) => {
    await expect(run()).rejects.toThrow(/can't be deleted/);
  });
});
