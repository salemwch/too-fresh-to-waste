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
 * Addresses `GET /public/merchants` lists at most. The website's sitemap
 * lists each in three locales, and one sitemap file holds 50,000 URLs
 * (sitemaps.org); 15,000 stores is far past today's count.
 */
export const PUBLIC_MERCHANT_LIST_LIMIT = 15_000;
