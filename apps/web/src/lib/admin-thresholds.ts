/**
 * Above this share of orders disputed, the admin dashboard raises an alert and
 * the orders page highlights the rate. `AdminOrderStats.disputeRate` is a
 * fraction (`cancelled / total`, 0.05 = 5%), not a percentage: the dashboard
 * once compared it with `2`, so the alert could never fire.
 */
export const DISPUTE_RATE_ALERT = 0.05;

/**
 * The offers page's "Low pickup" tab and card: offers whose pickup rate
 * (sold / total, a fraction) is under this. One value for both, so the card's
 * count is the tab's `total` and both read one query.
 */
export const LOW_PICKUP_THRESHOLD = 0.2;

/**
 * The offers page's "Price violations" tab and card: offers discounted less
 * than this percentage (30 = 30%, not a fraction). One value for both, as above.
 */
export const PRICE_VIOLATION_MIN_DISCOUNT = 30;
