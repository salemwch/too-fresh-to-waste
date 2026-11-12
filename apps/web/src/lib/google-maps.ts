/**
 * Google Maps JS settings shared by the admin maps (fleet, driver report) and
 * the merchant sign-up pin map.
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

/**
 * Loader id shared by every admin map (the live fleet, a driver report).
 *
 * `@react-google-maps/api`'s `Loader` is a page-wide singleton that throws
 * "Loader must not be called again with different options" when a second map
 * asks with another id. An admin moving from the fleet map to a report in the
 * same session would hit it, so both pass this one id and `MAP_LIBRARIES`.
 */
export const ADMIN_MAP_LOADER_ID = 'tftw-admin-fleet-map';

/**
 * No extra libraries. Module scope because `useJsApiLoader` treats the array
 * as part of its identity: a fresh literal each render re-runs the loader.
 */
export const MAP_LIBRARIES: 'places'[] = [];

/**
 * A design token as a colour string for the Maps API, which paints markers and
 * lines itself and takes no Tailwind class. Reads the same CSS variable the
 * legend's `bg-*` swatch resolves, so a marker and its legend entry cannot
 * drift. `undefined` before the document exists (Google's default is used).
 */
export function mapTokenColor(token: 'primary' | 'secondary' | 'destructive' | 'card') {
  if (typeof window === 'undefined') return undefined;
  // `globals.css` stores tokens as HSL components (`186 41% 20%`); the Maps
  // API wants a CSS3 colour, so the comma form of `hsl()`.
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  return value ? `hsl(${value.split(/\s+/).join(', ')})` : undefined;
}
