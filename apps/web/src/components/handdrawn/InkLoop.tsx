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
 * One loose pen loop round a centre, travelling clockwise: over the top, down
 * the right, back along the bottom and up the left, overshooting its start a
 * little as a hand does instead of closing neatly.
 */
const LOOP =
  'M120 150 C200 70 330 48 420 50 C560 54 690 110 745 210 C790 300 760 420 660 490 C560 555 400 565 280 540 C150 512 60 430 52 320 C46 250 70 195 105 160 C112 153 118 148 126 144';

/** Two open heads on the way round, so the loop reads as a cycle, not a ring. */
const HEADS = [
  'M745 210 C744 203 745 196 745.5 190',
  'M745 210 C739 206.5 733 203 728 200',
  'M280 540 C285 545 290 549 295 553',
  'M280 540 C286 538 293 536 299 534',
] as const;

interface InkLoopProps extends MarkTiming {
  tone: MarkTone;
  /** Size and position: the loop is stretched to its box. */
  className?: string;
}

/**
 * A hand-drawn cycle (DESIGN.md §13.14, §19-E37): the "Cycle of good" in
 * Section 3, joining the four benefits round the bag. Decoration only; the
 * cards say what the cycle is.
 *
 * Mirrored in RTL, where the hand travels the other way round.
 */
export function InkLoop({
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
  className,
}: InkLoopProps) {
  return (
    <svg
      data-mark='loop'
      viewBox='0 0 800 600'
      preserveAspectRatio='none'
      className={cn(
        'pointer-events-none select-none overflow-visible rtl:-scale-x-100',
        PLAY_CLASS[play],
        className,
        // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
        TONE_CLASS[tone],
      )}
      style={timingStyle(delay, duration)}
      {...DECORATIVE}
    >
      <path className='hd-stroke' pathLength={1} strokeWidth={3} d={LOOP} {...INK_STROKE} />
      {HEADS.map(d => (
        <path
          key={d}
          className='hd-stroke hd-head'
          pathLength={1}
          strokeWidth={3}
          d={d}
          {...INK_STROKE}
        />
      ))}
    </svg>
  );
}
