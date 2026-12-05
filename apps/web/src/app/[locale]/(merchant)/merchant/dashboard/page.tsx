'use client';

import { Suspense, useState } from 'react';
import { useLocale } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import { OneOffOfferPanel } from '@/components/dashboard/merchant/one-off-offer-panel';
import { DashboardWelcomeHeader } from '@/components/dashboard/merchant/dashboard-welcome-header';
import { ImpactCards, ImpactCardsSkeleton } from '@/components/dashboard/merchant/impact-cards';
import {
  TrendChart,
  TrendChartSkeleton,
  TrendChartError,
} from '@/components/dashboard/merchant/trend-chart';
import { CampaignSidePanel } from '@/components/dashboard/merchant/campaign-side-panel';
import { ReportingBar } from '@/components/dashboard/merchant/reporting-bar';
import { StreakWidget } from '@/components/dashboard/merchant/streak-widget';
import { SmartPricingPanel } from '@/components/dashboard/merchant/smart-pricing-panel';
import { EarningsCard } from '@/components/dashboard/merchant/earnings-card';
import { FundLedgerCard } from '@/components/dashboard/merchant/fund-ledger-card';
import { PeriodBar } from '@/components/dashboard/merchant/period-bar';
import { ShopStatusCard } from '@/components/dashboard/merchant/daily-bags/shop-status-card';
import { TodayBagsCard } from '@/components/dashboard/merchant/daily-bags/today-bags-card';
import { BrowserAlertsCard } from '@/components/dashboard/merchant/browser-alerts-card';
import { useMyEstablishment } from '@/hooks/use-merchant-dashboard';
import { useSalesChart } from '@/hooks/use-merchant-sales';
import { useSalesPeriod } from '@/hooks/use-sales-period';
import type { MerchantSalesChart } from '@/types/payments';

/** Stable identity - `chartQuery.data?.slots ?? []` would allocate a new array every render. */
const EMPTY_SLOTS = Object.freeze([]) as unknown as MerchantSalesChart['slots'];

function MerchantDashboardContent() {
  useAuthStore(state => state.user); // subscribe so re-renders on user change
  const locale = useLocale();

  const [panelOpen, setPanelOpen] = useState(false);
  const [period, setPeriod] = useSalesPeriod();

  const chartQuery = useSalesChart(period);
  const myEstablishmentQuery = useMyEstablishment();

  const isTrialSuspended = myEstablishmentQuery.data?.subscriptionStatus === 'suspended';

  return (
    <div className='space-y-[32px]'>
      {/* Surprise bag creation panel (portal-rendered) */}
      <OneOffOfferPanel open={panelOpen} onClose={() => setPanelOpen(false)} />

      {/* ── Welcome header: greeting + ESG badge + goal progress ── */}
      <DashboardWelcomeHeader establishment={myEstablishmentQuery.data} />

      {/* ── Whether the shop takes orders, and today's Surprise Bags ── */}
      <ShopStatusCard />
      <TodayBagsCard />

      {/* ── "Allow alerts" on this device, until it gets them ── */}
      <BrowserAlertsCard />

      {/* ── One period bar; every period-based figure below follows it ── */}
      <PeriodBar value={period} onChange={setPeriod} />

      {/* ── Daily listing streak ── */}
      <StreakWidget onListOffer={() => setPanelOpen(true)} disabled={isTrialSuspended} />

      {/* ── Earnings for the period. The commission statement moved to the
          Payments page as a live settlement-balance card - task-17 B1
          (.claude/work/merchant-earnings.md Decisions, 2026-09-26). ── */}
      <EarningsCard period={period} />

      {/* ── Impact KPI cards - owns its own queries, all scoped to `period` ── */}
      <ImpactCards period={period} />

      {/* ── Community fund ledger ── */}
      <FundLedgerCard />

      {/* ── Trend chart + Campaign side panel ── */}
      <div className='grid grid-cols-1 xl:grid-cols-3 gap-[24px]'>
        <div className='xl:col-span-2'>
          {chartQuery.isLoading ? (
            <TrendChartSkeleton />
          ) : chartQuery.isError ? (
            <TrendChartError error={chartQuery.error} />
          ) : (
            <TrendChart
              slots={chartQuery.data?.slots ?? EMPTY_SLOTS}
              granularity={chartQuery.data?.granularity ?? 'day'}
              locale={locale}
            />
          )}
        </div>
        <CampaignSidePanel
          onLaunchCampaign={() => setPanelOpen(true)}
          isTrialSuspended={isTrialSuspended}
        />
      </div>

      {/* ── Smart Pricing Suggestions ── */}
      <SmartPricingPanel />

      {/* ── PDF carbon report bar ── */}
      <ReportingBar />
    </div>
  );
}

function MerchantDashboardSkeleton() {
  return (
    <div className='space-y-[32px]'>
      <div className='glass rounded-2xl shadow-soft h-[96px] animate-pulse bg-white/30' />
      <div className='glass rounded-2xl shadow-soft h-[320px] animate-pulse bg-white/30' />
      <ImpactCardsSkeleton />
      <TrendChartSkeleton />
    </div>
  );
}

// Suspense boundary: useSalesPeriod reads useSearchParams.
export default function MerchantDashboardPage() {
  return (
    <Suspense fallback={<MerchantDashboardSkeleton />}>
      <MerchantDashboardContent />
    </Suspense>
  );
}
