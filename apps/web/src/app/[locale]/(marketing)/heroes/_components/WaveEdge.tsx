import { cn } from '@/lib/utils';

interface WaveEdgeProps {
  /** The colour of the next section, as a `text-*` token. */
  className: string;
}

/**
 * The soft curve where the teal hero meets the wall, as the owner's mockup
 * draws it (DESIGN.md §19-E36). The next ground's colour is painted over this
 * section's foot, so the content never moves. Decorative and unmirrored: the
 * curve reads the same either way round.
 */
export function WaveEdge({ className }: WaveEdgeProps) {
  return (
    <svg
      aria-hidden='true'
      focusable='false'
      viewBox='0 0 1440 80'
      preserveAspectRatio='none'
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 h-10 w-full sm:h-16',
        className,
      )}
    >
      <path
        d='M0 30 C 220 72 520 86 780 58 C 1040 30 1260 12 1440 32 L1440 80 L0 80 Z'
        fill='currentColor'
      />
    </svg>
  );
}
