import { Types, type mongo } from 'mongoose';

import {
  Establishment,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Review, type ReviewDocument } from '../../reviews/schemas/review.schema';
import { recomputeEstablishmentReviewStats } from '../../reviews/utils/establishment-review-stats';

import { oneLiveReviewPerOrder } from './20261025-02-one-live-review-per-order';
import type { Migration } from './migration';

/** Reviews read and written per round trip. */
const BATCH_SIZE = 500;

/** An order id as a string: what `new Types.ObjectId(hex)` accepts. */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** A review that names no order: no `orderId`, a null one, or one that is not an id. */
const NO_ORDER = {
  $nor: [
    { orderId: { $type: 'objectId' } },
    { orderId: { $type: 'string', $regex: OBJECT_ID_HEX } },
  ],
};

/** Every reader counts a review live unless `isDeleted` is `true`; the index needs `false`. */
const LIVE_BUT_NOT_FALSE = { isDeleted: { $nin: [true, false] } };

/**
 * Every review names the order it reviews (owner, 2026-10-26): `create`
 * refuses one without (`REVIEW_ORDER_REQUIRED`), and one stored without is
 * deleted outright, the platform not having launched. Then every live review
 * is brought inside `ONE_LIVE_REVIEW_PER_ORDER_INDEX`, whose partial filter
 * (`orderId` an ObjectId, `isDeleted: false`) missed two shapes every reader
 * still counts as a live review of an order:
 *
 * - `orderId` stored as a string (the path is not cast, backend rule 10)
 *   becomes the ObjectId it spells;
 * - `isDeleted` null, or anything but a boolean, becomes `false`
 *   (20261025-02 filled only a missing one).
 *
 * Then the duplicates this reveals are resolved by 20261025-02 itself, run
 * again: per order the first review written stays, later ones are
 * soft-deleted with a reason, and their shops are recomputed.
 *
 * A deleted review's shop is recomputed by the one definition every review
 * path uses, only when this deleted one. Idempotent: a rerun finds no review
 * without an order, no string id, no non-boolean `isDeleted` and no
 * duplicate, and writes nothing. Batched. Driver writes: timestamps are not
 * touched.
 */
export const reviewsBelongToAnOrder: Migration = {
  id: '20261026-01-reviews-belong-to-an-order',
  description:
    'Delete reviews without an order; store every orderId as an ObjectId and every live isDeleted as false; remove the duplicates this reveals',
  async up(context) {
    const { db, connection, log } = context;
    const reviews = db.collection('reviews');

    // 1. Reviews without an order: deleted, their shops recomputed after.
    let deleted = 0;
    const shops = new Set<string>();
    for (;;) {
      const batch = await reviews
        .find(NO_ORDER, { projection: { _id: 1, establishmentId: 1 } })
        .limit(BATCH_SIZE)
        .toArray();
      if (batch.length === 0) {
        break;
      }
      for (const doc of batch) {
        const shop: unknown = doc['establishmentId'];
        if (
          shop instanceof Types.ObjectId ||
          (typeof shop === 'string' && OBJECT_ID_HEX.test(shop))
        ) {
          shops.add(String(shop));
        }
      }
      const result = await reviews.deleteMany({ _id: { $in: batch.map(doc => doc._id) } });
      deleted += result.deletedCount;
    }

    // 2. A string orderId: what is left after step 1 spells an ObjectId.
    const asObjectId = await updateInBatches(reviews, { orderId: { $type: 'string' } }, [
      { $set: { orderId: { $toObjectId: '$orderId' } } },
    ]);

    // 3. A live isDeleted that is not `false`.
    const asLive = await updateInBatches(reviews, LIVE_BUT_NOT_FALSE, [
      { $set: { isDeleted: false } },
    ]);

    if (shops.size > 0) {
      // Models as the release step registers them (database/migrate.ts).
      const reviewModel = connection.model<ReviewDocument>(Review.name);
      const establishmentModel = connection.model<EstablishmentDocument>(Establishment.name);
      for (const shop of shops) {
        await recomputeEstablishmentReviewStats(reviewModel, establishmentModel, shop);
      }
    }

    log(
      `reviews belong to an order: ${deleted} review(s) without an order deleted, ` +
        `${shops.size} shop(s) recomputed; ${asObjectId} orderId(s) stored as an ObjectId; ` +
        `${asLive} isDeleted written as false`,
    );

    // 4. The duplicates steps 2 and 3 revealed, resolved as 20261025-02 does.
    await oneLiveReviewPerOrder.up(context);
  },
};

/**
 * Applies `update` to every review matching `filter`, a batch of ids at a
 * time. The filter is repeated on the write, so a review that no longer
 * matches is not rewritten, and the update must make a review stop matching
 * (or the loop would not end). Returns how many it changed.
 */
async function updateInBatches(
  reviews: mongo.Collection,
  filter: mongo.Filter<mongo.Document>,
  update: mongo.Document[],
): Promise<number> {
  let changed = 0;
  for (;;) {
    const batch = await reviews
      .find(filter, { projection: { _id: 1 } })
      .limit(BATCH_SIZE)
      .toArray();
    if (batch.length === 0) {
      return changed;
    }
    const result = await reviews.updateMany(
      { ...filter, _id: { $in: batch.map(doc => doc._id) } },
      update,
    );
    changed += result.modifiedCount;
  }
}
