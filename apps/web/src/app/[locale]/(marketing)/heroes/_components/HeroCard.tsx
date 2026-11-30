'use client';

import { Cloud, Leaf, MapPin } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { memo } from 'react';

import { useFormat } from '@/lib/use-format';
import { cn } from '@/lib/utils';
import type { PublicHero } from '@/types/public';

import { PhotoOrInitial } from '@/components/photo/PhotoOrInitial';
import { initialOf } from '@/lib/photo';

import { rankBadgeTone } from './hero-wall';

const CARD_SIZES = '(min-width: 1024px) 18rem, (min-width: 768px) 30vw, 45vw';

/**
 * Each fill with a dark-or-white ink that passes: `primary-900` on the brand
 * gold measures 8.21, white on teal 10.63. White on this gold would be 2.42.
 */
const BADGE_TONE = {
  gold: 'bg-secondary text-primary-900',
  teal: 'bg-primary-500 text-white',
} as const;

interface HeroCardProps {
  hero: PublicHero;
}

/**
 * One hero on the wall (DESIGN.md §13.15): their photo across the top with
 * their rank on it, then name, city, and the two figures with their icons.
 * Not interactive, so it takes no hover lift (§7.1).
 */
export const HeroCard = memo(function HeroCard({ hero }: HeroCardProps) {
  const t = useTranslations('heroesWall.card');
  const locale = useLocale();
  const fmt = useFormat();

  return (
    <li className='sr-up'>
      <article className='flex h-full flex-col overflow-hidden rounded-md border border-border bg-white shadow-xs'>
        <div className='relative'>
          <PhotoOrInitial
            photoUrl={hero.photoUrl}
            initial={initialOf(hero.displayName, locale)}
            sizes={CARD_SIZES}
            className='aspect-[8/5] rounded-none'
            initialClassName='text-7xl'
          />
          <span
            className={cn(
              'absolute start-sm top-sm inline-flex h-8 min-w-11 items-center justify-center rounded px-sm text-lg font-bold tabular-nums',
              BADGE_TONE[rankBadgeTone(hero.rank)],
            )}
          >
            <span aria-hidden='true'>#{hero.rank}</span>
            <span className='sr-only'>{t('rank', { rank: hero.rank })}</span>
          </span>
        </div>

        <div className='flex flex-1 flex-col px-md pb-md pt-sm'>
          {/*
           * <bdi>: a Latin name on an Arabic page keeps its full stop at its end,
           * while the heading itself still aligns with the page's direction.
           */}
          <h3 className='text-lg font-bold text-primary-500 break-words'>
            <bdi>{hero.displayName}</bdi>
          </h3>
          {hero.city ? (
            <p className='mt-xxs flex items-center gap-xs text-sm text-muted-foreground'>
              <MapPin className='size-4 shrink-0 fill-primary-500 text-white' aria-hidden='true' />
              <bdi className='truncate'>{hero.city}</bdi>
            </p>
          ) : null}

          {/* Side by side while they fit, each label on one line; the second wraps under on narrow cards. */}
          <dl className='mt-md flex flex-wrap justify-between gap-x-md gap-y-sm'>
            <div className='flex items-start gap-sm'>
              <Leaf
                className='mt-xxs size-5 shrink-0 text-primary-500'
                strokeWidth={1.75}
                aria-hidden='true'
              />
              <div className='flex flex-col'>
                <dt className='order-2 whitespace-nowrap text-sm leading-tight text-muted-foreground'>
                  {t('bagsLabel', { count: hero.bagsSaved })}
                </dt>
                <dd className='order-1 text-md font-bold tabular-nums text-primary-500'>
                  {fmt.count(hero.bagsSaved)}
                </dd>
              </div>
            </div>
            <div className='flex items-start gap-sm'>
              <Cloud
                className='mt-xxs size-5 shrink-0 text-primary-500'
                strokeWidth={1.75}
                aria-hidden='true'
              />
              <div className='flex flex-col'>
                <dt className='order-2 whitespace-nowrap text-sm leading-tight text-muted-foreground'>
                  {t('carbonLabel')}
                </dt>
                <dd className='order-1 text-md font-bold tabular-nums text-primary-500'>
                  {t('carbonValue', { kg: fmt.impact('co2Kg', hero.carbonAvoidedKg) })}
                </dd>
              </div>
            </div>
          </dl>
        </div>
      </article>
    </li>
  );
});
