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
