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

interface CircleMarkProps extends MarkTiming {
  children: ReactNode;
  tone: MarkTone;
}

/**
 * A loose loop around a word, drawn the way a hand does it: it starts top
 * right, runs round counter-clockwise, and overshoots its own start along the
 * top instead of closing neatly. Stretched to the word (`preserveAspectRatio`
 * none), so one path fits "profit", "bénéfice" and "ربح" alike.
 *
 * DESIGN.md §13.14. Mirrored in RTL, where the hand starts top left.
 */
export function CircleMark({
  children,
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
}: CircleMarkProps) {
  return (
    <span className='hd-word hd-word--circled'>
      {children}
      <svg
        data-mark='circle'
        viewBox='0 0 200 80'
        preserveAspectRatio='none'
        className={cn('hd-svg hd-svg--circle rtl:-scale-x-100', TONE_CLASS[tone], PLAY_CLASS[play])}
        style={timingStyle(delay, duration)}
        {...DECORATIVE}
      >
        <path
          className='hd-stroke'
          pathLength={1}
          strokeWidth={4.5}
          d='M172 13 C140 3 72 2 34 13 C10 20 2 36 6 50 C12 68 54 77 104 76 C150 75 190 66 196 46 C201 28 182 15 148 10 C128 7 108 8 92 11'
          {...INK_STROKE}
        />
      </svg>
    </span>
  );
}
