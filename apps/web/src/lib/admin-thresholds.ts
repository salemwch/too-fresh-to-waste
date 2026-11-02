/**
 * Above this share of orders disputed, the admin dashboard raises an alert and
 * the orders page highlights the rate. `AdminOrderStats.disputeRate` is a
 * fraction (`cancelled / total`, 0.05 = 5%), not a percentage: the dashboard
 * once compared it with `2`, so the alert could never fire.
 */
export const DISPUTE_RATE_ALERT = 0.05;
