import type { mongo } from 'mongoose';

import { footprintOf } from '../../analytics/utils/item-impact.util';

import type { ReleaseStep } from './release-step';

const COLLECTION = 'orders';

/** Orders read per round trip. */
const BATCH_SIZE = 500;

/** The method being restated, and the one it becomes. */
const FROM_VERSION = 1;
const TO_VERSION = 2;

const HAS_V1_LINE = { 'items.impact.methodVersion': FROM_VERSION };

interface StoredLine {
  impact?: { methodVersion?: unknown; category?: unknown } | null;
}

/**
 * Restates order lines stored under impact method 1 (the unsourced "ADEME"
 * factors) to method 2 (`IMPACT_METHODOLOGY`, owner 2026-11-23). Method 2
 * changed only factors, not weights, so each line is restated from what it
 * stores: its category's carbon factor (`footprintOf`), the one water factor.
 * Weight, source and multiplier stay.
 *
 * A step, not a migration: the version serving during a deploy still writes
 * method 1 lines, and the next deploy restates them. Batched by `_id`; each
 * line is written only while it is still method 1 (compare-and-set on its
 * index), so a rerun changes nothing. Driver writes: `updatedAt` stays.
 * Remove it once no version that writes method 1 can serve.
 */
export const orderLineImpactV2: ReleaseStep = {
  name: 'order-line-impact-v2',
  description: 'Restate order lines stored under impact method 1 to the sourced factors',
  async run({ db, log, dryRun }) {
    const orders = db.collection(COLLECTION);
    if (dryRun) {
      const count = await orders.countDocuments(HAS_V1_LINE);
      log(`${COLLECTION}: ${count} order(s) with impact method 1 lines would be restated`);
      return;
    }

    let lastId: mongo.ObjectId | undefined;
    let restated = 0;
    for (;;) {
      const batch = await orders
        .find(lastId === undefined ? HAS_V1_LINE : { ...HAS_V1_LINE, _id: { $gt: lastId } }, {
          projection: { 'items.impact.methodVersion': 1, 'items.impact.category': 1 },
        })
        .sort({ _id: 1 })
        .limit(BATCH_SIZE)
        .toArray();
      const last = batch.at(-1);
      if (last === undefined) {
        break;
      }
      lastId = last._id;

      const writes: mongo.AnyBulkWriteOperation[] = [];
      for (const order of batch) {
        ((order['items'] ?? []) as StoredLine[]).forEach((line, index) => {
          if (line.impact?.methodVersion !== FROM_VERSION) {
            return;
          }
          const category = typeof line.impact.category === 'string' ? line.impact.category : '';
          const { carbonPerKg, waterPerKg } = footprintOf(category);
          writes.push({
            updateOne: {
              filter: { _id: order._id, [`items.${index}.impact.methodVersion`]: FROM_VERSION },
              update: {
                $set: {
                  [`items.${index}.impact.methodVersion`]: TO_VERSION,
                  [`items.${index}.impact.carbonPerKg`]: carbonPerKg,
                  [`items.${index}.impact.waterPerKg`]: waterPerKg,
                },
              },
            },
          });
        });
      }
      if (writes.length > 0) {
        const result = await orders.bulkWrite(writes, { ordered: false });
        restated += result.modifiedCount;
      }
    }
    log(`${COLLECTION}: ${restated} order line(s) restated to impact method ${TO_VERSION}`);
  },
};
