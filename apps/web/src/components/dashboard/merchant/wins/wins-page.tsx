'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { LocationSwitcher } from '@/components/dashboard/organization/location-switcher';
import { useMerchantWins, type WinsPeriod } from '@/hooks/use-merchant-wins';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy } from '@/lib/use-failure-copy';

import { WinsCommunity } from './wins-community';
import { WinsHero } from './wins-hero';
import { WinsMilestones } from './wins-milestones';
import { WinsTiles } from './wins-tiles';

const PERIODS: readonly WinsPeriod[] = ['month', 'all'];

/**
 * "My wins": what selling surplus brings the merchant, every figure true
 * (`.claude/work/merchant-wins-page.md`). Open to every merchant, no ProGate.
 */
export function WinsPage() {
  const t = useTranslations('dashboard.merchantWins');
  const [period, setPeriod] = useState<WinsPeriod>('month');
  const wins = useMerchantWins(period);
  const failureCopy = useFailureCopy();
  const winsFailure = !wins.isLoading && !wins.data ? failureCopy(wins.error, t('error')) : null;

  return (
    <div className='space-y-lg'>
      <div className='flex flex-wrap items-start justify-between gap-lg'>
        <div>
          <h1 className='font-heading text-3xl text-primary-500 md:text-4xl'>{t('title')}</h1>
          <p className='mt-sm max-w-xl text-sm text-primary-500/65'>{t('subtitle')}</p>
        </div>
        <div className='flex flex-wrap items-center gap-md'>
          <LocationSwitcher />
          <div
            role='group'
            aria-label={t('periods.label')}
            className='inline-flex gap-xs rounded-full bg-primary-500/[0.06] p-xxs'
          >
            {PERIODS.map(value => (
              <button
                key={value}
                type='button'
                aria-pressed={period === value}
                onClick={() => setPeriod(value)}
                className={`min-h-11 rounded-full px-md text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  period === value
                    ? 'bg-primary-500 text-white'
                    : 'text-primary-500/70 hover:text-primary-500'
                }`}
              >
                {t(`periods.${value}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {wins.isLoading ? (
        <div data-testid='wins-skeleton' className='space-y-lg' aria-hidden='true'>
          <div className='glass h-[180px] animate-pulse rounded-2xl bg-white/30 shadow-soft' />
          <div className='grid grid-cols-1 gap-lg md:grid-cols-3'>
            <div className='glass h-[140px] animate-pulse rounded-2xl bg-white/30 shadow-soft' />
            <div className='glass h-[140px] animate-pulse rounded-2xl bg-white/30 shadow-soft' />
            <div className='glass h-[140px] animate-pulse rounded-2xl bg-white/30 shadow-soft' />
          </div>
        </div>
      ) : !wins.data ? (
        // Checked by presence of data, not isError: a failed background
        // refetch keeps the figures already on screen.
        <div data-testid='wins-error' className='glass rounded-2xl shadow-soft p-lg'>
          <p className='text-sm text-primary-500/65'>{winsFailure?.message ?? t('error')}</p>
          <FailureReference reference={winsFailure?.reference ?? null} />
          <button
            type='button'
            onClick={() => void wins.refetch()}
            className='mt-md min-h-11 rounded-full bg-primary-500 px-lg text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          >
            {t('retry')}
          </button>
        </div>
      ) : (
        <>
          <WinsHero data={wins.data} period={period} />
          {wins.data.orders > 0 && <WinsTiles data={wins.data} period={period} />}
          <WinsMilestones milestones={wins.data.milestones} />
          <WinsCommunity fund={wins.data.fund} />
        </>
      )}
    </div>
  );
}
