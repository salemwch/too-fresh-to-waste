/**
 * The scrolling ticker five marketing pages run between sections: their lines
 * twice in a row, slid by half its width on a loop (`animate-marquee-fw`), so
 * the second copy takes the first one's place without a seam. The space
 * between the copies sits inside each copy (`pe-*`), not on the row: a gap on
 * the row would make half the row half a gap short of one copy, and the loop
 * would jump by that much each time round.
 *
 * In Arabic the row hangs from the right edge, so sliding it left would pull
 * it off the screen for half of every loop; it slides right instead
 * (`marquee-fw-rtl`), which is also the way Arabic reads.
 *
 * Under reduced motion it stands still (DESIGN.md §8.3 rule 3: marquees off).
 * Stopped as it was, it would show what fits of the first copy and cut the rest
 * off at the screen edge, so it becomes a wrapped, centred list instead: the
 * second copy, there only for the loop, is hidden, and the lines wrap onto as
 * many rows as they need, a line longer than the screen included. The second
 * copy is never read out either way.
 */

const TONES = {
  /** Bold white capitals on brand green (/consumer, /marketplace-surprise-bag). */
  green: {
    band: 'bg-brand-green py-md',
    gap: 'gap-4xl',
    seam: 'pe-4xl',
    speed: '',
    row: 'font-bold text-white text-xs uppercase tracking-[0.2em]',
    separator: 'text-white/75',
    glyph: '✦',
  },
  /** Italic display lines on the deep teal (/food-waste-facts, /partners). */
  deep: {
    band: 'border-y border-brand-deep/15 bg-brand-deep py-sm text-brand-cream',
    gap: 'gap-3xl',
    seam: 'pe-3xl',
    speed: '',
    row: 'font-heading text-2xl italic',
    separator: 'text-secondary-light',
    glyph: '●',
  },
  /**
   * /parcless-bag's pinned palette (DESIGN.md §19-E33): italic ink on the
   * page's gold, a small ink dot between lines, and its quicker 22s loop. The
   * `--pb-*` tokens resolve inside that page's `.parcless-bag-theme` only.
   */
  parcless: {
    band: 'bg-[hsl(var(--pb-gold))] py-[22px]',
    gap: 'gap-6xl',
    seam: 'pe-6xl',
    speed: '[--marquee-duration:22s]',
    row: 'font-heading text-[1.05rem] italic text-[hsl(var(--pb-ink))]',
    separator: 'block size-[5px] shrink-0 rounded-full bg-[hsl(var(--pb-ink))]',
    glyph: '',
  },
} as const;

interface MarqueeTickerProps {
  lines: readonly string[];
  tone: keyof typeof TONES;
  /**
   * Hide the whole band from screen readers, for a ticker that only repeats
   * what the page says elsewhere.
   */
  decorative?: boolean;
  /**
   * `each`: a separator after every line. `end`: one after the last line of
   * each copy, the lines themselves spaced by the gap alone.
   */
  separators?: 'each' | 'end';
}

export function MarqueeTicker({
  lines,
  tone,
  decorative = false,
  separators = 'each',
}: MarqueeTickerProps) {
  const style = TONES[tone];
  const separator = (
    <span className={style.separator} aria-hidden='true'>
      {style.glyph}
    </span>
  );

  return (
    <div
      className={`${style.band} overflow-hidden`}
      {...(decorative ? { 'aria-hidden': true } : {})}
    >
      <div
        className={`flex w-max animate-marquee-fw rtl:motion-safe:animate-marquee-fw-rtl ${style.speed} whitespace-nowrap motion-reduce:w-full motion-reduce:animate-none motion-reduce:justify-center motion-reduce:whitespace-normal`}
      >
        {[0, 1].map(copy => (
          <div
            key={copy}
            data-marquee-copy={copy}
            className={`flex shrink-0 items-center ${style.gap} ${style.seam} ${style.row} motion-reduce:shrink motion-reduce:flex-wrap motion-reduce:justify-center motion-reduce:gap-y-sm motion-reduce:px-lg motion-reduce:text-center${
              copy === 1 ? ' motion-reduce:hidden' : ''
            }`}
            {...(copy === 1 ? { 'aria-hidden': true } : {})}
          >
            {lines.map(line => (
              <span key={line} className={`flex items-center ${style.gap}`}>
                {line}
                {separators === 'each' ? separator : null}
              </span>
            ))}
            {separators === 'end' ? separator : null}
          </div>
        ))}
      </div>
    </div>
  );
}
