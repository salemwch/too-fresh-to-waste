import { cn } from '@/lib/utils';

import {
  DECORATIVE,
  INK_STROKE,
  MARK_DURATION,
  PLAY_CLASS,
  TONE_CLASS,
  timingStyle,
  type MarkTiming,
  type MarkTone,
} from './shared';

import type { ReactNode } from 'react';

interface PenStrikeProps extends MarkTiming {
  /** The old price, as text: it stays readable under the strokes. */
  children: ReactNode;
  tone: MarkTone;
}

/**
 * A price crossed out by hand: two loose pen strokes through the x-height,
 * the second a little lower and lighter, the way a shopkeeper corrects a tag.
 * An ink piece (DESIGN.md §13.16), not an emphasis mark: it carries the
 * saving, so it does not count toward §13.14's three marks.
 *
 * The strokes are decoration. The caller gives screen readers the meaning
 * ("original value 10.00 TND") in words, because no reader announces a
 * strike. Mirrored in RTL, where the hand starts at the right.
 */
export function PenStrike({
  children,
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
}: PenStrikeProps) {
  return (
    <span className='hd-word'>
      {children}
      <svg
        data-mark='strike'
        viewBox='0 0 100 20'
        preserveAspectRatio='none'
        className={cn('hd-svg hd-svg--strike rtl:-scale-x-100', TONE_CLASS[tone], PLAY_CLASS[play])}
        style={timingStyle(delay, duration)}
        {...DECORATIVE}
      >
        <path
          className='hd-stroke'
          pathLength={1}
          strokeWidth={2.6}
          d='M3 13 C24 10.5 58 8.6 97 6.2'
          {...INK_STROKE}
        />
        <path
          className='hd-stroke'
          pathLength={1}
          strokeWidth={1.9}
          d='M6 16.2 C30 13.6 62 12 95 10.4'
          {...INK_STROKE}
        />
      </svg>
    </span>
  );
}
