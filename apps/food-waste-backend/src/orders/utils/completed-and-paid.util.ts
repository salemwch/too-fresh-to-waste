import { OrderStatus, PaymentStatus } from '@foodwaste/shared';

/** The fields of an order the rule reads. */
export interface PaidCompletionFacts {
  status: string;
  paymentStatus?: string | null;
  paymentProvider?: string | null;
  deliveryMode?: string | null;
  paymentDetails?: { method?: string | null } | null;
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
 * - Paid: `paymentStatus` PAID, however it was paid. Online, only the verified
 *   confirmation writes it (`KonnectOrderService.handleOrderWebhook`). In cash,
 *   the handover writes it in the same update as the status: the pickup-code
 *   confirmation at the counter, the door code at the door. A driver always
 *   collects the full amount, and delivered = paid (owner, 2026-11-04); older
 *   deliveries were brought into line by migration 20261104-01.
 *
 * Anything else (refunded, cancelled, expired, still open) is not.
 */
export function isCompletedAndPaid(order: PaidCompletionFacts): boolean {
  const completed =
    order.deliveryMode === 'delivery'
      ? order.status === OrderStatus.DELIVERED
      : PICKUP_COMPLETED.includes(order.status);
  return completed && order.paymentStatus === PaymentStatus.PAID;
}
