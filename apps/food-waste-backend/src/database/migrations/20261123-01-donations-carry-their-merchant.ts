import type { mongo } from 'mongoose';

import type { Migration } from './migration';

const DONATIONS = 'userdonations';
const ORDERS = 'orders';
const BATCH = 500;

interface DonationRow {
  _id: mongo.ObjectId;
  orderId?: mongo.ObjectId | null;
  merchantId?: mongo.ObjectId | null;
  establishmentId?: mongo.ObjectId | null;
}

interface OrderRow {
  _id: mongo.ObjectId;
  merchantId?: mongo.ObjectId | null;
  establishmentId?: mongo.ObjectId | null;
}

/**
 * Every donation names the merchant and the store whose sale produced it,
 * copied from its order. The merchant fund ledger and the public store page
 * match on these, so a donation written before they existed (2026-09-05)
 * counted for nobody. The hand-run script that did this
 * (scripts/migrations/backfill-donation-merchant-attribution.ts, now removed) was never
 * proven run in production; this replaces it.
 *
 * Fills only what is missing, never overwrites: a donation keeps the merchant
 * or the store it already carries. Reversed and soft-deleted donations are
 * attributed too (they stay hidden from every read). A donation whose order is
 * gone or names no merchant is left as it is and counted. `goalCategoryAtContribution`
 * is not recoverable (the pool rotates in place) and is not touched.
 *
 * Idempotent and compare-and-set: each write matches the values read, so a
 * rerun, or a donation the live listener attributed meanwhile, writes nothing.
 * Expand/contract: the version still serving reads these fields already.
 */
export const donationsCarryTheirMerchant: Migration = {
  id: '20261123-01-donations-carry-their-merchant',
  description:
    'Copy merchantId and establishmentId from the order onto every donation missing them',
  async up({ db, log }) {
    const donations = db.collection<DonationRow>(DONATIONS);
    const orders = db.collection<OrderRow>(ORDERS);
    const cursor = donations
      .find({
        $or: [{ merchantId: null }, { establishmentId: null }],
      })
      .project<DonationRow>({ orderId: 1, merchantId: 1, establishmentId: 1 });

    let attributed = 0;
    let orphaned = 0;
    let rows: DonationRow[] = [];

    const flush = async (): Promise<void> => {
      if (rows.length === 0) {
        return;
      }
      // One $in read per batch, never one order lookup per donation.
      const orderIds = rows.flatMap(row => (row.orderId ? [row.orderId] : []));
      const byId = new Map(
        (
          await orders
            .find({ _id: { $in: orderIds } })
            .project<OrderRow>({ merchantId: 1, establishmentId: 1 })
            .toArray()
        ).map(o => [o._id.toHexString(), o]),
      );

      const ops: mongo.AnyBulkWriteOperation<DonationRow>[] = [];
      for (const row of rows) {
        const source = row.orderId ? byId.get(row.orderId.toHexString()) : undefined;
        const set: Partial<DonationRow> = {};
        if (!row.merchantId && source?.merchantId) {
          set.merchantId = source.merchantId;
        }
        if (!row.establishmentId && source?.establishmentId) {
          set.establishmentId = source.establishmentId;
        }
        if (!row.merchantId && !set.merchantId) {
          orphaned += 1;
        }
        if (Object.keys(set).length === 0) {
          continue;
        }
        ops.push({
          updateOne: {
            // `null` matches a missing field too.
            filter: {
              _id: row._id,
              merchantId: row.merchantId ?? null,
              establishmentId: row.establishmentId ?? null,
            },
            update: { $set: set },
          },
        });
      }
      rows = [];
      if (ops.length > 0) {
        const result = await donations.bulkWrite(ops, { ordered: false });
        attributed += result.modifiedCount;
      }
    };

    for await (const row of cursor) {
      rows.push(row);
      if (rows.length >= BATCH) {
        await flush();
      }
    }
    await flush();
    log(
      `${DONATIONS}: ${attributed} attributed, ${orphaned} left without an order merchant (order gone or has no merchantId)`,
    );
  },
};
