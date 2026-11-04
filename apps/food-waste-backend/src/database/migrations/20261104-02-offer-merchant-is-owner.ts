import type { AnyBulkWriteOperation, Collection, Document, ObjectId } from 'mongodb';

import type { Migration } from './migration';

/** Managers, offers and points read per round trip. */
const BATCH_SIZE = 500;

/**
 * An offer belongs to the company that owns its point: `merchantId` is the
 * establishment's `ownerId`, which is what `OffersService.create` writes for a
 * location manager since the 2026-11 fix. Before it, a manager's offer was
 * stored with the manager's own id, so the owner's dashboard, the pricing
 * history and every `merchantId` reader missed it. This moves those offers to
 * the owner of the point they were posted at (closed points included: the
 * owner still owns them), never to the manager's current assignment.
 *
 * Only offers: an order takes `establishment.ownerId` and a payment or a
 * commission the order's merchant, so none of them ever stored a manager's id.
 *
 * Left alone, and counted in the log: an offer whose point is gone or has no
 * owner on record (nothing says who owns it). Offers of a user who is not a
 * location manager are not read at all.
 *
 * Idempotent: a moved offer no longer carries a manager's id, and each write
 * repeats `merchantId: <manager>` in its filter. Batched over managers (by
 * `_id`) and over each batch's offers (by `_id`). Driver writes, so
 * `updatedAt` is not touched. Expand/contract: the version still serving
 * already scopes a manager by the point and writes the owner on create, so it
 * reads a moved offer as its own.
 */
export const offerMerchantIsOwner: Migration = {
  id: '20261104-02-offer-merchant-is-owner',
  description: "Set merchantId to the point's owner on offers stored under a location manager",
  async up({ db, log }) {
    const users = db.collection('users');
    const offers = db.collection('offers');
    const establishments = db.collection('establishments');
    let moved = 0;
    let ownerless = 0;
    let lastManager: ObjectId | null = null;

    for (;;) {
      const managers = await users
        .find(
          { role: 'location_manager', ...(lastManager ? { _id: { $gt: lastManager } } : {}) },
          { projection: { _id: 1 } },
        )
        .sort({ _id: 1 })
        .limit(BATCH_SIZE)
        .toArray();
      const last = managers.at(-1);
      if (!last) {
        break;
      }
      lastManager = last._id;
      const managerIds = managers.map(manager => manager._id);

      let lastOffer: ObjectId | null = null;
      for (;;) {
        const batch = await offers
          .find(
            { merchantId: { $in: managerIds }, ...(lastOffer ? { _id: { $gt: lastOffer } } : {}) },
            { projection: { _id: 1, merchantId: 1, establishmentId: 1 } },
          )
          .sort({ _id: 1 })
          .limit(BATCH_SIZE)
          .toArray();
        const lastInBatch = batch.at(-1);
        if (!lastInBatch) {
          break;
        }
        lastOffer = lastInBatch._id;

        const ownerOf = await ownersOfPoints(establishments, batch);
        const writes: AnyBulkWriteOperation[] = [];
        for (const offer of batch) {
          const ownerId = ownerOf.get(String(offer['establishmentId']));
          if (!ownerId) {
            ownerless += 1;
            continue;
          }
          writes.push({
            updateOne: {
              filter: { _id: offer._id, merchantId: offer['merchantId'] },
              update: { $set: { merchantId: ownerId } },
            },
          });
        }
        if (writes.length > 0) {
          const result = await offers.bulkWrite(writes, { ordered: false });
          moved += result.modifiedCount;
        }
      }
    }
    log(`offer merchant is owner: ${moved} offer(s) moved to their owner`);
    if (ownerless > 0) {
      log(`offer merchant is owner: ${ownerless} offer(s) left: their point has no owner`);
    }
  },
};

/** The owner of each point the offers name, deleted points included, by point id. */
async function ownersOfPoints(
  establishments: Collection,
  batch: Document[],
): Promise<Map<string, unknown>> {
  // Offers store the point as an ObjectId (offer.schema.ts); a missing one is skipped.
  const pointIds = batch
    .map(offer => offer['establishmentId'] as ObjectId | null | undefined)
    .filter((id): id is ObjectId => id !== undefined && id !== null);
  const points = await establishments
    .find({ _id: { $in: pointIds } }, { projection: { _id: 1, ownerId: 1 } })
    .toArray();
  return new Map(
    points
      .filter(point => point['ownerId'] !== undefined && point['ownerId'] !== null)
      .map(point => [String(point._id), point['ownerId'] as unknown]),
  );
}
