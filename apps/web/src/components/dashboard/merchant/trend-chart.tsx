'use client';

import { useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';

import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy } from '@/lib/use-failure-copy';
import type { MerchantSalesChart } from '@/types/payments';

import { ChartLoadBoundary } from '../chart-load-boundary';

import type { ChartPoint } from './trend-chart-plot';

/**
 * recharts is ~197 KB, so the plot is its own chunk: the card, its title and
 * the empty state render at once, and the plot fills the same fixed-height box
 * when the chunk arrives (no layout shift). `ssr: false` because the plot
 * measures its container, and these pages render behind the auth guard anyway.
 */
const TrendChartPlot = dynamic(() => import('./trend-chart-plot'), {
  ssr: false,
  loading: () => <div className='h-full w-full rounded-xl animate-pulse bg-white/30' />,
});

type ChartSlot = MerchantSalesChart['slots'][number];
type Granularity = MerchantSalesChart['granularity'];

interface TrendChartProps {
  slots: ChartSlot[];
  granularity: Granularity;
  locale: string;
}

/** Reduce seed for an empty chart - never mutated, so it is a stable identity. */
const EMPTY_POINT: ChartPoint = Object.freeze({ label: '', earned: 0, bags: 0 });

/** X-axis label for one slot, in the merchant's own timezone regardless of the browser's. */
function formatSlotLabel(locale: string, start: string, granularity: Granularity): string {
  const options: Intl.DateTimeFormatOptions =
    granularity === 'hour'
      ? // `hourCycle: 'h23'` is required: 'en' defaults `hour: '2-digit'` to
        // 12-hour ("12 AM"), not the 24-hour "00" an hourly slot needs.
        { hour: '2-digit', hourCycle: 'h23' }
      : granularity === 'day'
        ? { day: 'numeric', month: 'short' }
        : { month: 'short', year: '2-digit' };
  return new Intl.DateTimeFormat(locale, { timeZone: 'Africa/Tunis', ...options }).format(
    new Date(start),
  );
}

export function TrendChart({ slots, granularity, locale }: TrendChartProps) {
  const t = useTranslations('dashboard.trendChart');
  const tDashboard = useTranslations('dashboard');
  const tCommon = useTranslations('common');

  // Arabic reads right-to-left; Recharts does not mirror the x-axis on its
  // own, so the slots are reversed for `ar` alone - earliest slot still
  // reads first for the direction the locale is read in.
  const orderedSlots = useMemo(
    () => (locale === 'ar' ? [...slots].reverse() : slots),
    [slots, locale],
  );

  const chartData = useMemo<ChartPoint[]>(
    () =>
      orderedSlots.map(slot => ({
        label: formatSlotLabel(locale, slot.start, granularity),
        earned: slot.earned,
        bags: slot.bags,
      })),
    [orderedSlots, granularity, locale],
  );

  // `salesSlots` (backend) always returns at least one slot, so
  // `chartData.length === 0` can never actually happen - the real "nothing to
  // show" signal is every slot sitting at zero.
  const isEmpty = chartData.every(point => point.earned === 0 && point.bags === 0);

  const peak = useMemo(
    () =>
      chartData.reduce((max, d) => (d.earned > max.earned ? d : max), chartData[0] ?? EMPTY_POINT),
    [chartData],
  );

  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <div className='flex items-start justify-between mb-[24px] flex-wrap gap-md'>
        <div>
          <div className='text-xs uppercase tracking-wider text-primary-500/60 mb-xs'>
            {t('subtitle')}
          </div>
          <h3 className='font-display text-2xl text-primary-500'>{t('title')}</h3>
        </div>
      </div>

      {isEmpty ? (
        <div className='h-64 flex items-center justify-center text-primary-500/40 text-sm'>
          {t('noData')}
        </div>
      ) : (
        <div className='h-64 -ms-sm'>
          <ChartLoadBoundary message={tDashboard('chartLoadFailed')} retryLabel={tCommon('retry')}>
            <TrendChartPlot chartData={chartData} peak={peak} locale={locale} />
          </ChartLoadBoundary>
        </div>
      )}
    </div>
  );
}

export function TrendChartSkeleton() {
  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft h-[360px] animate-pulse bg-white/30' />
  );
}

/**
 * A failed `useSalesChart` - distinct from `noData`, which is a legitimately
 * empty period. `error` is the query's: its reason and reference are shown.
 */
export function TrendChartError({ error }: { error: unknown }) {
  const t = useTranslations('dashboard.trendChart');
  const { message, reference } = useFailureCopy()(error, t('error'));
  return (
    <div
      data-testid='trend-chart-error'
      className='glass rounded-2xl p-[24px] shadow-soft h-[360px] flex flex-col items-center justify-center gap-xxs text-center'
    >
      <p className='text-sm text-primary-500/65'>{message}</p>
      <FailureReference reference={reference} />
    </div>
  );
}
