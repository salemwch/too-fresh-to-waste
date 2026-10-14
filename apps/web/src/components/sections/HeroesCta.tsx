import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';

import type { ReactNode } from 'react';

/**
 * Where "Heroes" and the annotation lead. The partners page until the public
 * Heroes Wall exists; then this becomes its route.
 */
const HEROES_WALL_HREF = '/partners';

/** A thin pen line: the note's arrow, like ink rather than marker. */
const PEN_STROKE = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/**
 * From under the note, curving down to the word at its start side. One
 * continuous pen line with a slight wobble, and an open head whose two arms
 * differ a little, as a hand draws it.
 */
function CurvedArrow() {
  return (
    <svg
      viewBox='0 0 84 60'
      className='h-14 w-20 rtl:-scale-x-100'
      aria-hidden='true'
      focusable='false'
    >
      <path d='M74 3 C66 9 52 11 41 19 C30 27 27 38 17 50' {...PEN_STROKE} />
      <path
        d='M17 50 C17.5 45 17.2 41.5 15.6 38.4 M17 50 C21.5 48.6 25 48.4 28.6 49.4'
        {...PEN_STROKE}
      />
    </svg>
  );
}

/**
 * A marker swipe under the word: a filled brush shape, heavier in the middle
 * and tapering at both ends with a slight lift at the end, the way a chisel
 * marker leaves it. Not a uniform line, which reads as a CSS underline.
 */
function BrushUnderline() {
  return (
    <svg
      viewBox='0 0 200 20'
      preserveAspectRatio='none'
      className='pointer-events-none absolute -bottom-xxs start-0 h-3 w-full rtl:-scale-x-100'
      aria-hidden='true'
      focusable='false'
    >
      <path
        d='M4 11.5 C40 6.8 92 5.2 140 5.4 C164 5.5 182 4.4 195.6 2.2 C199.6 1.6 200.4 6.4 196.8 8 C176 13.2 136 14 98 14.8 C66 15.5 34 17 10.4 19.2 C3.2 19.8 0 13.2 4 11.5 Z'
        fill='currentColor'
      />
    </svg>
  );
}

/** A short pen arrow straight down, for the stacked phone layout. */
function DownArrow() {
  return (
    <svg viewBox='0 0 40 48' className='h-12 w-10' aria-hidden='true' focusable='false'>
      <path d='M22 3 C15 13 27 25 20 43' {...PEN_STROKE} />
      <path
        d='M20 43 C18.6 39.2 16.6 36.6 13.8 35 M20 43 C22.6 40 25.2 38.4 28.4 37.8'
        {...PEN_STROKE}
      />
    </svg>
  );
}

/**
 * The annotation repeats the link for pointer users only: the word itself is
 * the focusable link, so this one stays out of the tab order and the
 * accessibility tree (DESIGN.md §13.13).
 */
function Annotation({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Link
      href={HEROES_WALL_HREF}
      aria-hidden='true'
      tabIndex={-1}
      className='group flex flex-col text-brand-green'
    >
      <span className='font-annotation text-2xl md:text-3xl font-semibold leading-none whitespace-nowrap -rotate-3 rtl:rotate-3 group-hover:underline'>
        {label}
      </span>
      {children}
    </Link>
  );
}

/**
 * "Join local heroes", in place of the newsletter signup in the marketing
 * layout. A hand-drawn note points at "Heroes", which links to the heroes
 * page.
 */
export default function HeroesCta() {
  const t = useTranslations('heroesCta');
  const annotation = t('annotation');

  return (
    <section
      className='w-full bg-brand-cream px-lg sm:px-4xl lg:px-3xl text-center py-3xl sm:py-4xl lg:py-5xl flex flex-col items-center'
      aria-labelledby='heroes-cta-heading'
    >
      {/* Phones: the note sits above the heading, in flow, so it never overflows. */}
      <div className='mb-xs sm:hidden flex justify-center'>
        <Annotation label={annotation}>
          <span className='flex justify-center'>
            <DownArrow />
          </span>
        </Annotation>
      </div>

      <h2
        id='heroes-cta-heading'
        className='max-w-3xl font-heading text-3xl md:text-4xl font-semibold tracking-tight text-primary-500 sm:mt-4xl'
      >
        {t.rich('heading', {
          heroes: chunks => (
            <span className='relative inline-block'>
              <Link
                href={HEROES_WALL_HREF}
                className='group/heroes relative inline-block font-bold text-brand-green rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
              >
                {chunks}
                <span className='transition-opacity group-hover/heroes:opacity-70 motion-reduce:transition-none'>
                  <BrushUnderline />
                </span>
              </Link>
              {/* sm and up: pinned above the word, outside the heading's flow. */}
              <span className='absolute bottom-full start-1/2 mb-xxs hidden sm:block text-start'>
                <Annotation label={annotation}>
                  <CurvedArrow />
                </Annotation>
              </span>
            </span>
          ),
        })}
      </h2>

      <p className='max-w-2xl mt-md text-md sm:text-lg leading-relaxed text-slate-600'>
        {t('subtitle')}
      </p>
    </section>
  );
}
