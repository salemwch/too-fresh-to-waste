/**
 * The urgent feed's window and page size, as the query and the cache key use
 * them.
 *
 * Both come from the query string and both go into the cache key, so an
 * unbounded value is a new cache entry per request (`?hoursUntilExpiry=1..N`)
 * and a negative limit is a failed aggregation. An urgent window longer than a
 * day is no longer urgent; the expiring list (`GET /offers/expiring`) covers
 * that.
 */
export const URGENT_HOURS_MIN = 1;
export const URGENT_HOURS_MAX = 24;
export const URGENT_HOURS_DEFAULT = 1;
export const URGENT_LIMIT_MAX = 100;
export const URGENT_LIMIT_DEFAULT = 10;

function boundedInteger(value: number, min: number, max: number, fallback: number): number {
  return Number.isInteger(value) ? Math.min(Math.max(value, min), max) : fallback;
}

export function urgentWindowOf(
  hoursUntilExpiry: number,
  limit: number,
): { hoursUntilExpiry: number; limit: number } {
  return {
    hoursUntilExpiry: boundedInteger(
      hoursUntilExpiry,
      URGENT_HOURS_MIN,
      URGENT_HOURS_MAX,
      URGENT_HOURS_DEFAULT,
    ),
    limit: boundedInteger(limit, 1, URGENT_LIMIT_MAX, URGENT_LIMIT_DEFAULT),
  };
}
