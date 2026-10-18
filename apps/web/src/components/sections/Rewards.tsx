'use client';

import { useTranslations } from 'next-intl';

import { HandNote, InkJar, MarkerUnderline } from '@/components/handdrawn';
import { usePublicSeason } from '@/hooks/use-public';
import { useScrollReveal } from '@/hooks/useScrollReveal';

/**
 * The target a season carries unless the server says otherwise
 * (`DEFAULT_SEASON_BAG_TARGET` in the backend). The jar's gold line states the
 * rule, so it is drawn even before, or without, a live season.
 */
const DEFAULT_TARGET = 30000;

/**
 * Above this level the top rows of bags reach the band the goal label sits in,
 * so the label steps aside; the gold line and the caption still say it.
 */
const LABEL_ROOM = 0.85;

const PRIZES = ['hotel', 'scooter', 'gym', 'phone', 'clothes'] as const;

/** The five prizes, drawn as pen doodles in a gold sticker each. Decorative. */
const PRIZE_DOODLES: Record<(typeof PRIZES)[number], string> = {
  hotel:
    'M6 28 V14 M6 22 H34 V28 M6 26 H34 M12 20 C12 17 16 17 16 20 M20 22 V18 C24 16 30 17 34 20 V22',
  scooter:
    'M10 30 m-4 0 a4 4 0 1 0 8 0 a4 4 0 1 0 -8 0 M30 30 m-4 0 a4 4 0 1 0 8 0 a4 4 0 1 0 -8 0 M10 30 H26 L22 10 H27 M22 10 H18',
  gym: 'M8 14 V26 M12 11 V29 M12 20 H28 M28 11 V29 M32 14 V26',
  phone:
    'M13 5 H27 C28.6 5 30 6.4 30 8 V32 C30 33.6 28.6 35 27 35 H13 C11.4 35 10 33.6 10 32 V8 C10 6.4 11.4 5 13 5 Z M18 30 H22',
  clothes: 'M14 6 C16 9 24 9 26 6 L35 11 L31 18 L28 16 V34 H12 V16 L9 18 L5 11 Z',
};

/** A sticker's tilt, so the five read as stuck on by hand. */
const TILTS = ['-rotate-6', 'rotate-3', '-rotate-2', 'rotate-6', '-rotate-6'] as const;

/**
 * "Every bag you rescue earns points", under the three steps: one jar the
 * whole community fills, with the season's target ruled across it in gold
 * (owner's pick of three concepts, 2026-10-15; DESIGN.md §19-E37).
 *
 * The level is the live season (`GET /public/season`): the field the app reads,
 * at most five minutes behind it (the server's cache). Between seasons, while loading, or if the request fails, the jar is
 * drawn empty with its rule and no figure, so it never claims progress it
 * does not have.
 *
 * It used to be the last panel of Section 4's horizontal track, reached only
 * by scrolling the pin to its end. White, between the teal steps above and the
 * cream FAQ below, so neither edge disappears.
 */
export default function Rewards() {
  const t = useTranslations('rewards');
  const sectionRef = useScrollReveal<HTMLElement>();
  const { data: season } = usePublicSeason();

  const target = season?.target ?? DEFAULT_TARGET;
  const level = season ? season.rescued / season.target : 0;

  return (
    <section
      ref={sectionRef}
      id='rewards'
      aria-labelledby='rewards-heading'
      className='bg-white px-lg py-4xl md:py-6xl'
    >
      <div className='mx-auto max-w-6xl'>
        <div className='sr-up mx-auto flex max-w-3xl flex-col items-center gap-md text-center'>
          <p className='text-xs font-bold uppercase tracking-[0.22em] text-brand-green'>
            {t('eyebrow')}
          </p>
          <h2
            id='rewards-heading'
            className='font-heading text-3xl font-bold leading-tight text-primary-500 md:text-5xl'
          >
            {t.rich('title', {
              underlined: chunks => (
                <MarkerUnderline tone='green' play='reveal' delay={500}>
                  {chunks}
                </MarkerUnderline>
              ),
            })}
          </h2>
          <p className='max-w-xl text-base leading-relaxed text-primary-500/75 md:text-lg'>
            {t('description', { target })}
          </p>
        </div>

        <div className='mt-4xl grid items-center gap-2xl lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)_minmax(0,1fr)] lg:gap-2xl'>
          {/* The jar first on phones: it is the picture the copy explains. */}
          <figure className='sr-up order-first mx-auto w-full max-w-xs lg:order-none lg:col-start-2 lg:row-start-1'>
            <div className='relative'>
              <InkJar level={level} className='h-auto w-full' />
              {/* In the empty band between the gold line and the bags, while there is one. */}
              {level < LABEL_ROOM ? (
                <span
                  aria-hidden='true'
                  className='absolute start-1/2 top-[35.5%] -translate-x-1/2 -rotate-3 whitespace-nowrap font-annotation text-xl font-bold text-brand-green rtl:translate-x-1/2 rtl:rotate-3 rtl:text-base md:text-2xl rtl:md:text-lg'
                >
                  ↑ {t('jar.goal', { target })}
                </span>
              ) : null}
            </div>
            <figcaption className='mt-sm text-center'>
              {season ? (
                <>
                  <span className='font-annotation text-2xl font-bold text-brand-green'>
                    {season.goalMet
                      ? t('jar.goalMet')
                      : t('jar.progress', { count: season.rescued })}
                  </span>
                  <span className='sr-only'>
                    {t('jar.label', { count: season.rescued, target })}
                  </span>
                </>
              ) : null}
            </figcaption>
          </figure>

          <div className='flex flex-col gap-2xl lg:col-start-1 lg:row-start-1 lg:text-end'>
            <SideItem
              id='points'
              note={t('points.note')}
              arrow='ahead'
              label={t('points.label')}
              body={t('points.body')}
              delay={0.6}
            />
            <SideItem
              id='families'
              note={t('families.note')}
              label={t('families.label')}
              body={t('families.body')}
              delay={0.9}
            />
          </div>

          <div className='flex flex-col gap-md lg:col-start-3 lg:row-start-1'>
            <SideItem
              id='prize'
              note={t('prize.note')}
              arrow='back'
              label={t('prize.label')}
              body={t('prize.body')}
              delay={1.2}
            />
            <ul className='grid grid-cols-5 gap-sm' aria-label={t('prizes.label')}>
              {PRIZES.map((prize, i) => (
                <li key={prize} className='flex flex-col items-center gap-xs text-center'>
                  <span
                    aria-hidden='true'
                    className={`grid aspect-square w-full max-w-16 place-items-center rounded-full border-2 border-secondary bg-white shadow-md ${TILTS[i] ?? ''}`}
                  >
                    <svg viewBox='0 0 40 40' className='size-3/5 text-primary-500'>
                      <path
                        d={PRIZE_DOODLES[prize]}
                        fill='none'
                        stroke='currentColor'
                        strokeWidth={2.2}
                        strokeLinecap='round'
                        strokeLinejoin='round'
                      />
                    </svg>
                  </span>
                  <span className='text-xs text-primary-500/75'>{t(`prizes.${prize}`)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

interface SideItemProps {
  id: 'points' | 'families' | 'prize';
  note: string;
  /** The arrow toward the jar, beside it from `lg`; none on the item under the first. */
  arrow?: 'ahead' | 'back';
  label: string;
  body: string;
  /** Scroll-reveal delay, in seconds. */
  delay: number;
}

/**
 * One of the three ideas beside the jar: a handwritten note, then the plain
 * label and body that say the same thing for anyone the note does not reach.
 */
function SideItem({ id, note, arrow, label, body, delay }: SideItemProps) {
  return (
    <div
      data-reward={id}
      className='sr-up flex flex-col gap-xs'
      style={{ '--sr-delay': `${delay}s` } as React.CSSProperties}
    >
      {arrow ? (
        <>
          {/* From lg the note points at the jar beside it. */}
          <HandNote
            label={note}
            tone='green'
            arrow={arrow}
            className={`hidden lg:flex ${arrow === 'ahead' ? 'lg:justify-end' : ''}`}
          />
          {/* Below lg the jar sits above, so the arrow would point at nothing. */}
          <span
            aria-hidden='true'
            className='font-annotation text-xl font-bold leading-none text-brand-green sm:text-2xl lg:hidden'
          >
            {note}
          </span>
        </>
      ) : (
        <span
          aria-hidden='true'
          className='font-annotation text-xl font-bold leading-none text-brand-green sm:text-2xl md:text-3xl'
        >
          {note}
        </span>
      )}
      <h3 className='font-heading text-lg font-bold text-primary-500'>{label}</h3>
      <p className='text-sm leading-relaxed text-primary-500/75 md:text-base'>{body}</p>
    </div>
  );
}
