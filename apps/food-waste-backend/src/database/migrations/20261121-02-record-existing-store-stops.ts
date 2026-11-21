import type { OrderCancellationCode } from '@foodwaste/shared';
import type { mongo } from 'mongoose';

import {
  ADMIN_STOP_STATUSES,
  storeStopCode,
  type StoreTradingInput,
} from '../../establishments/utils/store-trading.util';

import type { Migration } from './migration';

const COLLECTION = 'establishments';
const BATCH = 500;

/**
 * Stores that stopped trading before the store-stop release have no
 * `tradingStop`, so nothing ever settles them: an old admin suspension left
 * its SOLD_OUT offers (only ACTIVE ones were withdrawn, and a cancelled
 * order's released bag reopens a SOLD_OUT offer), and an old trial or
 * subscription lapse withdrew no offer at all. This records a stop on each,
 * and the store-stop sweep then withdraws their offers.
 *
 * Which stores: an admin stop (`status` suspended, inactive or rejected,
 * `ADMIN_STOP_STATUSES`) or `subscriptionStatus: 'suspended'` (the scan),
 * with no `tradingStop`. The code is the one the trading rule gives
 * (`storeStopCode`): STORE_SUSPENDED for an admin stop, else the period that
 * ended. `at` is now; `cancelOpenOrders` is true (owner, 2026-11-21: there
 * are no real merchants or buyers yet), so the sweep also cancels their open
 * orders, refunds them and tells each customer.
 *
 * Each write is compare-and-set on `tradingStop` still absent, so a stop
 * recorded meanwhile by the running version (a new suspension, the scan) is
 * never replaced. Idempotent: a rerun finds every such store already
 * recorded and writes nothing.
 *
 * Expand/contract: the version still serving during the deploy already reads
 * `tradingStop` (it shipped with the field); an unsettled stop is what its
 * sweep settles. That version does not count INACTIVE or REJECTED as a
 * stop, so its sweep, if it runs during the deploy, drops such a store's
 * stop as one that trades again; order creation of the new version still
 * refuses the store, and the next admin status change records it again.
 */
export const recordExistingStoreStops: Migration = {
  id: '20261121-02-record-existing-store-stops',
  description:
    'Record a trading stop (open orders cancelled) on every store stopped before tradingStop existed',
  async up({ db, log }) {
    const establishments = db.collection(COLLECTION);
    const at = new Date();
    const cursor = establishments
      .find({
        $or: [{ status: { $in: [...ADMIN_STOP_STATUSES] } }, { subscriptionStatus: 'suspended' }],
        tradingStop: { $exists: false },
      })
      .project<StoreTradingInput & { _id: mongo.ObjectId }>({
        status: 1,
        subscriptionStatus: 1,
        trialEndsAt: 1,
        subscriptionExpiresAt: 1,
      });

    const recorded: Record<OrderCancellationCode, number> = {
      STORE_SUSPENDED: 0,
      TRIAL_EXPIRED: 0,
      SUBSCRIPTION_EXPIRED: 0,
    };
    // One batch per code, so each bulk write's count belongs to one code.
    const batches = new Map<OrderCancellationCode, mongo.AnyBulkWriteOperation[]>();
    const flush = async (code: OrderCancellationCode): Promise<void> => {
      const batch = batches.get(code);
      if (!batch || batch.length === 0) {
        return;
      }
      batches.set(code, []);
      const result = await establishments.bulkWrite(batch, { ordered: false });
      recorded[code] += result.modifiedCount;
    };

    for await (const doc of cursor) {
      const code = storeStopCode(doc, at);
      if (code === null) {
        // Unreachable by the filter: an admin stop, or a suspended subscription, is a stop.
        continue;
      }
      const batch = batches.get(code) ?? [];
      batch.push({
        updateOne: {
          filter: { _id: doc._id, tradingStop: { $exists: false } },
          update: { $set: { tradingStop: { code, at, cancelOpenOrders: true } } },
        },
      });
      batches.set(code, batch);
      if (batch.length >= BATCH) {
        await flush(code);
      }
    }
    for (const code of Object.keys(recorded) as OrderCancellationCode[]) {
      await flush(code);
    }
    log(
      `${COLLECTION}: stops recorded, open orders to cancel: ${recorded.STORE_SUSPENDED} STORE_SUSPENDED, ${recorded.TRIAL_EXPIRED} TRIAL_EXPIRED, ${recorded.SUBSCRIPTION_EXPIRED} SUBSCRIPTION_EXPIRED`,
    );
  },
};
