'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  HeartHandshake,
  LoaderCircle,
  TrendingUp,
  Users,
  Utensils,
  Target,
  RefreshCw,
  Save,
  TriangleAlert,
  CalendarX,
  History,
} from 'lucide-react';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  Button,
  Input,
  Label,
  Separator,
} from '@foodwaste/ui';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AdminStatCard } from '@/components/dashboard/admin/admin-stat-card';
import { ConfirmActionDialog } from '@/components/dashboard/admin/confirm-action-dialog';
import {
  isDonationRestartConflict,
  useAdminDonationPool,
  useUpdateDonationPool,
  useResetDonationPool,
} from '@/hooks/use-admin';
import { Link } from '@/i18n/routing';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat, MISSING_VALUE } from '@/lib/use-format';
import type {
  DonationPoolStatus,
  DonationGoalCategory,
  CategoryPricingInput,
} from '@/types/dashboard';

/** One toast for a refused restart, taken down by the next restart that goes through. */
const resetError = actionErrorToast('admin-donation-reset-error');
/** One toast for refused pool settings, taken down by the next save that goes through. */
const saveError = actionErrorToast('admin-donation-save-error');

const GOAL_CATEGORIES: DonationGoalCategory[] = [
  'TSHIRTS',
  'PANTS',
  'SHOES',
  'CHILDREN_STUDIES',
  'MEDICINE',
];

// ─── Status badge ─────────────────────────────────────────────────────────────

function StatusBadge({
  status,
  t,
}: {
  status: DonationPoolStatus;
  t: ReturnType<typeof useTranslations>;
}) {
  const variants: Record<DonationPoolStatus, string> = {
    active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    funded: 'bg-blue-50 text-blue-700 border-blue-200',
    distributed: 'bg-purple-50 text-purple-700 border-purple-200',
    archived: 'bg-gray-100 text-gray-500 border-gray-200',
    season_complete: 'bg-amber-50 text-amber-700 border-amber-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-xxs text-xs font-semibold ${variants[status] ?? variants.active}`}
    >
      {t(`status.${status}`)}
    </span>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function AdminDonationPoolPage() {
  const fmt = useFormat();
  const t = useTranslations('dashboard.adminDonationPool');
  const failureCopy = useFailureCopy();

  const {
    data: pool,
    isLoading,
    isRefetchError: poolStale,
    refetch,
    isFetching,
  } = useAdminDonationPool();
  const updatePool = useUpdateDonationPool();
  const resetPool = useResetDonationPool();

  const [targetAmount, setTargetAmount] = useState('');
  const [cause, setCause] = useState('');
  const [activeGoalCategory, setActiveGoalCategory] = useState<DonationGoalCategory>('TSHIRTS');
  const [targetDate, setTargetDate] = useState('');
  const [categoryPricing, setCategoryPricing] = useState<
    Record<DonationGoalCategory, { itemPrice: string; targetCount: string }>
  >({
    TSHIRTS: { itemPrice: '10', targetCount: '300' },
    PANTS: { itemPrice: '15', targetCount: '300' },
    SHOES: { itemPrice: '20', targetCount: '200' },
    CHILDREN_STUDIES: { itemPrice: '25', targetCount: '150' },
    MEDICINE: { itemPrice: '5', targetCount: '500' },
  });
  const [resetDialog, setResetDialog] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  /*
   * Populate the form once the pool loads.
   *
   * Adjusted during render rather than in an effect, so the inputs are never
   * painted empty for a frame after the fetch resolves. Keyed on the pool
   * object identity, exactly as the previous [pool] dependency was.
   */
  const [syncedPool, setSyncedPool] = useState(pool);
  if (pool && pool !== syncedPool) {
    setSyncedPool(pool);
    setTargetAmount(String(pool.targetAmount));
    setCause(pool.cause);
    setActiveGoalCategory(pool.activeGoalCategory);
    setTargetDate(pool.targetDate ? pool.targetDate.slice(0, 10) : '');
    if (pool.categoryProgress?.length) {
      const pricing = {} as Record<
        DonationGoalCategory,
        { itemPrice: string; targetCount: string }
      >;
      for (const cp of pool.categoryProgress) {
        pricing[cp.category] = {
          itemPrice: String(cp.itemPrice),
          targetCount: String(cp.targetCount),
        };
      }
      setCategoryPricing(prev => ({ ...prev, ...pricing }));
    }
  }

  function updateCategoryField(
    cat: DonationGoalCategory,
    field: 'itemPrice' | 'targetCount',
    value: string,
  ) {
    setCategoryPricing(prev => ({ ...prev, [cat]: { ...prev[cat], [field]: value } }));
  }

  const isPricingDirty =
    pool?.categoryProgress?.some(cp => {
      const local = categoryPricing[cp.category];
      return (
        Number(local?.itemPrice) !== cp.itemPrice || Number(local?.targetCount) !== cp.targetCount
      );
    }) ?? false;

  const isDirty =
    pool &&
    (Number(targetAmount) !== pool.targetAmount ||
      cause !== pool.cause ||
      activeGoalCategory !== pool.activeGoalCategory ||
      (targetDate ? `${targetDate}T00:00:00.000Z` : undefined) !== pool.targetDate ||
      isPricingDirty);

  function handleSave() {
    const pricingPayload: CategoryPricingInput[] | undefined = isPricingDirty
      ? GOAL_CATEGORIES.map(cat => ({
          category: cat,
          itemPrice: Number(categoryPricing[cat].itemPrice),
          targetCount: Number(categoryPricing[cat].targetCount),
        }))
      : undefined;

    updatePool.mutate(
      {
        targetAmount: Number(targetAmount),
        cause,
        activeGoalCategory,
        targetDate: targetDate ? new Date(targetDate).toISOString() : null,
        ...(pricingPayload ? { categoryPricing: pricingPayload } : {}),
      },
      {
        onSuccess: () => {
          saveError.clear();
          setSaveSuccess(true);
          setTimeout(() => setSaveSuccess(false), 3000);
        },
        onError: error => {
          const { message, reference } = failureCopy(error, t('settings.saveFailed'));
          saveError.show(message, reference);
        },
      },
    );
  }

  function handleReset() {
    resetPool.mutate(pool?.season, {
      onSuccess: () => {
        resetError.clear();
        setResetDialog(false);
      },
      onError: error => {
        if (isDonationRestartConflict(error)) {
          // The round moved on: nothing to retry, the page reloads the round
          // shown now. The page's own sentence says so; the reference stays.
          setResetDialog(false);
          resetError.show(t('reset.conflict'), failureCopy(error, '').reference);
        } else {
          const { message, reference } = failureCopy(error, t('reset.failed'));
          resetError.show(message, reference);
        }
      },
    });
  }

  if (isLoading) {
    return (
      <div className='flex items-center justify-center py-6xl'>
        <LoaderCircle className='size-6 animate-spin text-muted-foreground' />
      </div>
    );
  }

  const progressPct = pool?.progressPercentage ?? 0;

  return (
    <div className='space-y-2xl'>
      {/* Header */}
      <div className='flex items-start justify-between gap-lg'>
        <div>
          <h1 className='text-xl font-bold tracking-tight'>{t('title')}</h1>
          <p className='mt-xxs text-sm text-muted-foreground'>{t('description')}</p>
        </div>
        <div className='flex items-center gap-sm'>
          {pool && <StatusBadge status={pool.status} t={t} />}
          {pool && (
            <span className='text-xs text-muted-foreground'>
              {t('season', { number: pool.season ?? 1 })}
            </span>
          )}
          <Link href='/admin/donations/history'>
            <Button size='sm' variant='outline' className='px-2.5 text-xs'>
              <History className='me-1.5 size-3.5' />
              {t('viewHistory')}
            </Button>
          </Link>
          <Button
            size='sm'
            variant='outline'
            onClick={() => void refetch()}
            disabled={isFetching}
            className='h-7 px-2.5 text-xs'
          >
            <RefreshCw className={`me-1.5 size-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            {t('refresh')}
          </Button>
        </div>
      </div>

      {/* KPI Cards: with no pool (none exists, or its request failed) every figure is missing, never 0. */}
      <div className='grid gap-md sm:grid-cols-2 lg:grid-cols-4'>
        <AdminStatCard
          label={t('raised')}
          value={pool ? fmt.money(pool.totalDonations) : MISSING_VALUE}
          icon={TrendingUp}
          stale={poolStale}
        />
        <AdminStatCard
          label={t('target')}
          value={pool ? fmt.money(pool.targetAmount) : MISSING_VALUE}
          icon={Target}
          stale={poolStale}
          {...(pool ? { hint: `${progressPct.toFixed(1)}% ${t('progress')}` } : {})}
        />
        <AdminStatCard
          label={t('meals')}
          value={fmt.count(pool?.mealCount)}
          icon={Utensils}
          stale={poolStale}
        />
        <AdminStatCard
          label={t('contributors')}
          value={fmt.count(pool?.contributorCount)}
          icon={Users}
          stale={poolStale}
        />
      </div>

      {/* Progress bar */}
      <Card className='border-border/60'>
        <CardContent className='p-xl'>
          <div className='flex items-center justify-between mb-sm'>
            <span className='text-sm font-medium'>{t('progress')}</span>
            <span className='text-sm font-semibold tabular-nums'>{progressPct.toFixed(1)}%</span>
          </div>
          <div className='h-3 w-full overflow-hidden rounded-full bg-muted'>
            <div
              className='h-full rounded-full bg-primary-500 transition-all duration-500'
              style={{ width: `${Math.min(progressPct, 100)}%` }}
            />
          </div>
          <div className='mt-sm flex justify-between text-xs text-muted-foreground'>
            <span>{t('raisedOf', { amount: fmt.money(pool?.totalDonations ?? 0) })}</span>
            <span>{t('goalOf', { amount: fmt.money(pool?.targetAmount ?? 0) })}</span>
          </div>
          {pool?.activeGoalCategory && (
            <p className='mt-sm text-xs text-muted-foreground'>
              {t('currentCategory')}: {t(`settings.categories.${pool.activeGoalCategory}`)}
            </p>
          )}
          {pool?.targetDate && (
            <p className='mt-xs text-xs text-muted-foreground'>
              Deadline: {fmt.date(pool.targetDate) ?? MISSING_VALUE}
            </p>
          )}
        </CardContent>
      </Card>

      {/* Nothing to start: the pool never ends and the next donation opens the
          next one. No pool yet (the API answers data: null before the first
          donation), or a round the old season stop left complete (only a pool
          stored before the endless rounds), which is not running today. */}
      {(pool === null || (pool && pool.status !== 'active')) && (
        <Card className='border-border/60'>
          <CardContent className='p-xl'>
            <p className='text-sm text-muted-foreground'>
              {t(pool === null ? 'noPoolDescription' : 'roundCompleteDescription')}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Settings Card: only for the active pool, the one a save edits. A
          completed round is shown as it was, and a save would not touch it. */}
      {pool?.status === 'active' && (
        <Card className='border-border/60'>
          <CardHeader>
            <CardTitle className='text-sm'>{t('settings.title')}</CardTitle>
            <CardDescription className='text-xs'>{t('settings.description')}</CardDescription>
          </CardHeader>
          <CardContent className='space-y-xl'>
            {/* Target Amount */}
            <div className='space-y-1.5'>
              <Label className='text-xs font-medium'>{t('settings.targetAmount')}</Label>
              <Input
                type='number'
                min={1}
                max={1_000_000}
                value={targetAmount}
                onChange={e => setTargetAmount(e.target.value)}
                className='h-7 text-xs max-w-xs'
              />
              <p className='text-xs text-muted-foreground'>{t('settings.targetAmountHint')}</p>
            </div>

            <Separator />

            {/* Cause */}
            <div className='space-y-1.5'>
              <Label className='text-xs font-medium'>{t('settings.cause')}</Label>
              <Textarea
                value={cause}
                onChange={e => setCause(e.target.value)}
                minLength={3}
                maxLength={200}
                rows={1}
                className='text-xs resize-none py-1.5'
              />
              <p className='text-xs text-muted-foreground'>{t('settings.causeHint')}</p>
            </div>

            <Separator />

            {/* Goal Category */}
            <div className='space-y-1.5'>
              <Label className='text-xs font-medium'>{t('settings.goalCategory')}</Label>
              <Select
                value={activeGoalCategory}
                onValueChange={v => setActiveGoalCategory(v as DonationGoalCategory)}
              >
                <SelectTrigger className='h-7 text-xs max-w-xs'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GOAL_CATEGORIES.map(cat => (
                    <SelectItem key={cat} value={cat} className='text-xs'>
                      {t(`settings.categories.${cat}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className='text-xs text-muted-foreground'>{t('settings.goalCategoryHint')}</p>
            </div>

            <Separator />

            {/* Target Date */}
            <div className='space-y-1.5'>
              <Label className='text-xs font-medium'>{t('settings.targetDate')}</Label>
              <div className='flex items-center gap-sm'>
                <Input
                  type='date'
                  value={targetDate}
                  onChange={e => setTargetDate(e.target.value)}
                  className='h-7 text-xs w-40'
                />
                {targetDate && (
                  <button
                    type='button'
                    onClick={() => setTargetDate('')}
                    className='inline-flex items-center gap-xs text-xs text-muted-foreground hover:text-foreground transition-colors'
                  >
                    <CalendarX className='size-3.5' />
                    {t('settings.clearDate')}
                  </button>
                )}
              </div>
              <p className='text-xs text-muted-foreground'>{t('settings.targetDateHint')}</p>
            </div>

            <Separator />

            {/* Category Pricing */}
            <div className='space-y-md'>
              <div>
                <Label className='text-xs font-medium'>{t('settings.categoryPricing')}</Label>
                <p className='text-xs text-muted-foreground mt-xxs'>
                  {t('settings.categoryPricingHint')}
                </p>
              </div>
              <div className='rounded-lg border border-border/60 overflow-hidden'>
                <table className='w-full text-xs'>
                  <thead>
                    <tr className='bg-muted/50'>
                      <th className='text-start px-md py-sm font-medium text-muted-foreground'>
                        {t('settings.goalCategory')}
                      </th>
                      <th className='text-start px-md py-sm font-medium text-muted-foreground'>
                        {t('settings.itemPrice')}
                      </th>
                      <th className='text-start px-md py-sm font-medium text-muted-foreground'>
                        {t('settings.targetCount')}
                      </th>
                      <th className='text-end px-md py-sm font-medium text-muted-foreground'>
                        {t('settings.computedTarget')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {GOAL_CATEGORIES.map(cat => {
                      const p = categoryPricing[cat];
                      const total = (Number(p.itemPrice) || 0) * (Number(p.targetCount) || 0);
                      return (
                        <tr key={cat} className='border-t border-border/40'>
                          <td className='px-md py-sm font-medium'>
                            {t(`settings.categories.${cat}`)}
                            {cat === activeGoalCategory && (
                              <span className='ms-1.5 inline-flex items-center rounded-full bg-primary-500/10 px-1.5 py-xxs text-[10px] font-semibold text-primary-500'>
                                ACTIVE
                              </span>
                            )}
                          </td>
                          <td className='px-md py-sm'>
                            <Input
                              type='number'
                              min={0.1}
                              step={0.1}
                              value={p.itemPrice}
                              onChange={e => updateCategoryField(cat, 'itemPrice', e.target.value)}
                              className='h-6 text-xs w-24'
                            />
                          </td>
                          <td className='px-md py-sm'>
                            <Input
                              type='number'
                              min={1}
                              step={1}
                              value={p.targetCount}
                              onChange={e =>
                                updateCategoryField(cat, 'targetCount', e.target.value)
                              }
                              className='h-6 text-xs w-24'
                            />
                          </td>
                          <td className='px-md py-sm text-end tabular-nums font-medium'>
                            {fmt.count(total)} TND
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <Separator />

            {/* Save row */}
            <div className='flex items-center justify-between'>
              {saveSuccess && (
                <p className='text-xs font-medium text-emerald-600'>{t('settings.saveSuccess')}</p>
              )}
              {!saveSuccess && <span />}
              <Button
                size='sm'
                onClick={handleSave}
                disabled={!isDirty || updatePool.isPending}
                className='px-md text-xs'
              >
                {updatePool.isPending ? (
                  <>
                    <LoaderCircle className='me-1.5 size-3.5 animate-spin' />
                    {t('settings.saving')}
                  </>
                ) : (
                  <>
                    <Save className='me-1.5 size-3.5' />
                    {t('settings.save')}
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Danger Zone */}
      <Card className='border-destructive/40'>
        <CardHeader>
          <CardTitle className='flex items-center gap-sm text-sm text-destructive'>
            <TriangleAlert className='size-4' />
            {t('reset.title')}
          </CardTitle>
          <CardDescription className='text-xs'>{t('reset.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant='outline'
            size='sm'
            className='px-md text-xs border-destructive/40 text-destructive hover:bg-destructive/5'
            // Undefined only while the pool has not loaded (a failed first
            // load): the restart would not know the round it restarts.
            disabled={pool === undefined}
            onClick={() => setResetDialog(true)}
          >
            <HeartHandshake className='me-1.5 size-3.5' />
            {t('reset.button')}
          </Button>
        </CardContent>
      </Card>

      {/* Reset confirm dialog */}
      <ConfirmActionDialog
        open={resetDialog}
        onOpenChange={setResetDialog}
        title={t('reset.confirmTitle')}
        description={t('reset.confirmDescription')}
        confirmLabel={t('reset.confirm')}
        variant='warning'
        isLoading={resetPool.isPending}
        onConfirm={handleReset}
      />
    </div>
  );
}
