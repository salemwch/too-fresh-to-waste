import { cn } from '@/lib/utils';

import { DECORATIVE, MARK_DURATION, PLAY_CLASS, timingStyle, type MarkTiming } from './shared';

import type { ReactNode } from 'react';

/** `gold` exists for one page only: the Heroes Wall slogan (§19-E36). */
type HighlighterTone = 'pink' | 'gold';

const HIGHLIGHTER_CLASS: Record<HighlighterTone, string> = {
  pink: 'text-accent-300',
  gold: 'text-secondary',
};

interface HighlighterMarkProps extends MarkTiming {
  children: ReactNode;
  /** Pink everywhere, at most once per page; gold only where §19-E36 allows it. */
  tone?: HighlighterTone;
}

/**
 * A flat marker block behind a word, a little higher at its end than its
 * start and ragged at both edges, like one pass of a highlighter.
 *
 * `accent-300` behind `primary-500` text (6.41), on a light ground, and at
 * most once per page (DESIGN.md §2.2, §13.14). Its only other tone is gold
 * (`secondary`, 4.38 behind `primary-500`, for large handwritten text only),
 * by owner decision for the Heroes Wall slogan (§19-E36). Neither is a
 * `MarkTone`, so the pink still cannot become a stroke or a text colour.
 * It sits at `z-index: -1` inside the word's own stacking context, under the
 * glyphs and over the section.
 *
 * The word itself is set in `primary-500`, whatever colour its heading gives
 * it: several headings carry their emphasis in green italic, and green on this
 * pink is 3.08. Forcing the ink here makes the 6.41 structural rather than a
 * thing each page has to remember.
 */
export function HighlighterMark({
  children,
  tone = 'pink',
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
}: HighlighterMarkProps) {
  return (
    <span className='hd-word text-primary-500'>
      {children}
      <svg
        data-mark='highlight'
        viewBox='0 0 200 40'
        preserveAspectRatio='none'
        className={cn(
          'hd-svg hd-svg--highlight rtl:-scale-x-100',
          HIGHLIGHTER_CLASS[tone],
          PLAY_CLASS[play],
        )}
        style={timingStyle(delay, duration)}
        {...DECORATIVE}
      >
        <g className='hd-fill'>
          <path
            d='M7 13 C52 8 128 6 192 7 C197 7 199 12 197 18 C196 24 199 30 193 33 C130 35 64 37 10 37 C4 37 2 32 3 26 C4 20 1 15 7 13 Z'
            fill='currentColor'
          />
        </g>
      </svg>
    </span>
  );
}
