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

/**
 * The other light-theme tokens those same stylesheet-free pages paint with, by
 * value, keyed by their `globals.css` name (`--foreground` is `foreground`).
 * Written as `hsl()` of the token's own components, so each is the token, not
 * a near copy; `raw-hex.ratchet.test.ts` holds every entry to its `:root`
 * declaration and fails the day a token moves without it.
 */
export const STANDALONE_TOKEN_COLORS = {
  background: 'hsl(0 0% 100%)',
  foreground: 'hsl(180 100% 3%)',
  'muted-foreground': 'hsl(174 8% 40%)',
  border: 'hsl(174 8% 90%)',
  destructive: 'hsl(0 65.1% 50.6%)',
  'primary-foreground': 'hsl(0 0% 98%)',
} as const;
