import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

/** The fields of an order the rule reads. */
export interface PaidCompletionFacts {
  status: string;
  paymentStatus?: string | null;
  paymentProvider?: string | null;
  deliveryMode?: string | null;
  paymentDetails?: { method?: string | null } | null;
}

/** What the driver recorded at the door for a delivery paid in cash (`DriverDeliveryCash`). */
export interface DoorCollectionFacts {
  collectedCash?: number | null;
  shortfall?: number | null;
}

/** Paid through the payment gateway (Konnect), not in cash. */
export const isOnlinePaymentOrder = (order: PaidCompletionFacts): boolean =>
  order.paymentProvider === 'konnect' || order.paymentDetails?.method === 'online';

/** A pickup ends PICKED_UP (cash) or COMPLETED (Konnect) at the pickup-code confirmation. */
const PICKUP_COMPLETED: readonly string[] = [OrderStatus.PICKED_UP, OrderStatus.COMPLETED];

/**
 * Whether an order is a successful purchase now (owner ruling R2,
 * 2026-10-31): completed AND paid.
 *
 * - Completed: a pickup at the pickup-code confirmation
 *   (`OrdersService.confirmPickup`, PICKED_UP or COMPLETED); a delivery at
 *   DELIVERED (`DriverCashService.onDelivered`).
 * - Paid, online: `paymentStatus` PAID, which only the verified confirmation
 *   writes (`KonnectOrderService.handleOrderWebhook`).
 * - Paid, cash at the counter: `paymentStatus` PAID, which the pickup-code
 *   confirmation writes in the same update as the status.
 * - Paid, cash at the door: the driver recorded the collection in the
 *   DELIVERED transaction, in full (`shortfall` 0). A short collection is not
 *   counted: whether a partly paid order is a successful purchase is the
 *   owner's call (fix-p report), and none is credited until it is made.
 *
 * Anything else (refunded, cancelled, expired, still open, a delivery with no
 * collection record) is not.
 */
export function isCompletedAndPaid(
  order: PaidCompletionFacts,
  door: DoorCollectionFacts | null,
): boolean {
  if (order.deliveryMode === 'delivery') {
    if (order.status !== OrderStatus.DELIVERED) {
      return false;
    }
    if (isOnlinePaymentOrder(order)) {
      return order.paymentStatus === PaymentStatus.PAID;
    }
    return door !== null && typeof door.collectedCash === 'number' && door.shortfall === 0;
  }
  return PICKUP_COMPLETED.includes(order.status) && order.paymentStatus === PaymentStatus.PAID;
}
