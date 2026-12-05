/**
 * Order Domain Events
 * Events emitted by the orders module for cross-module communication
 *
 * @module common/events
 */

/**
 * The name `OrderCompletedEvent` is emitted under. Its emitters
 * (OrdersService.confirmPickup, DriversService.markDelivered) and the
 * loyalty and donations listeners still spell it out.
 */
export const ORDER_COMPLETED_EVENT = 'order.completed';

/**
 * Emitted when an order is successfully completed
 * Listeners: Loyalty (award points), Donations (process round-up), Analytics,
 * the push outcomes (the successful purchase)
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

export const ORDER_CREATED_EVENT = 'order.created';

/**
 * An order was placed (owner ruling R2, 2026-10-31: an order created after a
 * push is that push's attributed order, paid or not). Emitted once by
 * `OrdersService.create`, after the commit of its transaction, for every
 * order it creates: a cash order (RESERVED / CONFIRMED) and an online one
 * still waiting for its payment (PENDING_PAYMENT) alike. Never for an order
 * whose transaction aborted, and never for an idempotent replay, which
 * returns the first order. Listener: the push outcomes
 * (`notifications/outcomes`), which attribute it to the favourite-back push
 * sent at most 3 h before `createdAt`. Whether it became a successful
 * purchase is read later, on `order.completed`, and taken back on
 * `order.refunded`. In process: a lost event costs a statistic, never money.
 */
export class OrderCreatedEvent {
  constructor(
    public readonly orderId: string,
    public readonly userId: string,
    /** Every offer the order holds, once each. */
    public readonly offerIds: readonly string[],
    /** When the order was placed: the attribution window is read from it. */
    public readonly createdAt: Date,
  ) {}
}

export const ORDER_PREPARABLE_EVENT = 'order.preparable';

/**
 * The shop can start preparing an order: a cash order when it is created
 * (`OrdersService.create`, after its commit), an online order when its
 * payment is confirmed (`KonnectOrderService.handleOrderWebhook`, after the
 * commit of the write that moves it off PENDING_PAYMENT). Once per order: an
 * online order is never announced at creation, and only the webhook whose
 * conditional write took the order from PENDING_PAYMENT announces its
 * payment. Listeners: `MerchantOrderAlertService` (the shop's alert and its
 * dashboard's live update) and `DeliveryOrderListener` (a delivery order's
 * push to the nearby online drivers). Each reads the order again: the shop is
 * told while the order is still one it has to see through
 * (`SHOP_ALERT_ORDER_STATUSES`, which includes an order a driver already
 * took), the drivers only while it is still preparable
 * (`PREPARABLE_ORDER_STATUSES`). In process: a lost event costs those alerts,
 * never the order.
 */
export class OrderPreparableEvent {
  constructor(public readonly orderId: string) {}
}

/**
 * Emitted when an order is cancelled
 * Listeners: Inventory (release items), Payments (refund), Notifications
 */
export const ORDER_REFUNDED_EVENT = 'order.refunded';

/**
 * Emitted when a completed sale is refunded - it no longer happened.
 * Listeners: Donations (reverse the order's charity contribution), the push
 * outcomes (take the successful purchase back).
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
