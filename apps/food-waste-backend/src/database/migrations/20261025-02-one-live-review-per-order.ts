import type { mongo } from 'mongoose';

import {
  Establishment,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Review, type ReviewDocument } from '../../reviews/schemas/review.schema';
import { recomputeEstablishmentReviewStats } from '../../reviews/utils/establishment-review-stats';

import type { Migration } from './migration';

/** Orders whose duplicates are removed per batch. */
const DUPLICATE_ORDERS_BATCH_SIZE = 500;

/** Recorded on each review this removes, as a user or moderator deletion records its own. */
const DUPLICATE_DELETION_REASON = 'Duplicate review of the same order';

interface DuplicateGroup {
  _id: mongo.ObjectId;
  /** The order's live reviews, first written first. */
  reviews: { _id: mongo.ObjectId; establishmentId: mongo.ObjectId }[];
}

/**
 * One live review per order was a rule of the code only (the create
 * transaction's read, which looked only at the reviewer's own reviews), so
 * an order may hold more than one. The schema now declares
 * `ONE_LIVE_REVIEW_PER_ORDER_INDEX`, which the release step builds right
 * after the data migrations; it would refuse to build over a duplicate. This
 * removes them first.
 *
 * - A review with no `isDeleted` is live (every reader filters `$ne: true`)
 *   but outside the partial index (`isDeleted: false`); it gets the field.
 * - Per order, the first review written stays (`createdAt`, then `_id`): it
 *   is the one the order's points were paid for. The later ones are
 *   soft-deleted with a reason, as a deletion by their author would be, and
 *   are no longer owed their owner email. Their points stay paid (owner,
 *   2026-10-25: a review's points are never clawed back).
 * - Each shop that lost one has its figures recomputed by the one definition
 *   every review path uses.
 *
 * Idempotent: a rerun finds no order with two live reviews and writes
 * nothing. Batched by order. Timestamps are not touched (driver writes): this
 * is not an edit of the review. Expand/contract: the version still serving
 * during the deploy runs the old read, so a duplicate written in that window
 * makes the index build, and the deploy, fail; the old version keeps serving.
 * Recover by removing that duplicate with a new migration.
 */
export const oneLiveReviewPerOrder: Migration = {
  id: '20261025-02-one-live-review-per-order',
  description:
    'Remove later duplicate live reviews of an order (the first stays) so the one-live-review-per-order unique index can build',
  async up({ db, connection, log }) {
    const reviews = db.collection('reviews');

    const filled = await reviews.updateMany(
      { isDeleted: { $exists: false } },
      { $set: { isDeleted: false } },
    );

    const groups = reviews.aggregate<DuplicateGroup>(
      [
        { $match: { orderId: { $type: 'objectId' }, isDeleted: false } },
        { $sort: { orderId: 1, createdAt: 1, _id: 1 } },
        {
          $group: {
            _id: '$orderId',
            reviews: { $push: { _id: '$_id', establishmentId: '$establishmentId' } },
          },
        },
        { $match: { 'reviews.1': { $exists: true } } },
        { $sort: { _id: 1 } },
      ],
      { allowDiskUse: true },
    );

    let removed = 0;
    let orders = 0;
    const shops = new Set<string>();
    let batch: mongo.ObjectId[] = [];

    const removeBatch = async (ids: mongo.ObjectId[]): Promise<void> => {
      const result = await reviews.updateMany(
        { _id: { $in: ids }, isDeleted: false },
        {
          $set: {
            isDeleted: true,
            deletedAt: new Date(),
            deletionReason: DUPLICATE_DELETION_REASON,
          },
          $unset: { ownerNoticePending: '' },
        },
      );
      removed += result.modifiedCount;
    };

    for await (const group of groups) {
      orders += 1;
      for (const later of group.reviews.slice(1)) {
        batch.push(later._id);
        shops.add(String(later.establishmentId));
      }
      if (orders % DUPLICATE_ORDERS_BATCH_SIZE === 0) {
        await removeBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) {
      await removeBatch(batch);
    }

    // Models as the release step registers them (database/migrate.ts).
    const reviewModel = connection.model<ReviewDocument>(Review.name);
    const establishmentModel = connection.model<EstablishmentDocument>(Establishment.name);
    for (const shop of shops) {
      await recomputeEstablishmentReviewStats(reviewModel, establishmentModel, shop);
    }

    log(
      `one live review per order: isDeleted written on ${filled.modifiedCount} review(s); ` +
        `${removed} duplicate review(s) removed from ${orders} order(s); ` +
        `${shops.size} shop(s) recomputed`,
    );
  },
};
