import { cn } from '@/lib/utils';

import { DECORATIVE, INK_STROKE, TONE_CLASS, type MarkTone } from './shared';

/**
 * The ring the lettering runs along. A fixed id is safe because the postmark
 * appears once on the whole site (DESIGN.md §13.16); a second use would need
 * its own id.
 */
const RING_ID = 'hd-postmark-ring';

interface PostmarkProps {
  /** The lettering round the rim, e.g. "SOUSSE · 4013 · TUNISIE ·". */
  ring: string;
  /** The word in the middle, handwritten. */
  center: string;
  tone: MarkTone;
  className?: string;
}

/**
 * A round rubber stamp, a little crooked, carrying the real registered
 * address: "a real place, real people" on the contact page (DESIGN.md §13.16).
 * One on the whole site.
 *
 * Both rings are drawn by hand, not as circles, so the ink wobbles like a
 * stamp pressed unevenly. The lettering is anchored at the middle of its
 * path: Arabic lettering on a path anchored at its start is laid out off the
 * path and disappears. The address itself is printed beside the stamp as
 * text, so the stamp is decoration and stays out of the accessibility tree.
 * The tilt mirrors in RTL.
 */
export function Postmark({ ring, center, tone, className }: PostmarkProps) {
  return (
    <svg
      data-mark='postmark'
      viewBox='0 0 100 100'
      className={cn(
        'pointer-events-none shrink-0 select-none overflow-visible -rotate-12 rtl:rotate-12',
        className,
        // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
        TONE_CLASS[tone],
      )}
      {...DECORATIVE}
    >
      <defs>
        <path id={RING_ID} d='M50 50 m-33 0 a33 33 0 1 1 66 0 a33 33 0 1 1 -66 0' />
      </defs>
      <path
        d='M50 4.6 C75.6 4.4 95.6 24.6 95.4 50.4 C95.2 75.4 75 95.6 49.6 95.4 C24.4 95.2 4.4 75 4.6 49.8 C4.8 25.4 24.6 4.8 50 4.6'
        strokeWidth={2.2}
        {...INK_STROKE}
      />
      <path
        d='M50 21.4 C66 21.2 78.8 34 78.6 50.2 C78.4 66.2 65.8 78.8 49.8 78.6 C34 78.4 21.2 65.8 21.4 49.8 C21.6 34.2 34.2 21.6 50 21.4'
        strokeWidth={1.4}
        {...INK_STROKE}
      />
      <text className='hd-postmark-ring' fill='currentColor' textAnchor='middle'>
        <textPath href={`#${RING_ID}`} startOffset='50%'>
          {ring}
        </textPath>
      </text>
      <text className='hd-postmark-center' fill='currentColor' x='50' y='55' textAnchor='middle'>
        {center}
      </text>
    </svg>
  );
}
