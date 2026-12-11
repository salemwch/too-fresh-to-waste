/** The `globals.css` colour tokens code reads as a colour string. */
export type ColorToken = 'primary' | 'secondary' | 'accent' | 'destructive' | 'card' | 'input';

/**
 * A design token as a colour string, for what paints without Tailwind classes
 * (Recharts' SVG props, the Maps API). Reads the CSS variable the matching
 * `bg-*` / `text-*` class resolves, so a drawing and the card around it follow
 * the same theme. `alpha` is an opacity step (DESIGN.md: steps of 5%).
 *
 * `globals.css` stores a token as HSL components (`186 41% 20%`); the comma
 * form of `hsl()` / `hsla()` is the one every consumer parses. `undefined`
 * before the document exists or when the page has no such token, so the
 * library keeps its own default.
 */
export function tokenColor(token: ColorToken, alpha?: number): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  if (!value) return undefined;
  const parts = value.split(/\s+/u).join(', ');
  return alpha === undefined ? `hsl(${parts})` : `hsla(${parts}, ${alpha})`;
}
