import type { mongo } from 'mongoose';

import { IMPACT_METHOD_VERSION } from '../../analytics/constants/sustainability.constants';
import { FOOD_FOOTPRINT_PER_KG } from '../../analytics/utils/item-impact.util';

import type { ReleaseStep } from './release-step';

const COLLECTION = 'orders';

/** Orders read per round trip. */
const BATCH_SIZE = 500;

/** A numeric `methodVersion` below the current one (a string or null never matches). */
const HAS_OLDER_LINE = { 'items.impact.methodVersion': { $lt: IMPACT_METHOD_VERSION } };

/**
 * An order with a line whose impact names no method: an `impact` that is
 * there (not missing, not null) and is an array, not an object at all (text,
 * a number), or an object whose `methodVersion` is missing, null or not a
 * number (`$not: { $type }` also matches the missing field). An array gets its
 * own branch: `$type: 'object'` matches an array through its elements. A
 * superset of `isUnplaceable`, which counts; the two agree line by line.
 */
const HAS_UNPLACEABLE_LINE = {
  items: {
    $elemMatch: {
      $or: [
        { impact: { $type: 'array' } },
        { impact: { $exists: true, $not: { $type: ['object', 'null'] } } },
        { impact: { $type: 'object' }, 'impact.methodVersion': { $not: { $type: 'number' } } },
      ],
    },
  },
};

interface StoredLine {
  impact?: unknown;
}

/** An impact this step cannot place below or above the current method. */
const isUnplaceable = ({ impact }: StoredLine): boolean =>
  impact !== undefined &&
  impact !== null &&
  (typeof impact !== 'object' ||
    Array.isArray(impact) ||
    typeof (impact as { methodVersion?: unknown }).methodVersion !== 'number');

/**
 * Restates every order line stored under an impact method older than the
 * current one (`IMPACT_METHOD_VERSION`) to the current factors. Methods 1 to
 * 3 changed only factors, never weights, so a line is restated from what it
 * stores: the one CO2 and the one water factor for every food
 * (`FOOD_FOOTPRINT_PER_KG`, method 3, owner 2026-11-24). Weight, source,
 * category and multiplier stay. A line of a newer method (a rolled-back
 * deploy) is not this code's to restate and is left alone.
 *
 * A step, not a migration: the version serving during a deploy still writes
 * lines of its own method, and the next deploy restates them. Batched by
 * `_id`; each line is written only while it still holds the version read
 * (compare-and-set on its index), so a rerun changes nothing. Driver writes:
 * `updatedAt` stays. The next methodology change that alters weights needs a
 * restatement of its own, not this one.
 *
 * A line whose impact names no method (an array, not an object, or an object
 * whose version is missing, null or not a number) cannot be placed against the current one: it is counted and logged on every run,
 * dry or not, and left as stored for someone to look at.
 */
export const orderLineImpact: ReleaseStep = {
  name: 'order-line-impact',
  description: 'Restate order lines stored under an older impact method to the current factors',
  async run({ db, log, dryRun }) {
    const orders = db.collection(COLLECTION);
    if (dryRun) {
      const count = await orders.countDocuments(HAS_OLDER_LINE);
      log(
        `${COLLECTION}: ${count} order(s) with lines below impact method ${IMPACT_METHOD_VERSION} would be restated`,
      );
      await logUnplaceableLines(orders, log);
      return;
    }

    let lastId: mongo.ObjectId | undefined;
    let restated = 0;
    for (;;) {
      const batch = await orders
        .find(lastId === undefined ? HAS_OLDER_LINE : { ...HAS_OLDER_LINE, _id: { $gt: lastId } }, {
          projection: { 'items.impact.methodVersion': 1 },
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
          const version = isUnplaceable(line)
            ? undefined
            : (line.impact as { methodVersion?: unknown } | null | undefined)?.methodVersion;
          if (typeof version !== 'number' || version >= IMPACT_METHOD_VERSION) {
            return;
          }
          writes.push({
            updateOne: {
              filter: { _id: order._id, [`items.${index}.impact.methodVersion`]: version },
              update: {
                $set: {
                  [`items.${index}.impact.methodVersion`]: IMPACT_METHOD_VERSION,
                  [`items.${index}.impact.carbonPerKg`]: FOOD_FOOTPRINT_PER_KG.carbonPerKg,
                  [`items.${index}.impact.waterPerKg`]: FOOD_FOOTPRINT_PER_KG.waterPerKg,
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
    log(
      `${COLLECTION}: ${restated} order line(s) restated to impact method ${IMPACT_METHOD_VERSION}`,
    );
    await logUnplaceableLines(orders, log);
  },
};

/** Counts the lines whose impact names no method, read only, and logs the count. */
async function logUnplaceableLines(
  orders: mongo.Collection,
  log: (message: string) => void,
): Promise<void> {
  let lines = 0;
  const cursor = orders
    // The whole impact: projecting `items.impact.methodVersion` drops an impact
    // stored as text or a number, which must be counted.
    .find(HAS_UNPLACEABLE_LINE, { projection: { 'items.impact': 1 } })
    .batchSize(BATCH_SIZE);
  for await (const order of cursor) {
    lines += ((order['items'] ?? []) as StoredLine[]).filter(isUnplaceable).length;
  }
  log(
    `${COLLECTION}: ${lines} order line(s) with an impact but no numeric method version, left as they are`,
  );
}
