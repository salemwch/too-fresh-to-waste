import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, Droplets, Leaf, Sprout, UtensilsCrossed, Wind } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Card, CardContent, Skeleton } from '@foodwaste/ui';

import { Link } from '@/i18n/routing';
import { useFormat } from '@/lib/use-format';
import type { WasteReductionMetrics } from '@/types/admin';

import { StaleLine } from './stale-line';

interface WasteImpactBannerProps {
  /** The period's figures; `undefined` while they load. */
  impact: WasteReductionMetrics | undefined;
  /** The selected period, as the period selector names it. */
  periodLabel: string;
  loading?: boolean;
  /** The last refresh failed: the figures shown are the previous ones. */
  stale?: boolean;
  /** Only for a role that may open Analytics; the link is left out otherwise. */
  analyticsHref?: string;
}

const TITLE_ID = 'waste-impact-title';
/** DESIGN.md §2.6: `brand-green` on the light ground, the dark `primary` on the dark one. */
const GREEN_TEXT = 'text-brand-green dark:text-primary';
const SKELETON_TILES = [0, 1, 2, 3] as const;

/**
 * The admin dashboard's impact card: the food rescued, then what it means in
 * everyday terms (concept A, "Impact ledger", owner pick 2026-11-07).
 *
 * Every figure arrives already derived and rounded by the backend (the sum
 * of every fulfilled order line's stored impact, rounded once by
 * `impactFromTotals`), equivalences included, and is shown through `fmt.impact`, the
 * same rule Analytics uses. Nothing is computed here, so the card cannot drift
 * from Analytics or from the merchant report.
 */
export function WasteImpactBanner({
  impact,
  periodLabel,
  loading,
  stale,
  analyticsHref,
}: WasteImpactBannerProps) {
  const t = useTranslations('adminDashboard.impact');
  const fmt = useFormat();

  const header = (
    <div className='flex flex-wrap items-start justify-between gap-md'>
      <div>
        <h2 id={TITLE_ID} className='font-heading text-md font-semibold text-foreground'>
          {t('title')}
        </h2>
        <p className='mt-xxs text-sm text-muted-foreground'>{t('subtitle')}</p>
        {stale && !loading && <StaleLine />}
      </div>
      <span className='rounded-full bg-primary/10 px-sm py-xs text-sm font-semibold text-primary'>
        {periodLabel}
      </span>
    </div>
  );

  let body: ReactNode;
  if (loading) {
    body = <ImpactSkeleton />;
  } else if (impact?.totalBagsSaved === 0) {
    body = (
      <div className='flex flex-col items-center gap-sm py-xl text-center'>
        <Leaf className='size-12 text-muted-foreground' aria-hidden='true' />
        <p className='text-md font-semibold text-foreground'>{t('emptyTitle')}</p>
        <p className='max-w-xs text-sm text-muted-foreground'>{t('emptyBody')}</p>
      </div>
    );
  } else {
    body = (
      <>
        <div className='mt-lg grid grid-cols-1 gap-lg md:grid-cols-3'>
          <div className='border-b border-border pb-lg md:border-b-0 md:border-e md:pb-0 md:pe-lg'>
            <p className='font-heading text-7xl font-bold leading-none tabular-nums text-primary'>
              {fmt.impact('foodKg', impact?.totalKgSaved)}
              <span className='ms-xs text-xl font-semibold'>{t('unitKg')}</span>
            </p>
            <p className='mt-sm text-base text-muted-foreground'>{t('foodRescued')}</p>
            {impact && (
              <p className='mt-md text-sm text-foreground'>
                {t.rich('fromBags', {
                  count: impact.totalBagsSaved,
                  b: chunks => (
                    <b className={`font-semibold tabular-nums ${GREEN_TEXT}`}>{chunks}</b>
                  ),
                })}
              </p>
            )}
          </div>

          <div className='grid grid-cols-1 gap-md sm:grid-cols-2 md:col-span-2'>
            <ImpactTile
              icon={UtensilsCrossed}
              label={t('meals')}
              value={fmt.impact('meals', impact?.totalMealsSaved)}
              equivalent={t('mealsEquivalent', {
                days: fmt.impact('personDays', impact?.personDaysOfMeals),
              })}
            />
            <ImpactTile
              icon={Wind}
              label={t('co2')}
              value={fmt.impact('co2Kg', impact?.co2ReductionKg)}
              unit={t('unitKg')}
              equivalent={t('co2Equivalent', { km: fmt.impact('carKm', impact?.carKmEquivalent) })}
            />
            <ImpactTile
              icon={Droplets}
              label={t('water')}
              value={fmt.impact('waterLitres', impact?.waterLitersSaved)}
              unit={t('unitLitres')}
              equivalent={t('waterEquivalent')}
            />
            <ImpactTile
              icon={Sprout}
              label={t('trees')}
              value={fmt.impact('treeYears', impact?.treeYearsEquivalent)}
              equivalent={t('treesEquivalent')}
            />
          </div>
        </div>

        <div className='mt-lg flex flex-wrap items-center justify-between gap-md border-t border-dashed border-border pt-md text-sm text-muted-foreground'>
          {impact && (
            <p>
              {t.rich('paid', {
                amount: fmt.money(impact.actualRevenue),
                b: chunks => <b className='font-semibold tabular-nums text-foreground'>{chunks}</b>,
              })}
            </p>
          )}
          {analyticsHref && (
            <Link
              href={analyticsHref}
              className={`inline-flex items-center gap-xs font-semibold hover:underline ${GREEN_TEXT}`}
            >
              {t('seeAnalytics')}
              <ArrowRight className='size-4 rtl:rotate-180' aria-hidden='true' />
            </Link>
          )}
        </div>
      </>
    );
  }

  return (
    <Card aria-labelledby={TITLE_ID} role='region'>
      <CardContent className='p-lg'>
        {header}
        {body}
      </CardContent>
    </Card>
  );
}

interface ImpactTileProps {
  icon: LucideIcon;
  label: string;
  value: string;
  unit?: string;
  equivalent: string;
}

function ImpactTile({ icon: Icon, label, value, unit, equivalent }: ImpactTileProps) {
  return (
    <div className='rounded-md border border-border p-md'>
      <p className={`flex items-center gap-sm text-sm font-semibold ${GREEN_TEXT}`}>
        <Icon className='size-5 shrink-0' aria-hidden='true' />
        {label}
      </p>
      <p className='mt-xs text-2xl font-bold tabular-nums text-foreground'>
        {value}
        {unit && (
          <span className='ms-xs text-base font-semibold text-muted-foreground'>{unit}</span>
        )}
      </p>
      <p className='mt-xxs text-sm text-muted-foreground'>{equivalent}</p>
    </div>
  );
}

/** The card's own shape while the figures load: hero on one side, four tiles on the other. */
function ImpactSkeleton() {
  return (
    <div className='mt-lg grid grid-cols-1 gap-lg md:grid-cols-3'>
      <div className='space-y-sm'>
        <Skeleton className='h-12 w-32' />
        <Skeleton className='h-4 w-28' />
        <Skeleton className='h-4 w-44' />
      </div>
      <div className='grid grid-cols-1 gap-md sm:grid-cols-2 md:col-span-2'>
        {SKELETON_TILES.map(i => (
          <Skeleton key={i} className='h-28 rounded-md' />
        ))}
      </div>
    </div>
  );
}
