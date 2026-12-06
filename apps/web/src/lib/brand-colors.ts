/**
 * The brand primary by value: Tailwind's `primary-500`, the light theme's
 * `--primary`. Code paints the brand with a class or reads the CSS variable
 * (`tokenColor`); this value is only for what no stylesheet reaches
 * (DESIGN.md §19-E11): the `themeColor` meta, the root error and not-found
 * pages, the silent-refresh retry page and the chunk-failure fallback.
 * `brand-primary-literal.test.ts` holds it to both tokens and fails on any
 * other copy of it.
 */
export const BRAND_PRIMARY_HEX = '#1E4448';
