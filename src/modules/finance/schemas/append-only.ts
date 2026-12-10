import { Schema } from 'mongoose';

const DELETES = ['deleteOne', 'deleteMany', 'findOneAndDelete'];
const UPDATES = [
  'updateOne',
  'updateMany',
  'replaceOne',
  'findOneAndUpdate',
  'findOneAndReplace',
];

/**
 * Makes a collection refuse to lose records, whoever asks: a new endpoint, a
 * script or a one-off fix all go through the model and all get the error.
 * With `updates: true` records can't be changed either, only added.
 *
 * This guards against our own code. Someone with the database password can
 * still go around it.
 */
export function keepForever(
  schema: Schema<any>,
  what: string,
  { updates = false } = {},
) {
  const blocked = updates ? [...DELETES, ...UPDATES] : DELETES;
  const refuse = () => {
    throw new Error(
      updates
        ? `${what} can only be added, never changed or deleted.`
        : `${what} can't be deleted.`,
    );
  };

  for (const operation of blocked) {
    // Both forms: Model.deleteOne() is a query, document.deleteOne() is not.
    schema.pre(
      operation as 'deleteOne',
      { document: true, query: true },
      refuse,
    );
  }

  schema.pre('bulkWrite', function (next, operations) {
    if (operations.some((op) => blocked.some((name) => name in op))) refuse();
    next();
  });

  if (updates) {
    schema.pre('save', function () {
      if (!this.isNew) refuse();
    });
  }
}
