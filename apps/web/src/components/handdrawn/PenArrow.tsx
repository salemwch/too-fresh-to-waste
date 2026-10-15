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
 */
export type PenArrowVariant = 'curve' | 'down' | 'back';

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
};

interface PenArrowProps extends MarkTiming {
  variant: PenArrowVariant;
  /** Omit inside a `HandNote`, which sets the colour for the note and its arrow. */
  tone?: MarkTone;
}

/**
 * A thin pen arrow (DESIGN.md §13.13, §13.14). Mirrored in RTL: `curve` and
 * `back` then point the other way along the line; `down` still points down and
 * only its wobble flips.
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
