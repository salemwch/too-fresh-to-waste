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

interface InkHeartProps extends MarkTiming {
  tone: MarkTone;
  /** Size and position; the heart is drawn upright. */
  className?: string;
}

/**
 * A heart drawn in one marker stroke: up from the point, round both lobes, and
 * back down past where it started, the way a hand closes the shape without
 * lifting. It signs off words that say thank you, right after them, as one
 * gesture with them (DESIGN.md §13.14): a sentence or a handwritten note.
 *
 * Draws on with the note's other strokes. Not mirrored in RTL: a heart has no
 * direction to follow.
 */
export function InkHeart({
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slower,
  className,
}: InkHeartProps) {
  return (
    <svg
      data-mark='heart'
      viewBox='0 0 48 44'
      className={cn(
        'pointer-events-none shrink-0 select-none overflow-visible',
        PLAY_CLASS[play],
        className,
        // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
        TONE_CLASS[tone],
      )}
      style={timingStyle(delay, duration)}
      {...DECORATIVE}
    >
      <path
        className='hd-stroke'
        pathLength={1}
        strokeWidth={3.5}
        d='M24 40 C14 32 4 24 5.5 14 C6.5 6 15.5 3 20.5 8.5 C22.2 10.4 23.4 12.4 24 14.2 C25.6 8.2 31.4 3.6 38 5.2 C45 7 46.4 17 40 25.2 C35.4 31.2 29.4 36.2 22.4 41.6'
        {...INK_STROKE}
      />
    </svg>
  );
}
