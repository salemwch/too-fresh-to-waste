/**
 * Order Domain Events
 * Events emitted by the orders module for cross-module communication
 *
 * @module common/events
 */

/**
 * Emitted when an order is successfully completed
 * Listeners: Loyalty (award points), Donations (process round-up), Analytics, Notifications
 */
export class OrderCompletedEvent {
  constructor(
    public readonly orderId: string,
    public readonly userId: string,
    public readonly merchantId: string,
    public readonly offerId: string,
    public readonly totalAmount: number,
    public readonly completedAt: Date,
    public readonly metadata?: {
      itemCount?: number;
      isFirstOrder?: boolean;
      paymentMethod?: string;
      /**
       * How the customer received it. Absent from messages queued before it
       * existed, which were all pickups: read a missing value as pickup.
       */
      deliveryMode?: 'pickup' | 'delivery';
    },
    /** Bag price before delivery fee - used for charity calculation (5% of platform cut) */
    public readonly subtotalAmount: number = totalAmount,
    /**
     * Optional on purpose. Messages serialized before this field existed are
     * still in the queue across a deploy; the donation listener falls back to an
     * order lookup rather than rejecting them.
     */
    public readonly establishmentId?: string,
  ) {}
}

export const ORDER_PURCHASED_EVENT = 'order.purchased';

/**
 * An order became a purchase (owner ruling 2026-10-31: a purchase counts on
 * payment). Emitted once, after the commit of the write that made it:
 *
 * - a cash order, by `OrdersService.create`: it is created already confirmed
 *   (RESERVED for a pickup, CONFIRMED for a delivery), with no payment step
 *   before the hand-over;
 * - an online order, by `KonnectOrderService.handleOrderWebhook`, when its
 *   payment is confirmed (PENDING_PAYMENT to RESERVED / CONFIRMED, PAID).
 *   Every online confirmation goes through it: the webhook, the app's check,
 *   the reconciliation and the expiry task all call it.
 *
 * Never for an online order that is only created, whose payment fails or
 * times out, or that is cancelled or expired before it is paid; never twice
 * for a replayed webhook or an idempotent order replay. Listener: the push
 * outcomes (`notifications/outcomes`), which credit the favourite-back push
 * sent at most 3 h before `createdAt`. In process: a lost event costs a
 * statistic, never money.
 */
export class OrderPurchasedEvent {
  constructor(
    public readonly orderId: string,
    public readonly userId: string,
    /** Every offer the order holds, once each. */
    public readonly offerIds: readonly string[],
    /** When the order was placed: the purchase window is read from it. */
    public readonly createdAt: Date,
  ) {}
}

/**
 * Emitted when an order is cancelled
 * Listeners: Inventory (release items), Payments (refund), Notifications
 */
/**
 * Emitted when a completed sale is refunded - it no longer happened.
 * Listeners: Donations (reverse the order's charity contribution).
 */
export class OrderRefundedEvent {
  constructor(
    public readonly orderId: string,
    public readonly reason: string,
    public readonly refundedAt: Date,
  ) {}
}

export class OrderCancelledEvent {
  constructor(
    public readonly orderId: string,
    public readonly userId: string,
    public readonly reason: string,
    public readonly cancelledAt: Date,
  ) {}
}
