import type { PipelineStage } from 'mongoose';

// These projections return only short labels and ids. A larger first batch
// avoids a getMore round trip for tables just over MongoDB's first 101 rows.
export const ADMIN_LIST_BATCH_SIZE = 500;

// These admin tables need labels from related records. Fetching them in the
// same query avoids a second database round trip for each page load.
const references = {
  organization: { from: 'organizations', fields: { name: 1 } },
  project: { from: 'clientprojects', fields: { name: 1 } },
  projectManager: { from: 'users', fields: { firstName: 1, lastName: 1 } },
} as const;

export function listReference(field: keyof typeof references): PipelineStage[] {
  const { from, fields } = references[field];
  return [
    {
      $lookup: {
        from,
        localField: field,
        foreignField: '_id',
        pipeline: [{ $project: fields }],
        as: field,
      },
    },
    // A deleted relation or a document sent to a prospect must keep its row.
    { $set: { [field]: { $ifNull: [{ $first: '$' + field }, null] } } },
  ];
}
