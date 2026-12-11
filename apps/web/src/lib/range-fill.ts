/**
 * The track fill behind a range input: gold up to the thumb, faint after it.
 *
 * Right to left, a range input runs from the right (its minimum sits on the
 * right), so the fill has to start there too or it grows away from the thumb.
 *
 * The fill is `--secondary`, the gold the system keeps for the dark teal ground
 * this slider sits on (DESIGN.md §2, §19-E11). It was `#FFA000`, mobile's
 * `secondary-700`, which no web token holds. The CSS variable resolves in the
 * inline style, so no colour is copied here.
 */
export function rangeFill(percent: number, rtl: boolean): string {
  const side = rtl ? 'left' : 'right';
  return `linear-gradient(to ${side}, hsl(var(--secondary)) 0%, hsl(var(--secondary)) ${percent}%, rgba(255,255,255,0.14) ${percent}%, rgba(255,255,255,0.14) 100%)`;
}
