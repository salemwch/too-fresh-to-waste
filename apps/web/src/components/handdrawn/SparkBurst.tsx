import { cn } from '@/lib/utils';

import { DECORATIVE, INK_STROKE, TONE_CLASS, type MarkTone } from './shared';

interface SparkBurstProps {
  tone: MarkTone;
  /** Size and position. The burst fans upward; rotate it to aim elsewhere. */
  className?: string;
  /**
   * Five rays (the default), or the middle three only: the quick "look here"
   * ticks beside a line of handwriting (§13.14, §19-E36).
   */
  rays?: 3 | 5;
}

/**
 * Five rays of uneven length and weight, fanning out around a gap below them,
 * the way a quick hand leaves it.
 *
 * DESIGN.md §13.14. Static: it is placed inside an element that already has
 * its own entrance. It does not mirror in RTL: bursts come in pairs placed by
 * physical side, each aimed by its own rotation.
 */
export function SparkBurst({ tone, className, rays = 5 }: SparkBurstProps) {
  return (
    <svg
      data-mark='spark'
      viewBox='0 0 64 64'
      // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
      className={cn('pointer-events-none select-none', className, TONE_CLASS[tone])}
      {...DECORATIVE}
    >
      <path d='M32 44 C31.5 34 32.5 22 31 10' strokeWidth={4.5} {...INK_STROKE} />
      <path d='M22 46 C18 38.5 14 32 8 25' strokeWidth={4} {...INK_STROKE} />
      <path d='M42 46 C46 39 50.5 33 57 27' strokeWidth={4} {...INK_STROKE} />
      {rays === 5 ? (
        <>
          <path d='M17 55 C12 53.5 8 53 3 53.5' strokeWidth={3.5} {...INK_STROKE} />
          <path d='M47 55 C52 53.6 56 53.2 61 53.8' strokeWidth={3.5} {...INK_STROKE} />
        </>
      ) : null}
    </svg>
  );
}
