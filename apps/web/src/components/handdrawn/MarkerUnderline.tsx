import { cn } from '@/lib/utils';

import {
  DECORATIVE,
  MARK_DURATION,
  PLAY_CLASS,
  TONE_CLASS,
  timingStyle,
  type MarkTiming,
  type MarkTone,
} from './shared';

import type { ReactNode } from 'react';

interface MarkerUnderlineProps extends MarkTiming {
  children: ReactNode;
  tone: MarkTone;
  /** Extra classes on the mark itself, e.g. a hover state from an enclosing link. */
  inkClassName?: string;
  /**
   * A sky dot after the word, standing in for its full stop: only for a word
   * that ends its sentence, with `tone="blue"` (§13.14 ink palette).
   */
  dot?: boolean;
}

/**
 * A marker swipe under a word: a filled brush shape, heavier in the middle
 * and tapering at both ends with a slight lift at the end, the way a chisel
 * marker leaves it. Not a uniform line, which reads as a CSS underline.
 *
 * DESIGN.md §13.14. Sweeps in from the reading start; mirrored in RTL. With
 * `dot`, a dot follows the word on the reading-end side, after the line.
 */
export function MarkerUnderline({
  children,
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
  inkClassName,
  dot = false,
}: MarkerUnderlineProps) {
  return (
    <span className='hd-word'>
      {children}
      <svg
        data-mark='underline'
        viewBox='0 0 200 20'
        preserveAspectRatio='none'
        className={cn(
          'hd-svg hd-svg--underline rtl:-scale-x-100',
          PLAY_CLASS[play],
          inkClassName,
          // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
          TONE_CLASS[tone],
        )}
        style={timingStyle(delay, duration)}
        {...DECORATIVE}
      >
        <g className='hd-fill'>
          <path
            d='M4 11.5 C40 6.8 92 5.2 140 5.4 C164 5.5 182 4.4 195.6 2.2 C199.6 1.6 200.4 6.4 196.8 8 C176 13.2 136 14 98 14.8 C66 15.5 34 17 10.4 19.2 C3.2 19.8 0 13.2 4 11.5 Z'
            fill='currentColor'
          />
        </g>
      </svg>
      {dot ? (
        <svg
          data-mark='underline-dot'
          viewBox='0 0 10 10'
          className={cn('hd-svg hd-svg--dot hd-fade', PLAY_CLASS[play], TONE_CLASS.sky)}
          // The pen lifts and taps the dot once the line is down.
          style={timingStyle(delay + duration, duration)}
          {...DECORATIVE}
        >
          <circle cx='5' cy='5' r='5' fill='currentColor' />
        </svg>
      ) : null}
    </span>
  );
}
