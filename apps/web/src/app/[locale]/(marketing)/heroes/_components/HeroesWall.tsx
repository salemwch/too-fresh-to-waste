'use client';

import { CloudOff } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useMemo, useState, type ChangeEvent, type ReactNode } from 'react';

import { InkHeart, MarkerUnderline } from '@/components/handdrawn';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useScrollReveal } from '@/hooks/useScrollReveal';
import { useFormat } from '@/lib/use-format';
import { cn } from '@/lib/utils';
import type { PublicHeroWall } from '@/types/public';

import {
  HERO_VIEWS,
  MAX_CITY_CHIPS,
  NO_HEROES,
  citiesOf,
  heroesForView,
  type HeroView,
} from './hero-wall';
import { HeroCard } from './HeroCard';

/** Eight cards in the real card shape: two rows at lg, more on narrower grids. */
const SKELETON_CARDS = Array.from({ length: 8 }, (_, i) => i);

const GRID = 'grid grid-cols-2 gap-md sm:gap-lg md:grid-cols-3 lg:grid-cols-4';

/** Filled pills, as the mockup draws them: teal when chosen, a soft neutral otherwise. */
const TAB = cn(
  'inline-flex h-11 cursor-pointer items-center whitespace-nowrap rounded-full px-xl text-base font-medium transition-colors duration-150',
  'bg-muted text-primary-500 hover:bg-primary-100',
  'peer-checked:bg-primary-500 peer-checked:text-white',
  'peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-brand-cream',
);

/** The city row under "Par ville": outlined, so it reads as a step below the tabs. */
const CITY_CHIP = cn(
  'inline-flex h-11 cursor-pointer items-center gap-xs whitespace-nowrap rounded-full border px-md text-base font-medium transition-colors duration-150',
  'border-input bg-white text-primary-500 hover:border-primary-500',
  'peer-checked:border-primary-500 peer-checked:bg-primary-500 peer-checked:text-white',
  'peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-brand-cream',
);

/** A radio drawn as a pill: native radios keep arrow-key moves and one tab stop per group. */
function Choice({
  name,
  value,
  checked,
  onChange,
  look,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  look: string;
  children: ReactNode;
}) {
  return (
    <label className='relative'>
      <input
        type='radio'
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className='peer sr-only'
      />
      <span className={look}>{children}</span>
    </label>
  );
}

/**
 * "Merci à tous !" with its marker swoosh and heart, written beside the tabs
 * as in the mockup. Decoration that says nothing the page needs, so it stays
 * out of the accessibility tree.
 */
function ThanksNote({ label }: { label: string }) {
  return (
    <p
      aria-hidden='true'
      className='pointer-events-none flex select-none items-end gap-md self-end lg:self-auto'
    >
      <span className='inline-block -rotate-6 font-annotation text-2xl font-semibold text-primary-500 md:text-3xl rtl:rotate-6'>
        <MarkerUnderline tone='gold' play='reveal'>
          {label}
        </MarkerUnderline>
      </span>
      <InkHeart tone='gold' play='reveal' delay={500} className='mb-sm size-8 -rotate-12' />
    </p>
  );
}

function WallSkeleton({ label }: { label: string }) {
  return (
    <ul className={GRID} aria-busy='true' aria-label={label}>
      {SKELETON_CARDS.map(i => (
        <li key={i}>
          <div className='overflow-hidden rounded-md border border-border bg-white'>
            <Skeleton className='aspect-[8/5] rounded-none' />
            <div className='px-md pb-md pt-sm'>
              <Skeleton className='h-6 w-2/3' />
              <Skeleton className='mt-xs h-4 w-1/2' />
              <Skeleton className='mt-md h-10 w-full' />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function WallError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations('heroesWall.wall.error');
  return (
    <div className='flex flex-col items-center justify-center gap-sm py-2xl text-center'>
      <CloudOff className='size-12 text-muted-foreground' aria-hidden='true' />
      <h3 className='text-md font-semibold text-primary-500'>{t('title')}</h3>
      <p className='max-w-xs text-sm text-muted-foreground'>{t('body')}</p>
      <Button variant='outline' onClick={onRetry} className='mt-sm h-11'>
        {t('retry')}
      </Button>
    </div>
  );
}

/** "Nothing yet" (DESIGN.md §15.2): an empty print, and the way onto the wall. */
function WallEmpty({ joinId }: { joinId: string }) {
  const t = useTranslations('heroesWall.wall.empty');
  const tHero = useTranslations('heroesWall.hero');
  return (
    <div className='flex flex-col items-center gap-lg py-xl text-center'>
      <div className='w-40 -rotate-2 rounded-sm bg-white p-sm pb-md shadow-sm' aria-hidden='true'>
        <div className='flex aspect-square items-center justify-center rounded-xs border-2 border-dashed border-primary-200 bg-primary-50 p-sm'>
          <span className='font-heading text-base font-bold text-primary-500'>
            {tHero('emptyPrint')}
          </span>
        </div>
      </div>
      <div className='flex flex-col items-center gap-sm'>
        <h3 className='font-heading text-2xl font-semibold text-primary-500'>{t('title')}</h3>
        <p className='max-w-md text-base text-muted-foreground'>{t('body')}</p>
        <a
          href={`#${joinId}`}
          className='mt-sm inline-flex h-11 items-center rounded-full bg-primary-500 px-lg text-base font-medium tracking-wide text-white transition-colors duration-150 hover:bg-primary-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-brand-cream'
        >
          {t('cta')}
        </a>
      </div>
    </div>
  );
}

interface HeroesWallProps {
  data: PublicHeroWall | undefined;
  status: 'pending' | 'error' | 'success';
  onRetry: () => void;
  joinId: string;
}

/** Everyone on the wall, shown by tab over the list the server sent. */
export function HeroesWall({ data, status, onRetry, joinId }: HeroesWallProps) {
  const t = useTranslations('heroesWall.wall');
  const locale = useLocale();
  const fmt = useFormat();
  const headerRef = useScrollReveal<HTMLDivElement>();

  const [view, setView] = useState<HeroView>('all');
  const [city, setCity] = useState('');

  const heroes = data?.heroes ?? NO_HEROES;
  const cities = useMemo(() => citiesOf(heroes, locale), [heroes, locale]);
  // "By city" is offered only when someone has a known city.
  const views = useMemo(
    () => HERO_VIEWS.filter(v => v !== 'city' || cities.length > 0),
    [cities.length],
  );

  // The chosen city, or the busiest one when nothing is chosen yet or a
  // refetch dropped the choice (its only hero left the wall).
  const activeCity = cities.some(c => c.city === city) ? city : (cities[0]?.city ?? '');
  const activeView: HeroView = views.includes(view) ? view : 'all';
  const shown = useMemo(
    () => heroesForView(heroes, activeView, activeCity),
    [heroes, activeView, activeCity],
  );

  const onView = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setView(event.target.value as HeroView);
  }, []);
  const onCity = useCallback((event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setCity(event.target.value);
  }, []);

  const total = data?.total ?? 0;
  const hasHeroes = status === 'success' && heroes.length > 0;

  return (
    <section
      id='wall'
      aria-labelledby='wall-heading'
      className='bg-brand-cream px-md pb-3xl pt-lg md:px-lg md:pb-4xl lg:px-xl lg:pb-5xl'
    >
      <div className='mx-auto max-w-7xl'>
        {/* The mockup opens straight on the tabs; the heading is kept for screen readers. */}
        <h2 id='wall-heading' className='sr-only'>
          {t('title')}
        </h2>

        <div
          ref={headerRef}
          className='flex flex-col gap-lg lg:flex-row lg:items-center lg:justify-between'
        >
          {hasHeroes ? (
            <fieldset>
              <legend className='sr-only'>{t('tabsLabel')}</legend>
              <div className='flex flex-wrap gap-sm md:gap-md'>
                {views.map(option => (
                  <Choice
                    key={option}
                    name='hero-view'
                    value={option}
                    checked={activeView === option}
                    onChange={onView}
                    look={TAB}
                  >
                    {t(`views.${option}`)}
                  </Choice>
                ))}
              </div>
            </fieldset>
          ) : (
            <span />
          )}
          <ThanksNote label={t('thanks')} />
        </div>

        {hasHeroes && activeView === 'city' ? (
          cities.length > MAX_CITY_CHIPS ? (
            <label className='mt-lg flex max-w-xs flex-col gap-sm'>
              <span className='text-sm font-medium tracking-wide text-muted-foreground'>
                {t('cityLabel')}
              </span>
              <select
                value={activeCity}
                onChange={onCity}
                className='h-11 rounded-md border border-input bg-white px-md text-base text-primary-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-brand-cream'
              >
                {cities.map(option => (
                  <option key={option.city} value={option.city}>
                    {`${option.city} (${fmt.count(option.count)})`}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <fieldset className='mt-lg'>
              <legend className='sr-only'>{t('cityLabel')}</legend>
              <div className='flex flex-wrap gap-sm'>
                {cities.map(option => (
                  <Choice
                    key={option.city}
                    name='hero-city'
                    value={option.city}
                    checked={activeCity === option.city}
                    onChange={onCity}
                    look={CITY_CHIP}
                  >
                    <bdi>{option.city}</bdi>
                    <span className='tabular-nums opacity-75'>{fmt.count(option.count)}</span>
                  </Choice>
                ))}
              </div>
            </fieldset>
          )
        ) : null}

        {hasHeroes ? (
          <p className='mt-lg text-sm text-muted-foreground'>
            {t('count', { count: total })} · {t('consent')}
            {heroes.length < total
              ? ` ${t('capped', { shown: fmt.count(heroes.length), total: fmt.count(total) })}`
              : null}
          </p>
        ) : null}

        <div className='mt-lg'>
          {status === 'pending' ? <WallSkeleton label={t('loading')} /> : null}
          {status === 'error' ? <WallError onRetry={onRetry} /> : null}
          {status === 'success' && !hasHeroes ? <WallEmpty joinId={joinId} /> : null}
          {hasHeroes ? (
            <ul className={GRID}>
              {shown.map(hero => (
                <HeroCard key={hero.rank} hero={hero} />
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </section>
  );
}
