import { OrderStatus } from '@foodwaste/shared';

/**
 * The statuses an order is in when the shop can start preparing it
 * (`ORDER_PREPARABLE_EVENT`): a pickup order RESERVED, a delivery order
 * CONFIRMED, both whether it was paid in cash or online. The nearby drivers'
 * push reads the order again and acts only while it is still in one of these:
 * an order cancelled, expired, still waiting for its payment, or already
 * moved on (ready, with a driver) between the event and the read is offered
 * to no driver. The shop's new-order alert reads the wider
 * `SHOP_ALERT_ORDER_STATUSES`.
 */
export const PREPARABLE_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze([
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
]);

/** Whether an order read now can still be announced as one to prepare. */
export function isPreparableStatus(status: string | undefined): boolean {
  return PREPARABLE_ORDER_STATUSES.some(preparable => preparable === status);
}
