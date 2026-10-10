/**
 * =========================================
 * RESTORE PICKUPS OVERWRITTEN TO EXPIRED
 * =========================================
 *
 * Before 8e0f2df5 (2026-05-04) the expiry cron did not exclude terminal
 * statuses, so an order whose pickup had already been confirmed could later be
 * overwritten to EXPIRED. The cron also released the reservation a second time,
 * so `offers.reservedQuantity` was decremented twice for those items.
 *
 * This restores `status: 'picked_up'`, drops the false `cancellationReason`, and
 * adds each item's quantity back to `reservedQuantity`.
 *
 * Selection. Only orders with proof of a pickup are touched:
 * `pickupDetails.actualPickupTime`, which `confirmPickup` has always written.
 * `paymentStatus: 'paid'` alone is NOT proof - Konnect orders are paid at
 * checkout, so a paid order that genuinely expired unclaimed would otherwise be
 * flipped to picked_up. Delivery orders are excluded: PICKED_UP never occurs in
 * delivery mode.
 *
 * Safety.
 * - Every value read back from the database is validated before it reaches a
 *   filter or an `$inc` (ObjectId, positive integer); an order with any
 *   malformed item is skipped and reported, never half-applied.
 * - Each order is repaired in one transaction, and the order update is
 *   conditional on it still being EXPIRED, so a crash mid-order rolls back and
 *   a concurrent or repeated run cannot add the quantity back twice.
 *
 * Usage:
 *   pnpm migration:fix-wrongly-expired-orders            # Dry run (preview)
 *   pnpm migration:fix-wrongly-expired-orders:execute    # Execute
 */

import * as path from 'path';

import * as dotenv from 'dotenv';
import { MongoClient, ObjectId } from 'mongodb';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

export const AFFECTED_ORDERS_FILTER = {
  status: { $eq: 'expired' },
  paymentStatus: { $eq: 'paid' },
  deliveryMode: { $ne: 'delivery' },
  'pickupDetails.actualPickupTime': { $type: 'date' },
} as const;

export interface InventoryCorrection {
  offerId: ObjectId;
  quantity: number;
}

export type RepairPlan =
  | { ok: true; orderId: ObjectId; corrections: InventoryCorrection[] }
  | { ok: false; reason: string };

/** A driver ObjectId, or a 24-hex string from a legacy write; anything else is rejected. */
export function toObjectId(value: unknown): ObjectId | null {
  if (value instanceof ObjectId) {
    return value;
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return new ObjectId(value);
  }
  return null;
}

/** Mirrors the schema's `quantity: { type: Number, min: 1 }`. */
export function toPositiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Validates a whole order before any write, so a bad item cannot leave a partial repair. */
export function planOrderRepair(order: { _id?: unknown; items?: unknown }): RepairPlan {
  const orderId = toObjectId(order._id);
  if (!orderId) {
    return { ok: false, reason: 'order _id is not an ObjectId' };
  }

  const items = order.items ?? [];
  if (!Array.isArray(items)) {
    return { ok: false, reason: 'items is not an array' };
  }

  const corrections: InventoryCorrection[] = [];
  for (const [index, item] of items.entries()) {
    const record = (typeof item === 'object' && item !== null ? item : {}) as Record<
      string,
      unknown
    >;
    const offerId = toObjectId(record['offerId']);
    const quantity = toPositiveInt(record['quantity']);
    if (!offerId || quantity === null) {
      return { ok: false, reason: `items[${index}] has an invalid offerId or quantity` };
    }
    corrections.push({ offerId, quantity });
  }

  return { ok: true, orderId, corrections };
}

class SkipOrder extends Error {}

export interface RepairSummary {
  found: number;
  fixed: number;
  inventoryFixed: number;
  errors: string[];
}

export async function repairWronglyExpiredOrders(
  client: MongoClient,
  execute: boolean,
  options: { dbName?: string; log?: (line: string) => void } = {},
): Promise<RepairSummary> {
  const log = options.log ?? console.log;
  const db = client.db(options.dbName);
  const orders = db.collection('orders');
  const offers = db.collection('offers');

  const affected = await orders
    .find(AFFECTED_ORDERS_FILTER, { projection: { _id: 1, orderNumber: 1, items: 1 } })
    .toArray();

  const summary: RepairSummary = {
    found: affected.length,
    fixed: 0,
    inventoryFixed: 0,
    errors: [],
  };

  for (const order of affected) {
    const label = `${String(order['orderNumber'] ?? '?')} (${String(order._id)})`;
    const plan = planOrderRepair(order);
    if (!plan.ok) {
      summary.errors.push(`Skipped ${label}: ${plan.reason}`);
      continue;
    }

    if (!execute) {
      log(`  - would restore ${label}, ${plan.corrections.length} inventory entr(ies)`);
      continue;
    }

    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        const restored = await orders.updateOne(
          { _id: { $eq: plan.orderId }, ...AFFECTED_ORDERS_FILTER },
          { $set: { status: 'picked_up' }, $unset: { cancellationReason: '' } },
          { session },
        );
        if (restored.modifiedCount !== 1) {
          throw new SkipOrder('no longer expired (already repaired?)');
        }

        for (const { offerId, quantity } of plan.corrections) {
          const offer = await offers.updateOne(
            { _id: { $eq: offerId } },
            { $inc: { reservedQuantity: quantity } },
            { session },
          );
          if (offer.matchedCount !== 1) {
            throw new SkipOrder(`offer ${offerId.toHexString()} not found`);
          }
        }
      });
      summary.fixed++;
      summary.inventoryFixed += plan.corrections.length;
      log(`  ✓ Restored ${label}`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      summary.errors.push(`Rolled back ${label}: ${reason}`);
    } finally {
      await session.endSession();
    }
  }

  return summary;
}

async function run(): Promise<void> {
  const uri = process.env['DATABASE_URL'];
  if (!uri) {
    throw new Error('DATABASE_URL is not set. Refusing to guess a connection string.');
  }
  const execute = process.argv.includes('--execute');

  const client = new MongoClient(uri);
  try {
    await client.connect();
    console.log(execute ? 'EXECUTE' : 'DRY RUN');
    const { found, fixed, inventoryFixed, errors } = await repairWronglyExpiredOrders(
      client,
      execute,
    );

    console.log(
      `\nDone - ${fixed}/${found} orders restored, ` +
        `${inventoryFixed} offer inventory entries corrected, ${errors.length} error(s).`,
    );
    if (errors.length > 0) {
      console.error(`\nErrors:\n${errors.map(e => `  ✗ ${e}`).join('\n')}`);
      process.exitCode = 1;
    }
    if (!execute) {
      console.log('\nNo changes written. Re-run with --execute to apply.');
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  run().catch((err: unknown) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
