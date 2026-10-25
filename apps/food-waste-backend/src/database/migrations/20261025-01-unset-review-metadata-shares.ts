import type { mongo } from 'mongoose';

import type { Migration } from './migration';

/** Reviews written per batch. */
const REVIEW_SHARES_BATCH_SIZE = 500;

/**
 * `POST /reviews/:id/share` appended every share to the review's
 * `metadata.shares` (`{ platform, sharedAt }`), with a platform string taken
 * from the request body unchecked and no cap. Nothing ever read the list:
 * only the count (`metrics.shareCount`) is read. Review reads return
 * `metadata`, so each list went to every client, and one caller sharing in a
 * loop could push a review toward the 16 MB document limit. The route now
 * only counts; this removes the stored lists.
 *
 * The count is kept: `metrics.shareCount` already holds every share. A
 * `metadata` the list was the only field of is removed, rather than left as
 * an empty object.
 *
 * Idempotent: it matches only reviews that still hold a list, so a rerun, or
 * one after a failure part way, writes nothing already done. Batched: ids are
 * read in `_id` order and written `REVIEW_SHARES_BATCH_SIZE` at a time, never
 * one unbounded update. Expand/contract: the version still serving during
 * the deploy may append a share or two after this runs; those stay, unread,
 * bounded by the minutes of the deploy, and nothing appends once the new
 * version serves. Timestamps are not touched (driver writes): removing an
 * unread field is not an edit of the review.
 */
export const unsetReviewMetadataShares: Migration = {
  id: '20261025-01-unset-review-metadata-shares',
  description:
    'Remove the unread, uncapped per-share list (metadata.shares) from reviews; the share count stays in metrics.shareCount',
  async up({ db, log }) {
    const reviews = db.collection<{ _id: mongo.ObjectId }>('reviews');
    const holdsList = { 'metadata.shares': { $exists: true } };
    let updated = 0;

    const writeBatch = async (ids: mongo.ObjectId[]): Promise<void> => {
      const result = await reviews.updateMany(
        { _id: { $in: ids }, ...holdsList },
        { $unset: { 'metadata.shares': '' } },
      );
      updated += result.modifiedCount;
      // A metadata the list was the only field of is now `{}`.
      await reviews.updateMany({ _id: { $in: ids }, metadata: {} }, { $unset: { metadata: '' } });
    };

    const cursor = reviews
      .find(holdsList, { projection: { _id: 1 } })
      .sort({ _id: 1 })
      .batchSize(REVIEW_SHARES_BATCH_SIZE);

    let batch: mongo.ObjectId[] = [];
    for await (const review of cursor) {
      batch.push(review._id);
      if (batch.length === REVIEW_SHARES_BATCH_SIZE) {
        await writeBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) {
      await writeBatch(batch);
    }

    log(`review metadata.shares: removed from ${updated} review(s)`);
  },
};
