import type { Migration } from './migration';

/** Orders read and written per round trip. */
const BATCH_SIZE = 500;

/**
 * A delivered order that was not paid online and still says it has not been
 * paid. `onDelivered` never set `paymentStatus` until the handover code, so a
 * cash delivery stayed `pending` for good and every `paymentStatus: PAID`
 * reader skipped it. The two negatives mirror `isOnlinePaymentOrder`
 * (orders/utils/completed-and-paid.util.ts): an online order is PAID only by its
 * verified confirmation, never here. Any other payment state (refunded, refund
 * pending, failed) is a decision someone made, and stays.
 */
const DELIVERED_CASH_STILL_PENDING = {
  status: 'delivered',
  paymentStatus: 'pending',
  paymentProvider: { $ne: 'konnect' },
  'paymentDetails.method': { $ne: 'online' },
};

/**
 * Owner rule (2026-11-04): a driver always collects the full amount, and
 * delivered = paid. New deliveries are written PAID in the DELIVERED
 * transaction; this brings the old ones into line, whatever their door record
 * says, so the paid reports count them.
 *
 * Idempotent: a rerun finds no order still pending. Batched, the filter repeated
 * on the write. Driver writes, so `updatedAt` is not touched (the equivalent of
 * `{ timestamps: false }` on a model), and the version still serving reads
 * `paymentStatus` as it always did.
 */
export const deliveredCashOrdersPaid: Migration = {
  id: '20261104-01-delivered-cash-orders-paid',
  description: 'Set paymentStatus paid on delivered orders not paid online and still pending',
  async up({ db, log }) {
    const orders = db.collection('orders');
    let paid = 0;
    for (;;) {
      const batch = await orders
        .find(DELIVERED_CASH_STILL_PENDING, { projection: { _id: 1 } })
        .limit(BATCH_SIZE)
        .toArray();
      if (batch.length === 0) {
        break;
      }
      const result = await orders.updateMany(
        { ...DELIVERED_CASH_STILL_PENDING, _id: { $in: batch.map(doc => doc._id) } },
        { $set: { paymentStatus: 'paid' } },
      );
      paid += result.modifiedCount;
    }
    log(`delivered cash orders paid: ${paid} order(s) set to paid`);
  },
};
