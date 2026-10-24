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
 * A pickup code is exactly six ASCII digits - what the backend generates
 * (`crypto.randomInt(100000, 1000000)`). One pattern for the order schema,
 * the confirm-pickup DTO and the shared zod schema, so they cannot drift.
 */
export const PICKUP_CODE_PATTERN = /^[0-9]{6}$/;

/**
 * Orders that can be reviewed: the food reached the customer. The end of the
 * pickup chain (PICKED_UP, or COMPLETED once settled) and of the delivery
 * chain (DELIVERED). Every other status, terminal or not, has nothing to
 * review yet or never will.
 *
 * One list for the server (`ReviewsService.create`, which answers
 * REVIEW_ORDER_NOT_COMPLETED otherwise) and the app (`canReviewOrder`), so
 * the app never offers a review the server refuses, nor hides one it accepts.
 */
export const REVIEWABLE_ORDER_STATUSES: readonly OrderStatus[] = Object.freeze([
  OrderStatus.PICKED_UP,
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
]);
