'use client';

import { useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { TrendingDown, TrendingUp } from 'lucide-react';

import { Skeleton } from '@foodwaste/ui';
import { cn } from '@/lib/utils';

import { ChartLoadBoundary } from '../chart-load-boundary';

/**
 * recharts is ~197 KB, so the plot is its own chunk: the card, its title, the
 * delta and the empty state render at once, and the plot fills the same
 * fixed-height box when the chunk arrives (no layout shift). `ssr: false`
 * because the plot measures its container; the admin area renders behind the
 * auth guard anyway.
 */
const AdminTrendChartPlot = dynamic(() => import('./admin-trend-chart-plot'), {
  ssr: false,
  loading: () => <Skeleton className='h-full w-full' />,
});

export interface TrendPoint {
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  orders: number;
  revenue: number;
}

export type Series = 'revenue' | 'orders';

interface AdminTrendChartProps {
  data: TrendPoint[];
  series: Series;
  title: string;
  isLoading?: boolean;
  emptyLabel: string;
}

/**
 * Platform trend over the selected period.
 *
 * ## Why this exists
 *
 * The admin area had no chart of any kind. Every figure was a single number,
 * which can say "what is it now" but never "is it getting better or worse" -
 * and the second question is the one that changes what an admin does.
 *
 * The series is `orders.orderTrends[]`, which `PlatformAnalytics` has always
 * returned and the dashboard discarded. No new endpoint, no new query.
 *
 * ## Reading the numbers honestly
 *
 * The delta compares the **last point to the first**, and is labelled with the
 * period rather than a hardcoded "vs last week" - the old KPI chips said "vs
 * last week" even when Year was selected, and one of them had `direction: 'up'`
 * hardcoded so it could never show a decline.
 *
 * Fewer than two points cannot describe a trend, so the delta is suppressed
 * rather than shown as 0%.
 */
export function AdminTrendChart({
  data,
  series,
  title,
  isLoading = false,
  emptyLabel,
}: AdminTrendChartProps) {
  const tDashboard = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const { chartData, delta } = useMemo(() => {
    // Recharts renders points in array order; the API does not promise one.
    const sorted = [...data].sort((a, b) => a.date.localeCompare(b.date));

    const first = sorted[0]?.[series];
    const last = sorted.at(-1)?.[series];

    return {
      chartData: sorted,
      delta:
        sorted.length >= 2 && typeof first === 'number' && typeof last === 'number' && first > 0
          ? ((last - first) / first) * 100
          : null,
    };
  }, [data, series]);

  if (isLoading) {
    return (
      <div className='border-border bg-card rounded-lg border p-lg'>
        <Skeleton className='h-5 w-40' />
        <Skeleton className='mt-lg h-[200px] w-full' />
      </div>
    );
  }

  return (
    <div className='border-border bg-card rounded-lg border p-lg'>
      <div className='flex items-baseline justify-between gap-sm'>
        <h3 className='font-semibold'>{title}</h3>

        {delta !== null && (
          <span
            className={cn(
              'flex items-center gap-xs text-sm font-semibold tabular-nums',
              delta >= 0 ? 'text-success' : 'text-destructive',
            )}
          >
            {delta >= 0 ? (
              <TrendingUp aria-hidden='true' className='size-4' />
            ) : (
              <TrendingDown aria-hidden='true' className='size-4' />
            )}
            {delta >= 0 ? '+' : ''}
            {delta.toFixed(1)}%
          </span>
        )}
      </div>

      {chartData.length === 0 ? (
        <p className='text-muted-foreground py-4xl text-center text-sm'>{emptyLabel}</p>
      ) : (
        <div className='mt-lg h-[200px] w-full'>
          <ChartLoadBoundary message={tDashboard('chartLoadFailed')} retryLabel={tCommon('retry')}>
            <AdminTrendChartPlot chartData={chartData} series={series} title={title} />
          </ChartLoadBoundary>
        </div>
      )}
    </div>
  );
}
