/**
 * Google Maps JS settings shared by the admin fleet map and the merchant
 * sign-up pin map.
 */

/**
 * The browser key, or `''` when none is configured.
 *
 * Read once at module scope with a literal key: Next.js inlines
 * `NEXT_PUBLIC_*` by textual substitution at build time, and a dynamic
 * `process.env[name]` is undefined in the browser (same trap as
 * `@/lib/app-store-links`).
 */
export const GOOGLE_MAPS_API_KEY = process.env['NEXT_PUBLIC_GOOGLE_MAPS_KEY'] ?? '';

/** Tunis: where a map opens before it has anything of its own to show. */
export const TUNIS_CENTRE = Object.freeze({ lat: 36.8065, lng: 10.1815 });
