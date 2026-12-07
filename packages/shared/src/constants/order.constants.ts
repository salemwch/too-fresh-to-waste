import { OrderStatus } from '../enums/order.enum';

/**
 * Order domain constants — single source of truth for backend + mobile + web.
 */

/**
 * Grace period added to `offer.availableUntil` to compute `order.expiresAt`.
 * Mobile uses this to disable the pickup input client-side.
 */
export const ORDER_GRACE_PERIOD_MS = 30 * 60 * 1000; // 30 minutes

/**
 * The order's handover code: four ASCII digits, leading zeros included - what
 * the backend generates (`crypto.randomInt(0, 10000)` padded to 4). Six digits
 * stay valid for the orders placed before the change, until they are collected
 * or expire. The consumer types it at the shop for a pickup; the driver types
 * the consumer's code at the door for a delivery. One pattern for the order
 * schema, the confirm-pickup and deliver DTOs and the shared zod schema, so
 * they cannot drift.
 */
export const PICKUP_CODE_PATTERN = /^(?:[0-9]{4}|[0-9]{6})$/;

/**
 * What `POST /drivers/orders/:id/deliver` answers when the code is refused:
 * a wrong code (400, one attempt counted) or an order locked after five wrong
 * codes (403, support unlocks it). The driver app maps each to its own copy.
 */
export const DELIVERY_CODE_ERROR_CODES = Object.freeze([
  'DELIVERY_CODE_INVALID',
  'DELIVERY_LOCKED',
] as const);

export type DeliveryCodeErrorCode = (typeof DELIVERY_CODE_ERROR_CODES)[number];

/**
 * What `POST /drivers/orders/:id/reports` answers when a report does not go
 * out: the order is no longer the driver's (404), the per-order limit (409),
 * or a `clientReportId` already used on another order (409). The driver app
 * maps each to its own copy and behaviour.
 */
export const DRIVER_REPORT_ERROR_CODES = Object.freeze([
  'DRIVER_ORDER_NOT_YOURS',
  'DRIVER_REPORT_LIMIT_REACHED',
  'DRIVER_REPORT_ID_REUSED',
] as const);

export type DriverReportErrorCode = (typeof DRIVER_REPORT_ERROR_CODES)[number];

/**
 * Orders where the food reached a person: the end of the pickup chain
 * (PICKED_UP, or COMPLETED once settled) and of the delivery chain
 * (DELIVERED). Nothing else is "rescued": one definition for every figure
 * built on rescued bags (impact totals, the Heroes Wall, leaderboards,
 * analytics), so the homepage and the wall cannot disagree about what counts.
 */
export const FULFILLED_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze([
  OrderStatus.PICKED_UP,
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
]);

/**
 * Orders that can be reviewed: the food reached the customer, so exactly the
 * fulfilled ones. Every other status, terminal or not, has nothing to review
 * yet or never will.
 *
 * One list for the server (`ReviewsService.create`, which answers
 * REVIEW_ORDER_NOT_COMPLETED otherwise) and the app (`canReviewOrder`), so
 * the app never offers a review the server refuses, nor hides one it accepts.
 */
export const REVIEWABLE_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze([
  ...FULFILLED_ORDER_STATUSES,
]);

/**
 * Orders that ended without the food being paid for: cancelled, expired or
 * refunded. Every other status is on its way or fulfilled. One list for the
 * backend's open orders (`OPEN_ORDER_STATUSES`, derived from it) and for what
 * a bag was paid (`PAID_ORDER_STATUSES`).
 */
export const ENDED_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze([
  OrderStatus.CANCELLED,
  OrderStatus.EXPIRED,
  OrderStatus.REFUNDED,
]);

/**
 * Orders that paid, or will pay, for their food: every status that has not
 * ended. Named, not "not ended", so an order with no status or an unknown one
 * counts as unpaid (`paidPriceStages`).
 */
export const PAID_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze(
  Object.values(OrderStatus).filter(status => !ENDED_ORDER_STATUSES.includes(status)),
);

/**
 * Orders still on their way to the person: placed, paid or unpaid, being
 * prepared, ready, or with a driver. Each still holds its bags in the offer's
 * `reservedQuantity` (an order reserves at creation and ends that reservation
 * when it is fulfilled or ends). Derived from the enum, so a status added
 * later counts as open until someone decides otherwise.
 */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze(
  Object.values(OrderStatus).filter(
    status => !FULFILLED_ORDER_STATUSES.includes(status) && !ENDED_ORDER_STATUSES.includes(status),
  ),
);

/**
 * Why the platform cancelled an order, as a code next to the human text in
 * `cancellationReason`. Written by the store-stop path only (the shop stopped
 * trading: its trial or paid period ended, or an admin suspended it); every
 * other cancellation leaves it unset. Reporting and the order views read the
 * code, never the free text.
 */
export const ORDER_CANCELLATION_CODES = Object.freeze([
  'TRIAL_EXPIRED',
  'SUBSCRIPTION_EXPIRED',
  'STORE_SUSPENDED',
] as const);

export type OrderCancellationCode = (typeof ORDER_CANCELLATION_CODES)[number];
