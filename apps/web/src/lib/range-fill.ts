/**
 * The track fill behind a range input: gold up to the thumb, faint after it.
 *
 * Right to left, a range input runs from the right (its minimum sits on the
 * right), so the fill has to start there too or it grows away from the thumb.
 *
 * The colours moved here unchanged from RevenueCalculator. No web token holds
 * this gold, so they stay part of the open raw-hex residue (DESIGN.md §19-E11).
 */
export function rangeFill(percent: number, rtl: boolean): string {
  const side = rtl ? 'left' : 'right';
  return `linear-gradient(to ${side}, #FFA000 0%, #FFA000 ${percent}%, rgba(255,255,255,0.14) ${percent}%, rgba(255,255,255,0.14) 100%)`;
}
