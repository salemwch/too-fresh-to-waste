'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  BellOff,
  CircleCheck,
  MousePointerClick,
  Send,
  ShoppingBag,
  UserMinus,
} from 'lucide-react';
import { Card, CardContent } from '@foodwaste/ui';

import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import { AdminKpiRow, type KpiItem } from '@/components/dashboard/admin/admin-kpi-row';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useEngineStats } from '@/hooks/use-notification-engine';
import { locales, localeConfig } from '@/i18n/config';
import {
  MIN_SENT_FOR_RATES,
  shownRate,
  STATS_RANGE_DAYS,
  tunisDay,
  tunisDayRange,
  type StatsRangeDays,
} from '@/lib/notification-engine';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { MISSING_VALUE } from '@/lib/format';
import { useFormat } from '@/lib/use-format';
import type { EngineStatRow, EngineStatTotal } from '@/types/notification-engine';

import { useReasonLabel } from './engine-reason-label';

const NO_ROWS: readonly EngineStatRow[] = Object.freeze([]);

/** How often an open tab checks whether the Tunis day turned (the range ends today). */
const DAY_CHECK_MS = 60 * 1000;

/**
 * Today on the Tunis calendar, re-read every minute: a tab left open past
 * midnight moves its range to the new day. The state only changes when the day
 * does, so the minute tick renders nothing otherwise.
 */
function useTunisToday(): string {
  const [today, setToday] = useState(() => tunisDay(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setToday(tunisDay(new Date())), DAY_CHECK_MS);
    return () => clearInterval(timer);
  }, []);
  return today;
}

function ReasonCard({ title, counts }: { title: string; counts: Record<string, number> }) {
  const fmt = useFormat();
  const t = useTranslations('adminNotifications.engine.performance');
  const label = useReasonLabel();
  const entries = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  return (
    <Card className='border-border/60'>
      <CardContent className='p-lg'>
        <h4 className='mb-sm text-sm font-semibold'>{title}</h4>
        {entries.length === 0 ? (
          <p className='text-xs text-muted-foreground'>{t('reasons.none')}</p>
        ) : (
          <ul className='space-y-xs'>
            {entries.map(([reason, n]) => (
              <li key={reason} className='flex items-center justify-between gap-md text-xs'>
                <span>{label(reason)}</span>
                <span className='font-semibold tabular-nums'>{fmt.count(n)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** Daily outcomes of the saved-offer push: every rate is over pushes sent. */
export function EnginePerformanceTab() {
  const t = useTranslations('adminNotifications.engine.performance');
  const fmt = useFormat();
  const [days, setDays] = useState<StatsRangeDays>(30);
  const today = useTunisToday();
  // Noon UTC of a Tunis day is that same day in Tunis (UTC+1), so the range ends on `today`.
  const range = useMemo(() => tunisDayRange(days, new Date(`${today}T12:00:00Z`)), [days, today]);
  const stats = useEngineStats(range.from, range.to);
  const failureCopy = useFailureCopy();
  // Another range's numbers never sit under this range's dates: they load like the first time.
  const loading = stats.isPending || stats.isPlaceholderData;
  // This range's own numbers, also after a failed refresh of them (which keeps them).
  const ready = stats.data !== undefined && !stats.isPlaceholderData;
  // The error block only when there is nothing of this range to show.
  const failed = stats.isError && !ready;
  const statsFailure = stats.isError ? failureCopy(stats.error, t('loadError.description')) : null;

  const total: EngineStatTotal | undefined = stats.data?.total;
  const sent = total?.counts.sent ?? 0;
  const rate = (value: number | undefined): string => {
    const shown = value === undefined ? null : shownRate(value, sent);
    return shown === null ? MISSING_VALUE : fmt.percent(shown);
  };
  const rows = useMemo(
    () => [...(stats.data?.rows ?? NO_ROWS)].sort((a, b) => b.day.localeCompare(a.day)),
    [stats.data],
  );

  const kpis: KpiItem[] = [
    { label: t('kpi.sent'), value: fmt.count(total?.counts.sent), icon: Send },
    { label: t('kpi.opened'), value: rate(total?.rates.open), icon: MousePointerClick },
    { label: t('kpi.ordered'), value: rate(total?.rates.attributed), icon: ShoppingBag },
    { label: t('kpi.bought'), value: rate(total?.rates.purchase), icon: CircleCheck },
    { label: t('kpi.optOut'), value: rate(total?.rates.optOut), icon: UserMinus },
  ];

  return (
    <div className='space-y-xl'>
      <div className='flex flex-wrap items-center justify-between gap-md'>
        <Tabs
          value={String(days)}
          onValueChange={v => setDays(STATS_RANGE_DAYS.find(d => String(d) === v) ?? 30)}
        >
          <TabsList>
            {STATS_RANGE_DAYS.map(d => (
              <TabsTrigger key={d} value={String(d)} className='text-xs'>
                {t('range', { days: d })}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <p className='text-xs text-muted-foreground tabular-nums'>
          {t('rangeDates', {
            from: fmt.date(`${range.from}T12:00:00Z`) ?? range.from,
            to: fmt.date(`${range.to}T12:00:00Z`) ?? range.to,
          })}
        </p>
      </div>

      {statsFailure && ready && (
        <AdminErrorState
          title={t('refreshError.title')}
          description={t('refreshError.description')}
          reference={statsFailure.reference}
          retryLabel={t('loadError.retry')}
          onRetry={() => void stats.refetch()}
        />
      )}
      {failed && statsFailure ? (
        <AdminErrorState
          variant='block'
          title={t('loadError.title')}
          description={statsFailure.message}
          reference={statsFailure.reference}
          retryLabel={t('loadError.retry')}
          onRetry={() => void stats.refetch()}
        />
      ) : (
        <div className='space-y-xl' aria-busy={stats.isFetching}>
          <AdminKpiRow items={kpis} loading={loading} columns={5} />

          {ready && (sent > 0 || rows.length > 0) && sent < MIN_SENT_FOR_RATES && (
            <p className='rounded-lg border border-border/60 bg-muted/30 p-md text-xs' role='note'>
              {t('notEnough', { sent, min: MIN_SENT_FOR_RATES })}
            </p>
          )}
          <p className='text-xs text-muted-foreground'>{t('ratesNote')}</p>

          {loading && <Skeleton className='h-64 rounded-lg' />}

          {ready && rows.length === 0 && (
            <div className='flex flex-col items-center justify-center gap-sm py-2xl text-center'>
              <BellOff className='size-12 text-muted-foreground' aria-hidden='true' />
              <h3 className='text-md font-semibold'>{t('empty.title')}</h3>
              <p className='max-w-xs text-sm text-muted-foreground'>{t('empty.description')}</p>
            </div>
          )}

          {ready && rows.length > 0 && total && (
            <>
              <Card className='border-border/60'>
                <CardContent className='p-0'>
                  <div className='overflow-x-auto'>
                    <table className='w-full text-xs'>
                      <caption className='sr-only'>{t('table.caption')}</caption>
                      <thead>
                        <tr className='border-b border-border/60 text-muted-foreground'>
                          {(
                            [
                              'day',
                              'language',
                              'wording',
                              'sent',
                              'opened',
                              'ordered',
                              'bought',
                              'refunded',
                              'optOut',
                            ] as const
                          ).map(col => (
                            <th
                              key={col}
                              scope='col'
                              className='whitespace-nowrap px-md py-sm text-start font-semibold'
                            >
                              {t(`table.${col}`)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(row => {
                          const c = row.counts;
                          const locale = locales.find(l => l === row.locale);
                          return (
                            <tr
                              key={`${row.day}|${row.messageType}|${row.copyVersion}|${row.locale}`}
                              className='border-b border-border/40 last:border-b-0'
                            >
                              <td className='whitespace-nowrap px-md py-sm'>
                                {fmt.dateShort(`${row.day}T12:00:00Z`) ?? row.day}
                              </td>
                              <td className='px-md py-sm'>
                                {locale ? localeConfig[locale].nativeName : MISSING_VALUE}
                              </td>
                              <td className='px-md py-sm tabular-nums'>
                                {row.copyVersion === null
                                  ? MISSING_VALUE
                                  : t('table.version', { version: row.copyVersion })}
                              </td>
                              <td className='px-md py-sm tabular-nums'>{fmt.count(c.sent)}</td>
                              <td className='px-md py-sm tabular-nums'>{fmt.count(c.opened)}</td>
                              <td className='px-md py-sm tabular-nums'>
                                {fmt.count(c.attributedAfterOpen + c.attributedWithoutOpen)}
                              </td>
                              <td className='px-md py-sm tabular-nums'>
                                {fmt.count(c.purchasedAfterOpen + c.purchasedWithoutOpen)}
                              </td>
                              <td className='px-md py-sm tabular-nums'>
                                {fmt.count(c.purchaseReversed)}
                              </td>
                              <td className='px-md py-sm tabular-nums'>
                                {fmt.count(c.optOutConsentRevoked + c.optOutPushDisabled)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>

              <div className='grid grid-cols-1 gap-xl md:grid-cols-3'>
                <ReasonCard title={t('reasons.skipped')} counts={total.counts.skipped} />
                <ReasonCard title={t('reasons.failed')} counts={total.counts.failed} />
                <ReasonCard title={t('reasons.unknown')} counts={total.counts.unknown} />
              </div>

              <Card className='border-border/60'>
                <CardContent className='grid grid-cols-1 gap-md p-lg sm:grid-cols-3'>
                  {(
                    [
                      ['openedAfter', total.counts.attributedAfterOpen],
                      ['osPermissionRevoked', total.counts.osPermissionRevoked],
                      ['favoriteRemoved', total.counts.favoriteRemoved],
                    ] as const
                  ).map(([key, n]) => (
                    <div key={key}>
                      <p className='text-xs text-muted-foreground'>{t(`signals.${key}`)}</p>
                      <p className='text-md font-semibold tabular-nums'>{fmt.count(n)}</p>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}
    </div>
  );
}
