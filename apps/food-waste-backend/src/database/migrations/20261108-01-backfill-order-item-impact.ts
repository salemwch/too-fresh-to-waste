import { mongo } from 'mongoose';

import { itemImpactOf, type ItemImpact } from '../../analytics/utils/item-impact.util';

import type { Migration } from './migration';

/** Orders read per round trip. */
const BATCH_SIZE = 500;

/** An order with at least one line that has no captured impact. */
// `impact: null` matches a missing field and a stored null alike.
const HAS_LINE_WITHOUT_IMPACT = { items: { $elemMatch: { impact: null } } };

const hasNoImpact = (line: StoredLine): boolean =>
  line.impact === undefined || line.impact === null;

/** The line's offer id when it is one; anything else is read as "offer gone". */
const offerIdOf = (line: StoredLine): mongo.ObjectId | undefined =>
  line.offerId instanceof mongo.ObjectId ? line.offerId : undefined;

interface StoredLine {
  /** An ObjectId in every line the app wrote; read defensively, never assumed. */
  offerId?: unknown;
  offerTitle?: unknown;
  estimatedWeight?: unknown;
  impact?: unknown;
}

interface StoredOffer {
  _id: mongo.ObjectId;
  type?: unknown;
  title?: unknown;
  description?: unknown;
  estimatedWeight?: unknown;
  categories?: unknown;
}

/**
 * The impact of a line placed before the capture. What the order kept from
 * order time wins (its title; the weight copy, '' included, for lines placed
 * after PR B); the rest is the offer as it is now, or nothing when the offer is
 * gone. Marked `legacy_estimate` / `current_offer`: no line claims to be the
 * exact historical offer.
 */
function backfilledImpactOf(line: StoredLine, offer: StoredOffer | undefined): ItemImpact {
  const impact = itemImpactOf(
    {
      type: offer?.type,
      title: typeof line.offerTitle === 'string' ? line.offerTitle : offer?.title,
      description: offer?.description,
      estimatedWeight:
        typeof line.estimatedWeight === 'string' ? line.estimatedWeight : offer?.estimatedWeight,
      categories: offer?.categories,
    },
    'current_offer',
  );
  return { ...impact, weightSource: 'legacy_estimate' };
}

/**
 * Captures `items.impact` on every order line written before the sustainability
 * figures stopped reading the live offer
 * (`.claude/work/historical-sustainability-integrity.md`).
 *
 * Batched by `_id`, offers read once per batch (no lookup per line). Each line
 * is written only while it still has no impact, matched by its index and
 * offer id, so a rerun, or one after an interruption, writes nothing twice and
 * never replaces an order-time impact. Driver writes: `updatedAt` stays. The
 * version still serving never reads `items.impact`.
 *
 * Lines written by that version during the deploy come after this run; a
 * rerun of the same step under a new id in a later release fills them.
 */
export const backfillOrderItemImpact: Migration = {
  id: '20261108-01-backfill-order-item-impact',
  description: 'Capture items.impact on order lines placed before it was stored (legacy_estimate)',
  async up({ db, log }) {
    const orders = db.collection('orders');
    const offers = db.collection<StoredOffer>('offers');
    let lastId: mongo.ObjectId | undefined;
    let lines = 0;
    let missingOffers = 0;
    for (;;) {
      const batch = await orders
        .find(
          lastId === undefined
            ? HAS_LINE_WITHOUT_IMPACT
            : { ...HAS_LINE_WITHOUT_IMPACT, _id: { $gt: lastId } },
          {
            projection: {
              'items.offerId': 1,
              'items.offerTitle': 1,
              'items.estimatedWeight': 1,
              'items.impact': 1,
            },
          },
        )
        .sort({ _id: 1 })
        .limit(BATCH_SIZE)
        .toArray();
      const last = batch.at(-1);
      if (last === undefined) {
        break;
      }
      lastId = last._id as mongo.ObjectId;

      const offerIds = batch.flatMap(order =>
        ((order['items'] ?? []) as StoredLine[]).flatMap(line => {
          const offerId = offerIdOf(line);
          return hasNoImpact(line) && offerId ? [offerId] : [];
        }),
      );
      const found = await offers
        .find(
          { _id: { $in: offerIds } },
          { projection: { type: 1, title: 1, description: 1, estimatedWeight: 1, categories: 1 } },
        )
        .toArray();
      const offerById = new Map(found.map(offer => [offer._id.toHexString(), offer]));

      const writes: mongo.AnyBulkWriteOperation[] = [];
      for (const order of batch) {
        ((order['items'] ?? []) as StoredLine[]).forEach((line, index) => {
          if (!hasNoImpact(line)) {
            return;
          }
          const offerId = offerIdOf(line);
          const offer = offerId ? offerById.get(offerId.toHexString()) : undefined;
          if (offer === undefined) {
            missingOffers += 1;
          }
          writes.push({
            updateOne: {
              filter: {
                _id: order._id,
                [`items.${index}.offerId`]: line.offerId,
                // Not `null`: on a positional path that also matches through
                // the array (`items[k]['0'].impact` is missing), so an impact
                // written meanwhile would be replaced.
                [`items.${index}.impact`]: { $not: { $type: 'object' } },
              },
              update: { $set: { [`items.${index}.impact`]: backfilledImpactOf(line, offer) } },
            },
          });
        });
      }
      if (writes.length > 0) {
        const result = await orders.bulkWrite(writes, { ordered: false });
        lines += result.modifiedCount;
      }
    }
    log(
      `order item impact: ${lines} line(s) backfilled, ${missingOffers} from the order alone (offer gone)`,
    );
  },
};
