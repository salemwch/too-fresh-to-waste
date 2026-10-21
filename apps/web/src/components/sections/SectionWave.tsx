import { cn } from '@/lib/utils';

/**
 * The curve where a teal section meets the next ground (or the previous one).
 *
 * - `foot`: across the bottom of a section, in the next section's colour.
 * - `head`: across the top of a section, in the previous section's colour.
 * - `foot-shallow`: a flatter foot, for a thin band between two sections.
 */
const SHAPES = {
  foot: { viewBox: '0 0 1440 72', d: 'M0,40 C360,72 1080,8 1440,40 L1440,72 L0,72 Z' },
  head: { viewBox: '0 0 1440 72', d: 'M0,32 C360,0 1080,64 1440,32 L1440,0 L0,0 Z' },
  'foot-shallow': {
    viewBox: '0 0 1440 48',
    d: 'M0,24 C360,48 1080,0 1440,24 L1440,48 L0,48 Z',
  },
} as const;

type WaveShape = keyof typeof SHAPES;

/** The grounds a wave meets on the marketing pages. */
type WaveFill = 'fill-white' | 'fill-cream';

interface SectionWaveProps {
  shape: WaveShape;
  fill: WaveFill;
  /**
   * `overlay` (default) lays the wave over the section's edge, absolutely
   * positioned, so the content never moves; `flow` stacks it under the content
   * as the section's last block.
   */
  placement?: 'overlay' | 'flow';
  /** The wrapper, e.g. the band colour behind a `flow` wave. */
  className?: string;
}

/**
 * Why it overhangs by a pixel: the wave scales with the page width, so its
 * height is fractional (72/1440 of 1889px is 94.45px) while the section's
 * edge sits on a whole pixel. Ending exactly on the edge left a sub-pixel
 * strip of the teal ground showing through, which the browser blends into a
 * thin grey line under every wave. Running one pixel past the edge, over a
 * neighbour of the same colour, covers that strip.
 *
 * So the section around a wave must not clip vertically: `overflow-x-clip`,
 * never `overflow-hidden`. At a fractional zoom (125% on Windows) a clip edge
 * lands mid device pixel and brings the line back
 * (`__tests__/section-wave.test.tsx` holds every page to it).
 */
const PLACEMENT_CLASS: Record<'overlay' | 'flow', Record<'foot' | 'head', string>> = {
  overlay: {
    foot: 'pointer-events-none absolute inset-x-0 -bottom-px',
    head: 'pointer-events-none absolute inset-x-0 -top-px',
  },
  // A nudge, not a negative margin: `-mb-px` on the last child collapses
  // through the section, which then still ends where the wave ends.
  flow: {
    foot: 'relative top-px',
    head: 'relative -top-px',
  },
};

export function SectionWave({ shape, fill, placement = 'overlay', className }: SectionWaveProps) {
  const { viewBox, d } = SHAPES[shape];
  const edge = shape === 'head' ? 'head' : 'foot';

  return (
    <div className={cn(PLACEMENT_CLASS[placement][edge], className)} aria-hidden='true'>
      <svg
        viewBox={viewBox}
        xmlns='http://www.w3.org/2000/svg'
        className='block w-full'
        preserveAspectRatio='none'
        focusable='false'
      >
        <path d={d} className={fill} />
      </svg>
    </div>
  );
}
