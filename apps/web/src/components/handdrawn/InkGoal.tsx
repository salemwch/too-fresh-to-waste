import { cn } from '@/lib/utils';

import { DECORATIVE, INK_STROKE, TONE_CLASS, type MarkTone } from './shared';

interface Stroke {
  d: string;
  weight: number;
}

/**
 * The five donation goals, in the pen of `InkBag`: a 120-unit box, the outline
 * first and the details after, in the order a hand draws them. Drawn from the
 * owner-approved Humanity Mission preview (DESIGN.md §13.16 goal set).
 */
const GOALS = {
  tshirt: [
    {
      d: 'M42 22 C48 30 72 30 78 22 L102 34 L94 54 L84 50 L85 100 C68 104 52 104 35 100 L36 50 L26 54 L18 34 Z',
      weight: 3,
    },
    { d: 'M48 24 C52 34 68 34 72 24', weight: 2.5 },
    // A small heart on the chest.
    {
      d: 'M54 64 C52 58 58 55 60 60 C62 55 68 58 66 64 C64 68 60 70 60 72 C60 70 56 68 54 64',
      weight: 3,
    },
  ],
  pants: [
    { d: 'M36 18 L84 18 L90 102 L68 102 L60 52 L52 102 L30 102 Z', weight: 3 },
    { d: 'M36 28 L84 28', weight: 2.5 },
    { d: 'M60 28 L60 44', weight: 2 },
  ],
  shoes: [
    {
      d: 'M16 86 C15 70 20 58 30 52 L46 50 C52 60 62 64 74 66 C92 68 104 74 104 88 L104 92 C74 95 44 95 16 92 Z',
      weight: 3,
    },
    { d: 'M16 84 L104 84', weight: 2.5 },
    // Laces.
    { d: 'M50 58 L58 54 M56 62 L64 58 M62 64 L70 61', weight: 2.25 },
  ],
  schoolbag: [
    { d: 'M32 38 C32 26 88 26 88 38 L92 100 C70 104 50 104 28 100 Z', weight: 3 },
    { d: 'M48 30 C48 14 72 14 72 30', weight: 2.75 },
    { d: 'M42 66 L78 66 L76 90 L44 90 Z', weight: 2.5 },
    { d: 'M52 74 L68 74', weight: 2.25 },
  ],
  medicine: [
    { d: 'M22 46 L94 46 L94 98 L22 98 Z', weight: 3 },
    { d: 'M22 46 L34 32 L106 32 L94 46 M94 98 L106 84 L106 32', weight: 2.5 },
    // The cross.
    { d: 'M58 58 L58 86 M44 72 L72 72', weight: 3.5 },
  ],
} as const satisfies Record<string, readonly Stroke[]>;

export type InkGoalName = keyof typeof GOALS;

interface InkGoalProps {
  name: InkGoalName;
  tone: MarkTone;
  /** Size; the drawing fills a square box. */
  className?: string;
}

/**
 * A pen drawing of what a donation goal buys (DESIGN.md §13.16, §19-E57): the
 * art of a goal card, beside the title that names it, so it is decoration.
 *
 * Static, like `InkIcon`: five drawings animating at once would be noise. Not
 * mirrored in RTL: none of these objects has a reading direction.
 */
export function InkGoal({ name, tone, className }: InkGoalProps) {
  return (
    <svg
      data-mark='goal'
      data-goal={name}
      viewBox='0 0 120 120'
      className={cn(
        'pointer-events-none shrink-0 select-none overflow-visible',
        className,
        // Tone last: twMerge keeps the last colour, so a className cannot repaint it.
        TONE_CLASS[tone],
      )}
      {...DECORATIVE}
    >
      {GOALS[name].map(({ d, weight }) => (
        <path key={d} d={d} strokeWidth={weight} {...INK_STROKE} />
      ))}
    </svg>
  );
}
