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

/**
 * - `curve`: from under a note, curving down to a word at its start side.
 * - `down`: short and nearly straight, for a note stacked above its target.
 * - `back`: from beside a note, curling back toward the reading start.
 * - `up`: from beside a note hung under its target, curling up onto it.
 * - `ahead`: from the end of a note, curling on toward the reading end.
 */
export type PenArrowVariant = 'curve' | 'down' | 'back' | 'up' | 'ahead';

/**
 * One continuous pen line with a slight wobble, then an open head whose two
 * arms differ a little, as a hand draws it. The shaft draws first and the head
 * after it (globals.css `.hd-head`).
 */
const ARROWS: Record<
  PenArrowVariant,
  { viewBox: string; size: string; shaft: string; arms: readonly [string, string] }
> = {
  curve: {
    viewBox: '0 0 84 60',
    size: 'h-14 w-20',
    shaft: 'M74 3 C66 9 52 11 41 19 C30 27 27 38 17 50',
    arms: ['M17 50 C17.5 45 17.2 41.5 15.6 38.4', 'M17 50 C21.5 48.6 25 48.4 28.6 49.4'],
  },
  down: {
    viewBox: '0 0 40 48',
    size: 'h-12 w-10',
    shaft: 'M22 3 C15 13 27 25 20 43',
    arms: ['M20 43 C18.6 39.2 16.6 36.6 13.8 35', 'M20 43 C22.6 40 25.2 38.4 28.4 37.8'],
  },
  back: {
    viewBox: '0 0 64 36',
    size: 'h-9 w-16',
    shaft: 'M60 22 C50 30 34 31 22 24 C16 20.5 11 16 7 10',
    arms: ['M7 10 C10.5 11 14 11.4 17.6 10.8', 'M7 10 C7.2 13.8 7.6 17 8.4 20.4'],
  },
  up: {
    viewBox: '0 0 44 48',
    size: 'h-12 w-11',
    shaft: 'M40 44 C29 43.5 19.5 38 16.5 28 C14.6 21.6 15.4 12.6 18 4',
    arms: ['M18 4 C15.6 7.6 13.2 10.2 9.8 12', 'M18 4 C20.2 7.8 22.8 10.4 26.4 11.8'],
  },
  ahead: {
    viewBox: '0 0 64 36',
    size: 'h-9 w-16',
    shaft: 'M4 12 C14 6 30 5 42 12 C48 15.5 53 20 57 26',
    arms: ['M57 26 C53.5 25 50 24.6 46.4 25.2', 'M57 26 C56.8 22.2 56.4 19 55.6 15.6'],
  },
};

interface PenArrowProps extends MarkTiming {
  variant: PenArrowVariant;
  /** Omit inside a `HandNote`, which sets the colour for the note and its arrow. */
  tone?: MarkTone;
}

/**
 * A thin pen arrow (DESIGN.md §13.13, §13.14). Mirrored in RTL: `curve` and
 * `back` then point the other way along the line; `down` and `up` keep their
 * direction and only their curl flips, so the tail still meets the note.
 * `ahead` is `back` turned round: it points at the end of the line.
 */
export function PenArrow({
  variant,
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
}: PenArrowProps) {
  const arrow = ARROWS[variant];

  return (
    <svg
      data-mark='arrow'
      viewBox={arrow.viewBox}
      className={cn(
        'pointer-events-none shrink-0 select-none overflow-visible rtl:-scale-x-100',
        arrow.size,
        tone ? TONE_CLASS[tone] : '',
        PLAY_CLASS[play],
      )}
      style={timingStyle(delay, duration)}
      {...DECORATIVE}
    >
      <path className='hd-stroke' pathLength={1} strokeWidth={2} d={arrow.shaft} {...INK_STROKE} />
      {arrow.arms.map(arm => (
        <path
          key={arm}
          className='hd-stroke hd-head'
          pathLength={1}
          strokeWidth={2}
          d={arm}
          {...INK_STROKE}
        />
      ))}
    </svg>
  );
}
