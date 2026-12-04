'use client';

import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Building2, Flag, LifeBuoy, Receipt, ShoppingBag, Store, TrendingUp } from 'lucide-react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AdminAlertBand,
  ALERT_ICONS,
  type AdminAlert,
} from '@/components/dashboard/admin/admin-alert-band';
import { AdminErrorState } from '@/components/dashboard/admin/admin-error-state';
import { AdminKpiRow, type KpiItem } from '@/components/dashboard/admin/admin-kpi-row';
import { AdminTrendChart, type TrendPoint } from '@/components/dashboard/admin/admin-trend-chart';
import {
  AdminWorkQueue,
  queueCount,
  queueHint,
  type WorkQueueItem,
} from '@/components/dashboard/admin/admin-work-queue';
import { ActivityFeed } from '@/components/dashboard/admin/activity-feed';
import { WasteImpactBanner } from '@/components/dashboard/admin/waste-impact-banner';
import {
  useAdminOrderStats,
  useAnomalies,
  useEstablishmentSearch,
  useHealth,
  useModerationStats,
  usePlatformAnalytics,
  useRealTimeMetrics,
  useRecentActivity,
  useTicketStats,
} from '@/hooks/use-admin';
import { EstablishmentStatus, UserRole } from '@foodwaste/shared';

import { adminNavGroups, isNavPathAllowedForRole } from '@/config/navigation.config';
import { useCommissionSummary } from '@/hooks/use-commission';
import { DISPUTE_RATE_ALERT } from '@/lib/admin-thresholds';
import { useAuthStore } from '@/lib/auth';
import { formatMoney, MISSING_COUNT } from '@/lib/format';
import { useFailureCopy } from '@/lib/use-failure-copy';
import type { AnalyticsPeriod, EstablishmentSearchParams } from '@/types/admin';

import { ModeratorDashboard } from './moderator-dashboard';

/** The impact card links here only for a role the sidebar would show it to. */
const ANALYTICS_PATH = '/admin/analytics';

/**
 * Admin dashboard - a triage screen, not a summary.
 *
 * ## What changed and why
 *
 * The previous version opened with five equal-weight KPI tiles. DESIGN.md §17
 * rules that out directly: "a grid of identical stat tiles with no ranking is a
 * data dump, not a dashboard. Lead with the number that drives a decision."
 * Totals do not drive decisions - exceptions and queues do.
 *
 * So the order is now strictly by what an admin can act on:
 *
 *   1. ALERTS      only rendered when something is wrong; invisible otherwise
 *   2. WORK QUEUE  what is waiting, each tile a link into that queue
 *   3. METRICS     three ranked figures plus a real trend line
 *   4. CONTEXT     impact and activity, below the fold
 *
 * ## The period selector now means something
 *
 * It previously reached 3 of 9 data sources, and the change chips said
 * "vs last week" even when Year was selected - one of them had
 * `direction: 'up'` hardcoded, so it could never show a decline. Trend is now
 * read from the chart's own series over the selected period, and figures that
 * cannot honour the period are not dressed up with a delta at all.
 *
 * ## Every section handles failure
 *
 * The previous page read `isError` exactly zero times across nine queries, so a
 * failed request rendered identically to an empty platform. Each block now
 * distinguishes the two.
 */
/*
 * Counts read from the search's `total`, one row fetched. The pending list
 * (`usePendingApprovals(6)`) capped the approvals tile at 6, and the analytics
 * figure once behind "Active merchants" counts establishments created in the
 * selected period, so it read 0 most weeks with a merchant live.
 */
const PENDING_ESTABLISHMENTS: EstablishmentSearchParams = {
  status: EstablishmentStatus.PENDING,
  limit: 1,
};
const ACTIVE_ESTABLISHMENTS: EstablishmentSearchParams = {
  status: EstablishmentStatus.ACTIVE,
  limit: 1,
};

/**
 * A moderator gets their own queues (`ModeratorDashboard`): every other source
 * on the admin overview is an admin-only route, so a moderator saw refusals
 * where its tiles were. The (admin) layout lets in only these two roles.
 */
export default function AdminDashboardPage() {
  const role = useAuthStore(s => s.user?.role);
  return role === UserRole.MODERATOR ? <ModeratorDashboard /> : <AdminOverview />;
}

function AdminOverview() {
  const t = useTranslations('adminDashboard');
  const failureCopy = useFailureCopy();
  const locale = useLocale();
  const [period, setPeriod] = useState<AnalyticsPeriod>('week');

  // ── Data ───────────────────────────────────────────────────────────────────

  const analytics = usePlatformAnalytics(period);
  const commission = useCommissionSummary();
  const health = useHealth();
  const anomalies = useAnomalies();
  const orderStats = useAdminOrderStats();
  const moderation = useModerationStats();
  const approvals = useEstablishmentSearch(PENDING_ESTABLISHMENTS);
  const activeMerchants = useEstablishmentSearch(ACTIVE_ESTABLISHMENTS);
  const tickets = useTicketStats();
  const activity = useRecentActivity(24 * 7, 10);
  const liveUsers = useRealTimeMetrics().data?.activeUsers;

  const retryMetrics = useCallback(() => {
    void analytics.refetch();
  }, [analytics]);

  const retryQueue = useCallback(() => {
    void approvals.refetch();
    void moderation.refetch();
    void orderStats.refetch();
    void tickets.refetch();
  }, [approvals, moderation, orderStats, tickets]);

  // ── Alerts: only what is actually wrong ────────────────────────────────────

  const alerts = useMemo<AdminAlert[]>(() => {
    const list: AdminAlert[] = [];

    // The ledger and the running balances are two independent records of the
    // same money. A drift means one of them lost some, and nothing else in the
    // product would notice.
    if (commission.data && !commission.data.reconciled) {
      list.push({
        id: 'reconciliation',
        severity: 'critical',
        icon: ALERT_ICONS.reconciliation,
        title: t('alerts.reconcileTitle'),
        detail: t('alerts.reconcileDetail', {
          delta: formatMoney(locale, commission.data.reconciliationDelta),
        }),
        href: '/admin/commission',
        actionLabel: t('alerts.reconcileAction'),
      });
    }

    /*
     * Health has two distinct bad states and the old widget conflated them.
     * On a failed request `indicators` was `{}`, and `[].every()` is `true`, so
     * it rendered "All systems go" at precisely the moment health was unknown.
     */
    if (health.isError) {
      // The health request itself failed: its reason and reference, so the
      // admin can quote the log line.
      const failure = failureCopy(health.error, t('alerts.healthUnknownDetail'));
      list.push({
        id: 'health-unknown',
        severity: 'critical',
        icon: ALERT_ICONS.health,
        title: t('alerts.healthUnknownTitle'),
        detail: failure.message,
        reference: failure.reference,
        href: '/admin/health',
        actionLabel: t('alerts.healthAction'),
      });
    } else if (health.data?.error && Object.keys(health.data.error).length > 0) {
      list.push({
        id: 'health-down',
        severity: 'critical',
        icon: ALERT_ICONS.health,
        title: t('alerts.healthTitle'),
        detail: t('alerts.healthDetail', { services: Object.keys(health.data.error).join(', ') }),
        href: '/admin/health',
        actionLabel: t('alerts.healthAction'),
      });
    }

    const critical = anomalies.data?.filter(a => a.severity === 'critical') ?? [];
    if (critical.length > 0) {
      list.push({
        id: 'anomalies',
        severity: 'critical',
        icon: ALERT_ICONS.anomaly,
        title: t('alerts.anomalyTitle', { count: critical.length }),
        detail: t('alerts.anomalyDetail', { first: critical[0]?.title ?? '' }),
        href: '/admin/orders',
        actionLabel: t('alerts.anomalyAction'),
      });
    }

    // A fraction (0.05 = 5%), the same threshold as the orders page's highlight.
    const disputeRate = orderStats.data?.disputeRate ?? 0;
    if (disputeRate > DISPUTE_RATE_ALERT) {
      list.push({
        id: 'disputes',
        severity: 'warning',
        icon: ALERT_ICONS.disputes,
        title: t('alerts.disputesTitle'),
        detail: t('alerts.disputesDetail', { rate: (disputeRate * 100).toFixed(1) }),
        href: '/admin/orders?tab=disputes',
        actionLabel: t('alerts.disputesAction'),
      });
    }

    return list;
  }, [
    commission.data,
    health.isError,
    health.error,
    health.data,
    anomalies.data,
    orderStats.data,
    failureCopy,
    t,
    locale,
  ]);

  // ── Queues ────────────────────────────────────────────────────────────────

  const queueItems = useMemo<WorkQueueItem[]>(() => {
    const words = { nothing: t('queue.nothing'), unavailable: t('queue.unavailable') };
    const hint = (count: number | null | undefined, label: string) =>
      queueHint(count, label, words);

    const approvalCount = queueCount(approvals.data, approvals.isError, result => result.total);
    const reportCount = queueCount(moderation.data, moderation.isError, stats => stats.pending);
    /*
     * What the tile opens: the orders page's Disputes tab lists cancelled
     * orders, and `disputeRate` is cancelled / total. No order is ever
     * `disputed`, so the key this once read never existed. The backend counts
     * only the statuses some order is in: no key is zero.
     */
    const disputeCount = queueCount(
      orderStats.data,
      orderStats.isError,
      stats => stats.countByStatus?.['cancelled'] ?? 0,
    );
    const ticketCount = queueCount(tickets.data, tickets.isError, stats => stats.open);

    return [
      {
        id: 'approvals',
        label: t('queue.approvals'),
        count: approvalCount,
        icon: Store,
        href: '/admin/establishments',
        hint: hint(approvalCount, t('queue.approvalsHint')),
        stale: approvals.isRefetchError,
      },
      {
        id: 'reports',
        label: t('queue.reports'),
        count: reportCount,
        icon: Flag,
        href: '/admin/moderation',
        hint: hint(reportCount, t('queue.reportsHint')),
        stale: moderation.isRefetchError,
      },
      {
        id: 'disputes',
        label: t('queue.disputes'),
        count: disputeCount,
        icon: ShoppingBag,
        href: '/admin/orders?tab=disputes',
        hint: hint(disputeCount, t('queue.disputesHint')),
        stale: orderStats.isRefetchError,
      },
      {
        id: 'tickets',
        label: t('queue.tickets'),
        count: ticketCount,
        icon: LifeBuoy,
        href: '/admin/support-tickets',
        hint: hint(ticketCount, t('queue.ticketsHint')),
        stale: tickets.isRefetchError,
      },
    ];
  }, [
    approvals.data,
    approvals.isError,
    approvals.isRefetchError,
    moderation.data,
    moderation.isError,
    moderation.isRefetchError,
    orderStats.data,
    orderStats.isError,
    orderStats.isRefetchError,
    tickets.data,
    tickets.isError,
    tickets.isRefetchError,
    t,
  ]);

  // Only when none ever loaded: a failed refresh keeps the counts, marked stale.
  const queueFailed =
    approvals.isLoadingError &&
    moderation.isLoadingError &&
    orderStats.isLoadingError &&
    tickets.isLoadingError;
  // Every queue failed: the first one's reason and reference stand for all.
  const queueFailure = queueFailed ? failureCopy(approvals.error, t('errors.queueBody')) : null;
  const metricsFailure = analytics.isLoadingError
    ? failureCopy(analytics.error, t('errors.metricsBody'))
    : null;

  // ── Metrics: three, ranked, not five equal ────────────────────────────────

  const kpis = useMemo<KpiItem[]>(() => {
    const a = analytics.data;
    // GMV, orders and commission come from the analytics query; merchants does not.
    const analyticsStale = analytics.isRefetchError;

    return [
      {
        label: t('metrics.gmv'),
        value: a ? formatMoney(locale, a.revenue.totalRevenue) : MISSING_COUNT,
        icon: TrendingUp,
        iconBg: 'bg-primary-500/10',
        iconColor: 'text-primary-500',
        highlight: true,
        stale: analyticsStale,
      },
      {
        label: t('metrics.orders'),
        value: a ? new Intl.NumberFormat(locale).format(a.orders.totalOrders) : MISSING_COUNT,
        icon: ShoppingBag,
        iconBg: 'bg-secondary/15',
        iconColor: 'text-secondary',
        stale: analyticsStale,
      },
      {
        // Previously computed by the backend and never rendered anywhere.
        label: t('metrics.commission'),
        value: a ? formatMoney(locale, a.revenue.platformCommission) : MISSING_COUNT,
        icon: Receipt,
        iconBg: 'bg-success/10',
        iconColor: 'text-success',
        stale: analyticsStale,
      },
      {
        // Every active merchant, not the period's new ones (see ACTIVE_ESTABLISHMENTS).
        label: t('metrics.merchants'),
        value: activeMerchants.data
          ? new Intl.NumberFormat(locale).format(activeMerchants.data.total)
          : MISSING_COUNT,
        icon: Building2,
        iconBg: 'bg-muted',
        iconColor: 'text-muted-foreground',
        stale: activeMerchants.isRefetchError,
      },
    ];
  }, [
    analytics.data,
    analytics.isRefetchError,
    activeMerchants.data,
    activeMerchants.isRefetchError,
    locale,
    t,
  ]);

  /** `orderTrends` has always been returned and was always discarded. */
  const trend = useMemo<TrendPoint[]>(
    () => analytics.data?.orders.orderTrends ?? [],
    [analytics.data],
  );

  const impact = analytics.data?.offers.wasteReductionImpact;
  const role = useAuthStore(s => s.user?.role);
  const canOpenAnalytics = isNavPathAllowedForRole(adminNavGroups, ANALYTICS_PATH, role);

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className='flex flex-col gap-2xl'>
      <header className='flex flex-col gap-sm sm:flex-row sm:items-start sm:justify-between'>
        <div className='min-w-0'>
          <h1 className='font-heading text-2xl leading-tight'>{t('title')}</h1>
          <p className='text-muted-foreground mt-xxs text-sm'>{t('subtitle')}</p>

          {/*
            The one genuinely live figure on the page. Orders and revenue are
            period-scoped above, so showing a "right now" copy of them here
            would put two different numbers for the same thing on one screen.
            Who is on the platform this minute is not derivable from any period.
          */}
          {liveUsers !== undefined && (
            <p className='text-muted-foreground mt-sm flex items-center gap-xs text-xs'>
              <span
                aria-hidden='true'
                className='bg-success inline-block size-1.5 shrink-0 rounded-full'
              />
              {t('liveUsers', { count: liveUsers })}
            </p>
          )}
        </div>

        <Select value={period} onValueChange={value => setPeriod(value as AnalyticsPeriod)}>
          <SelectTrigger className='w-40 shrink-0'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['day', 'week', 'month', 'quarter', 'year', 'all'] as const).map(value => (
              <SelectItem key={value} value={value}>
                {t(`period.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </header>

      {/* 1. Only present when something is wrong. */}
      <AdminAlertBand alerts={alerts} />

      {/* 2. What is waiting. */}
      <section className='flex flex-col gap-md'>
        <h2 className='text-sm font-semibold uppercase tracking-wide text-muted-foreground'>
          {t('queue.title')}
        </h2>

        {queueFailure ? (
          <AdminErrorState
            title={t('errors.queueTitle')}
            description={queueFailure.message}
            reference={queueFailure.reference}
            retryLabel={t('errors.retry')}
            onRetry={retryQueue}
          />
        ) : (
          <AdminWorkQueue items={queueItems} />
        )}
      </section>

      {/* 3. How the platform is doing. */}
      {/* A failed refresh keeps the figures, marked stale; only a failed first load is an error. */}
      {metricsFailure ? (
        <AdminErrorState
          variant='block'
          title={t('errors.metricsTitle')}
          description={metricsFailure.message}
          reference={metricsFailure.reference}
          retryLabel={t('errors.retry')}
          onRetry={retryMetrics}
        />
      ) : (
        <div className='flex flex-col gap-lg'>
          <AdminKpiRow items={kpis} loading={analytics.isLoading} columns={4} />

          <div className='grid grid-cols-1 gap-lg xl:grid-cols-2'>
            <AdminTrendChart
              data={trend}
              series='revenue'
              title={t('charts.revenue')}
              isLoading={analytics.isLoading}
              emptyLabel={t('charts.empty')}
            />
            <AdminTrendChart
              data={trend}
              series='orders'
              title={t('charts.orders')}
              isLoading={analytics.isLoading}
              emptyLabel={t('charts.empty')}
            />
          </div>

          {/* 4. Context: the figures are the selected period's, never "since launch". */}
          <WasteImpactBanner
            impact={impact}
            periodLabel={t(`period.${period}`)}
            loading={analytics.isLoading}
            stale={analytics.isRefetchError}
            {...(canOpenAnalytics ? { analyticsHref: ANALYTICS_PATH } : {})}
          />
        </div>
      )}

      <section className='border-border bg-card rounded-lg border p-lg'>
        <h2 className='font-semibold'>{t('activity.title')}</h2>
        <p className='text-muted-foreground mt-xxs mb-md text-sm'>{t('activity.subtitle')}</p>
        <ActivityFeed
          activities={activity.data?.activities ?? []}
          loading={activity.isLoading}
          emptyTitle={t('activity.emptyTitle')}
          emptyDescription={t('activity.emptyBody')}
        />
      </section>
    </div>
  );
}
