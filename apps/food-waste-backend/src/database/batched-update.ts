import type { mongo } from 'mongoose';

/** Documents written per batch by `updateInBatches`. */
export const MIGRATION_BATCH_SIZE = 500;

/**
 * `updateMany` over every document `filter` matches, `batchSize` at a time
 * (read the ids, write those ids, repeat), never one unbounded update. The
 * update must take a document out of `filter`, or the next read finds it
 * again: a batch that changes nothing ends the run rather than loop.
 * Returns how many documents were changed.
 */
export async function updateInBatches(
  collection: mongo.Collection,
  filter: mongo.Filter<mongo.Document>,
  update: mongo.UpdateFilter<mongo.Document>,
  batchSize = MIGRATION_BATCH_SIZE,
): Promise<number> {
  let changed = 0;
  for (;;) {
    const batch = await collection
      .find(filter, { projection: { _id: 1 } })
      .limit(batchSize)
      .toArray();
    if (batch.length === 0) {
      return changed;
    }
    const result = await collection.updateMany(
      { ...filter, _id: { $in: batch.map(document => document._id) } },
      update,
    );
    changed += result.modifiedCount;
    if (result.modifiedCount === 0) {
      return changed;
    }
  }
}
