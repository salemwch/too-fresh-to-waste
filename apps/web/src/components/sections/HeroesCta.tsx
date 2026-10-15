'use client';

import { useTranslations } from 'next-intl';

import { HandNote, MarkerUnderline } from '@/components/handdrawn';
import { Link, usePathname } from '@/i18n/routing';

import { StoreButtons } from './StoreButtons';

/** Where "Heroes" leads: the public Heroes Wall. */
const HEROES_WALL_HREF = '/heroes';

/**
 * "Join local heroes", in place of the newsletter signup in the marketing
 * layout. A hand-drawn note points at "Heroes", which links to the heroes
 * page.
 *
 * Not drawn on the wall itself, where it would only link to the page the
 * visitor is on; the wall ends with its own "get on the wall" section.
 */
export default function HeroesCta() {
  const t = useTranslations('heroesCta');
  const pathname = usePathname();
  const annotation = t('annotation');

  if (pathname === HEROES_WALL_HREF) return null;

  return (
    <section
      className='w-full bg-brand-cream px-lg sm:px-4xl lg:px-3xl text-center py-3xl sm:py-4xl lg:py-5xl flex flex-col items-center'
      aria-labelledby='heroes-cta-heading'
    >
      {/* Phones: the note sits above the heading, in flow, so it never overflows. */}
      <div className='mb-xs sm:hidden flex justify-center'>
        <HandNote label={annotation} tone='green' arrow='down' />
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
                className='group/heroes inline-block font-bold text-brand-green rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2'
              >
                <MarkerUnderline
                  tone='green'
                  inkClassName='transition-opacity group-hover/heroes:opacity-70 motion-reduce:transition-none'
                >
                  {chunks}
                </MarkerUnderline>
              </Link>
              {/* sm and up: pinned above the word, outside the heading's flow. */}
              <span className='absolute bottom-full start-1/2 mb-xxs hidden sm:block text-start'>
                <HandNote label={annotation} tone='green' arrow='curve' />
              </span>
            </span>
          ),
        })}
      </h2>

      <p className='max-w-2xl mt-md text-md sm:text-lg leading-relaxed text-slate-600'>
        {t('subtitle')}
      </p>

      {/*
        The subtitle invites the reader to discover meals; the stores are where
        that happens, so the block ends on them (owner request 2026-10-15).
      */}
      <StoreButtons className='mt-2xl w-full sm:w-auto' />
    </section>
  );
}
