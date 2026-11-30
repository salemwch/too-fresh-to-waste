/**
 * The public store page's address rule and cache age, shared by the API that
 * serves the page and the website that renders it, so the two cannot drift.
 */

/** Long enough for a name and a city, short enough to print on a sticker. */
export const PUBLIC_SLUG_MAX_LENGTH = 60;

/**
 * Whether a string can be a store's address at all: what the claim writes
 * (lower-case ascii words joined by single hyphens, at most
 * {@link PUBLIC_SLUG_MAX_LENGTH}). Anything else is a 404 before any lookup,
 * on the API and on the website alike (a "." would otherwise reach the list
 * route once the URL is normalised).
 */
export function isPublicSlug(value: string): boolean {
  return value.length <= PUBLIC_SLUG_MAX_LENGTH && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

/**
 * Five minutes: the API caches a store page and the address list this long
 * (link previews crawl in bursts), and the website rebuilds the page as
 * often (stale-while-revalidate: the first visit after the window starts the
 * rebuild), so a store hidden for cause leaves the web on that rebuild.
 */
export const PUBLIC_STORE_CACHE_SECONDS = 5 * 60;

/**
 * The website route the API calls when a store's public page changes (hidden,
 * suspended, rejected, closed, reactivated): it drops that store's cached
 * pages at once, in every locale. The five-minute expiry above stays the
 * fallback when the call fails. Sent as `POST` with `{ slug }` and
 * `Authorization: Bearer <STORE_PAGE_REVALIDATE_SECRET>`.
 */
export const STORE_PAGE_REVALIDATE_PATH = '/api/revalidate/store';

/** The shortest shared secret either side accepts for that route. */
export const STORE_PAGE_REVALIDATE_SECRET_MIN_LENGTH = 32;
