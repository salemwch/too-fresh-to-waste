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

/** Body, then mouth, handle, face, ground and crumb: the order a hand draws them. */
const BAG = [
  // Body: down the left side, along the bottom, up the right, a little uneven.
  {
    d: 'M26.5 46 C25.4 62 23.6 83 22.4 101.6 C41 105.8 74 105.6 96.4 100.8 C95.2 82 93.4 62 91.2 44.4',
    weight: 3,
  },
  // The open mouth: back edge, then the front edge overshooting its corner.
  { d: 'M26.5 46 C40.5 38.4 75.5 36.6 91.2 44.4', weight: 2.5 },
  { d: 'M26.5 46 C44 52.6 73.8 51.8 91.2 44.4 C92.4 43.8 93.4 43.2 94.2 42.4', weight: 2.5 },
  // Handle, rising out of the mouth.
  { d: 'M45 48.4 C41.6 31 50.6 20.6 59.4 20.4 C68.4 20.2 77 29.4 73.4 47.2', weight: 2.75 },
  // Eyes wide, and a mouth that has just found nothing inside.
  { d: 'M48.2 69.4 C48.4 71.2 48.4 73 48.2 74.6', weight: 3.25 },
  { d: 'M69.4 68.8 C69.6 70.6 69.6 72.4 69.4 74', weight: 3.25 },
  {
    d: 'M55.4 87.6 C56.6 84.4 61.4 84.2 62.6 87.4 C63.6 90.4 58.6 92.4 56.4 90.2 C55.8 89.6 55.4 88.6 55.4 87.6',
    weight: 2.5,
  },
  // The ground it stands on, and the one crumb left.
  { d: 'M10 109.6 C34 112 82 112.4 110.4 108.6', weight: 2.25 },
  { d: 'M103.6 103.2 C104.6 102.6 105.8 102.8 106.2 103.8', weight: 2.75 },
] as const;

interface InkBagProps extends MarkTiming {
  tone: MarkTone;
  /** Size and position; the bag is drawn standing on its own ground line. */
  className?: string;
}

/**
 * A pen drawing of a surprise bag with nothing in it: open mouth, a handle, a
 * face that has just looked inside, and one crumb left on the ground. It
 * stands in for the page that is not there (DESIGN.md §13.14, §19-E37), so it
 * appears on the 404 only.
 *
 * The body is drawn in one stroke, as a hand outlines a bag without lifting;
 * the rim, the handle and the face follow it on the same trigger. Not mirrored
 * in RTL: a bag has no reading direction.
 */
export function InkBag({
  tone,
  play = 'static',
  delay = 0,
  duration = MARK_DURATION.slowest,
  className,
}: InkBagProps) {
  return (
    <svg
      data-mark='bag'
      viewBox='0 0 120 120'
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
      {BAG.map(({ d, weight }) => (
        <path
          key={d}
          className='hd-stroke'
          pathLength={1}
          strokeWidth={weight}
          d={d}
          {...INK_STROKE}
        />
      ))}
    </svg>
  );
}
