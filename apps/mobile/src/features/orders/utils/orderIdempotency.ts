import { randomUuidV4 } from '@/utils/randomUuid';

import type { CreateOrderDto } from '../types/order.types';

/** Header the API reads (food-waste-backend orders/utils/order-idempotency.util.ts). */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/**
 * A random UUID v4 for one checkout attempt.
 *
 * The API scopes a key to the signed-in customer and it can only ever return
 * that customer's own order, so it needs to be unique, not secret.
 */
export function createIdempotencyKey(): string {
  return randomUuidV4();
}

/**
 * What the order is, by the API's own definition (orderRequestFingerprint):
 * bags and quantities, shop, slot, pickup day, payment and fulfilment. The key
 * is kept while this stays the same, so a retry is recognised as the same
 * order, and replaced when it changes, so the API never sees one key used for
 * two different orders.
 *
 * The pickup time of day and the notes are left out on both sides: the
 * checkout rebuilds pickupDate as "now + 2 minutes" on every tap.
 */
export function orderAttemptSignature(order: CreateOrderDto): string {
  return JSON.stringify({
    items: [...order.items]
      .map(item => [item.offerId, item.quantity])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    establishmentId: order.establishmentId,
    slot: [order.pickupTimeSlot.startTime, order.pickupTimeSlot.endTime],
    pickupDay: String(order.pickupDate).slice(0, 10),
    paymentMethod: order.paymentMethod,
    deliveryMode: order.deliveryMode ?? 'pickup',
    deliveryAddress: order.deliveryAddress ?? null,
  });
}
