import { cn } from '@/lib/utils';

import {
  DECORATIVE,
  INK_STROKE,
  PLAY_CLASS,
  TONE_CLASS,
  timingStyle,
  type MarkTiming,
  type MarkTone,
} from './shared';

/**
 * Two hands of the same tick, so a list of them does not read as one stamp
 * repeated. Callers alternate them by index.
 */
const TICKS = [
  'M4.2 12.8 C6.6 14.4 8.4 16.4 9.6 19 C12.2 12.6 15.8 8 20.2 4.4',
  'M4.6 13.6 C6.8 14.8 8.6 16.8 9.4 18.8 C12.8 13 16 8.8 19.8 5.2',
] as const;

interface InkTickProps extends MarkTiming {
  tone: MarkTone;
  /** Which hand of the tick; a list passes its index so neighbours differ. */
  index?: number;
  /** Size and position. The tick sits in a 24-unit box. */
  className?: string;
}

/**
 * A quick pen tick in place of a bullet dot (DESIGN.md §13.16): the list reads
 * as something a person checked for you. A list marker, not an emphasis mark,
 * so it may sit on lists that instruct, where §13.14 marks may not.
 *
 * Not mirrored in RTL: a tick reads the same in both directions.
 */
export function InkTick({ tone, index = 0, play = 'static', delay = 0, className }: InkTickProps) {
  return (
    <svg
      data-mark='tick'
      viewBox='0 0 24 24'
      className={cn(
        'pointer-events-none shrink-0 select-none overflow-visible',
        PLAY_CLASS[play],
        className,
        // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
        TONE_CLASS[tone],
      )}
      style={timingStyle(delay)}
      {...DECORATIVE}
    >
      <path
        className='hd-stroke'
        pathLength={1}
        strokeWidth={2.6}
        d={TICKS[index % TICKS.length]}
        {...INK_STROKE}
      />
    </svg>
  );
}
