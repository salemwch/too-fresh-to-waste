/**
 * Customers served is published at 50 or more (owner, 2026-09-05): below it
 * the number signals a small shop and gives a competitor a read on its sales.
 * Never rounded up to clear it.
 */
export const CUSTOMERS_SERVED_PUBLIC_FLOOR = 50;

/** Highlights on the page: approved reviews of 3 stars or more, at most 3. */
export const TESTIMONIAL_MIN_RATING = 3;
export const TESTIMONIAL_LIMIT = 3;

export const PUBLIC_MERCHANT_IMAGE_LIMIT = 5;

/**
 * Five minutes: link previews crawl the page in bursts. Its key is
 * `publicMerchantCacheKey`; an admin status change drops it at once.
 */
export const PUBLIC_MERCHANT_CACHE_TTL_SECONDS = 5 * 60;
