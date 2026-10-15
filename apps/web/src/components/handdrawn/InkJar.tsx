import { cn } from '@/lib/utils';

import { DECORATIVE, INK_STROKE } from './shared';

/** The jar's inside, which the bags fill and the clip keeps them within. */
const INSIDE =
  'M70 92 C62 120 48 150 48 200 L48 344 C48 368 64 380 92 380 L228 380 C256 380 272 368 272 344 L272 200 C272 150 258 120 250 92 Z';

/** Where the gold line is drawn: the season's target. */
const FULL_Y = 130;
/** The jar's floor: an empty season. */
const EMPTY_Y = 380;

/**
 * Rows of little bags, bottom up, each a little crooked. Drawn for a full jar;
 * the group slides down by however much of the season is still to save.
 */
const BAGS: ReadonlyArray<readonly [number, number, number]> = [
  [84, 360, -8],
  [126, 364, 6],
  [168, 360, -4],
  [212, 364, 10],
  [250, 358, -12],
  [70, 324, 12],
  [108, 326, -6],
  [150, 322, 8],
  [192, 326, -10],
  [234, 322, 4],
  [88, 288, -12],
  [130, 290, 4],
  [172, 286, -6],
  [214, 290, 12],
  [252, 286, -4],
  [72, 252, 6],
  [112, 254, -10],
  [154, 250, 2],
  [196, 254, -8],
  [238, 250, 10],
  [96, 218, -4],
  [140, 214, 10],
  [186, 218, -12],
  [228, 214, 6],
  [80, 182, 8],
  [122, 180, -6],
  [164, 184, 4],
  [206, 180, -10],
  [246, 184, 6],
  [100, 148, -6],
  [146, 146, 8],
  [190, 150, -4],
  [232, 146, 10],
];

interface InkJarProps {
  /** How full the season is, from 0 (empty) to 1 (the target); clamped. */
  level: number;
  /** Size and position. */
  className?: string;
}

/**
 * A pen-drawn jar the whole community fills with bags, with the season's
 * target ruled across it in gold: the homepage's Points and prizes section
 * (DESIGN.md §19-E37). Ink for a light ground only.
 *
 * The bags rise to `level` when the real figure arrives, over `slower`
 * (500ms: §13.14 keeps `slowest` for a hero mark) with `decelerate`, and jump
 * there under reduced motion. Static SVG otherwise, so it
 * renders on the server like every other mark. Not mirrored in RTL: a jar has
 * no reading direction.
 */
export function InkJar({ level, className }: InkJarProps) {
  const filled = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  const drop = (1 - filled) * (EMPTY_Y - FULL_Y);

  return (
    <svg
      data-mark='jar'
      viewBox='0 0 320 400'
      className={cn('pointer-events-none select-none overflow-visible', className)}
      {...DECORATIVE}
    >
      <defs>
        <clipPath id='ink-jar-inside'>
          <path d={INSIDE} />
        </clipPath>
      </defs>

      <g clipPath='url(#ink-jar-inside)'>
        <g
          data-jar-fill=''
          className='transition-transform duration-500 ease-[cubic-bezier(0,0,0.2,1)] motion-reduce:transition-none'
          style={{ transform: `translateY(${drop}px)` }}
        >
          <path
            className='fill-brand-green/10'
            d='M40 128 C90 118 130 136 170 128 C210 120 250 134 290 126 L290 400 L40 400 Z'
          />
          {BAGS.map(([x, y, turn]) => (
            <g
              key={`${x}-${y}`}
              transform={`translate(${x} ${y}) rotate(${turn})`}
              className='text-primary-500'
            >
              <path
                className='fill-white'
                d='M-14 -8 L14 -9 L16 14 C6 16 -6 16 -16 14 Z'
                stroke='currentColor'
                strokeWidth={2.2}
                strokeLinejoin='round'
              />
              <path d='M-6 -8 C-7 -16 7 -16 6 -9' strokeWidth={2.2} {...INK_STROKE} />
              <path d='M-5 3 C-2 6 2 6 5 3' strokeWidth={2} {...INK_STROKE} />
            </g>
          ))}
        </g>
      </g>

      {/* The jar, in pen: body, lid, the lid's rim, and a glint on the glass. */}
      <g className='text-primary-500'>
        <path
          d='M70 92 C62 120 48 150 48 200 L48 344 C48 368 64 380 92 380 L228 380 C256 380 272 368 272 344 L272 200 C272 150 258 120 250 92'
          strokeWidth={3}
          {...INK_STROKE}
        />
        <path
          d='M62 60 C120 52 200 52 258 60 L256 92 C200 98 120 98 64 92 Z'
          strokeWidth={3}
          {...INK_STROKE}
        />
        <path d='M74 74 C120 70 200 70 246 74' strokeWidth={2} {...INK_STROKE} />
        <path d='M66 150 C64 170 63 186 63 200' strokeWidth={2.2} opacity={0.55} {...INK_STROKE} />
      </g>

      {/* The season's target, ruled across in gold marker. */}
      <path
        className='text-secondary'
        d='M36 132 C110 126 210 128 286 130'
        strokeWidth={4}
        {...INK_STROKE}
      />
    </svg>
  );
}
