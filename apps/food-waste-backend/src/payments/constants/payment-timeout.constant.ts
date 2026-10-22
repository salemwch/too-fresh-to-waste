/**
 * How long a customer has to pay while the food is held for them, and the
 * Konnect page's lifespan: 10 minutes by default (owner, 2026-10-22: "around
 * 5-10 minutes"). KONNECT_PAYMENT_TIMEOUT_MINUTES overrides it (5 to 60).
 * Its own file so the env validation can use it without loading the service.
 */
export const KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES = 10;

/**
 * When the payment window of a new online order ends: `timeoutMinutes` from
 * now, never past the order's own expiry. A window that outlived the order
 * would let a payment confirm an order the general expiry then closes as
 * uncollected.
 */
export function paymentExpiresAtFor(
  nowMs: number,
  timeoutMinutes: number,
  orderExpiresAt: Date,
): Date {
  return new Date(Math.min(nowMs + timeoutMinutes * 60_000, orderExpiresAt.getTime()));
}
