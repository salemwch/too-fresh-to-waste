import { cn } from '@/lib/utils';

import { DECORATIVE, INK_STROKE } from './shared';

interface InkGlobeProps {
  /** Size and position. */
  className?: string;
}

/** Seven rays across the top of the globe, a little uneven, as a hand draws them. */
const RAYS = [
  'M17.7 36.4 L12 34.4',
  'M23.6 26.8 L17.8 21.3',
  'M32.9 20.3 L30.1 13.9',
  'M44 18 L44.2 9',
  'M55.1 20.3 L57.9 13.9',
  'M64.4 26.8 L70.2 21.3',
  'M70.3 36.4 L76 34.4',
] as const;

/**
 * A pen-drawn globe with rays over it: the Heroes Wall's sign-off (DESIGN.md
 * §13.14, §19-E36). Ink for a light ground only: the globe in `primary-500`,
 * the rays in gold.
 *
 * Static: it sits in a closing band with no entrance of its own. Not mirrored
 * in RTL: a globe has no reading direction.
 */
export function InkGlobe({ className }: InkGlobeProps) {
  return (
    <svg
      data-mark='globe'
      viewBox='0 0 80 80'
      className={cn('pointer-events-none select-none overflow-visible', className)}
      {...DECORATIVE}
    >
      <g className='text-secondary'>
        {RAYS.map(d => (
          <path key={d} d={d} strokeWidth={3} {...INK_STROKE} />
        ))}
      </g>
      <g className='text-primary-500'>
        <path
          d='M44 24 C56.5 24 66 33.5 66 46 C66 58.5 56.5 68 44 68 C31.5 68 22 58.5 22 46 C22 33.5 31.5 24.5 44.5 24.2'
          strokeWidth={2.75}
          {...INK_STROKE}
        />
        <path
          d='M40 30 C44 29 47 31 46 34 C45 37 48 38 50 41 C52 45 49 49 47 53 C46 57 43 60 41 57 C40 53 38 50 39 46 C36 44 34 41 36 37 C37 34 37 31 40 30 Z'
          strokeWidth={2.25}
          {...INK_STROKE}
        />
        <path
          d='M27 40 C30 38 33 40 32 43 C31 46 33 49 31 52 C29 55 27 53 26 50'
          strokeWidth={2.25}
          {...INK_STROKE}
        />
        <path d='M56 36 C59 37 61 40 60 43 C59 45 56 44 55 42' strokeWidth={2.25} {...INK_STROKE} />
        <path
          d='M53 55 C56 54 58 57 55 59 C53 60 51 57 53 55 Z'
          strokeWidth={2.25}
          {...INK_STROKE}
        />
      </g>
    </svg>
  );
}
