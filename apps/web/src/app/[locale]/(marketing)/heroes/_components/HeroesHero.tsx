'use client';

import { Cloud, Leaf, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { InkHeart, MARK_DURATION, MarkerUnderline } from '@/components/handdrawn';
import { Skeleton } from '@/components/ui/skeleton';
import { usePublicImpact } from '@/hooks/use-public';
import { useFormat } from '@/lib/use-format';
import { WaveEdge } from './WaveEdge';

/** The community totals, lead figure first, each with the icon the mockup gives it. */
const TOTALS = [
  { key: 'bags', Icon: Leaf },
  { key: 'carbon', Icon: Cloud },
  { key: 'people', Icon: Users },
] as const;

/** Kept on one line: the accent is one phrase, and split in two it reads as two. */
const accent = (chunks: ReactNode) => (
  <span className='whitespace-nowrap text-secondary'>{chunks}</span>
);

/** The heart signs the thank-you after the eyebrow's underline has drawn. */
const HEART_DELAY_MS = 900;

function CommunityTotals() {
  const t = useTranslations('heroesWall.hero');
  const fmt = useFormat();
  const { data, status } = usePublicImpact();

  // The totals add context, they are not the page's subject: if they fail, the
  // hero goes without them rather than showing an error of its own. A refetch
  // that fails after a success keeps its data, so that still shows.
  if (status === 'error' && !data) return null;

  const value = (key: (typeof TOTALS)[number]['key']): string | null => {
    if (!data) return null;
    if (key === 'bags') return fmt.count(data.bagsRescued);
    if (key === 'carbon')
      return t('stats.carbonValue', { value: fmt.impact('co2Kg', data.carbonAvoidedKg) });
    return fmt.count(data.people);
  };

  return (
    <dl
      aria-label={t('statsLabel')}
      aria-busy={status === 'pending'}
      className='grid grid-cols-3 gap-sm'
    >
      {TOTALS.map(({ key, Icon }) => {
        const figure = value(key);
        return (
          <div
            key={key}
            className='flex flex-col items-center rounded-xl border border-white/10 bg-white/5 px-xs py-lg text-center'
          >
            <dt className='order-2 mt-xxs text-sm leading-tight text-white/80'>
              {t(`stats.${key}`)}
            </dt>
            <dd className='order-1 flex flex-col items-center'>
              <Icon className='size-8 text-white' strokeWidth={1.5} aria-hidden='true' />
              {figure === null ? (
                <Skeleton className='mt-sm h-7 w-16 bg-white/10' />
              ) : (
                <span className='mt-sm text-xl font-bold tabular-nums text-white xl:text-2xl'>
                  {figure}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * The teal opening of the wall, as the owner's mockup lays it out: who these
 * people are and what the whole community has rescued so far, closing on a
 * soft curve into the wall. The mockup's hero photo was removed at the owner's
 * request (2026-10-15).
 */
export function HeroesHero() {
  const t = useTranslations('heroesWall.hero');

  return (
    <section
      aria-labelledby='heroes-heading'
      className='relative overflow-hidden bg-primary-500 px-md pb-6xl pt-28 md:px-lg lg:px-xl lg:pt-32'
    >
      <div className='relative mx-auto grid max-w-7xl items-center gap-2xl lg:grid-cols-12 lg:gap-xl'>
        <div className='lg:col-span-7'>
          <p className='inline-block origin-bottom-left -rotate-3 font-annotation text-2xl font-semibold text-white md:text-3xl rtl:origin-bottom-right rtl:rotate-3'>
            <MarkerUnderline tone='gold' play='load' duration={MARK_DURATION.slowest}>
              {t('eyebrow')}
            </MarkerUnderline>
          </p>
          <h1
            id='heroes-heading'
            className='mt-md font-heading text-4xl font-bold tracking-tight text-white sm:text-5xl xl:text-6xl'
          >
            {t.rich('title', { accent })}
          </h1>
          <p className='mt-lg max-w-md text-md leading-relaxed text-white/90 md:text-lg'>
            {t('lede')}
            <InkHeart
              tone='gold'
              play='load'
              delay={HEART_DELAY_MS}
              className='ms-sm inline-block size-10 -rotate-12 align-middle'
            />
          </p>
        </div>

        <div className='lg:col-span-5'>
          <CommunityTotals />
        </div>
      </div>

      <WaveEdge className='text-brand-cream' />
    </section>
  );
}
