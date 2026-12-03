'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { Pause, Play, RefreshCw, Store } from 'lucide-react';
import type { ShopTradingBlockCode } from '@foodwaste/shared';
import { cn } from '@foodwaste/ui';

import { FailureReference } from '@/components/failure-reference';
import { Button } from '@/components/ui/button';
import { useBagShop, useShopPause } from '@/hooks/use-daily-bags';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat } from '@/lib/use-format';

/** One toast for a failed pause or resume, taken down by the next that goes through. */
const shopPauseError = actionErrorToast('shop-pause-error');

/**
 * Each platform block's badge and line (`ordersState.block`, the shared
 * `SHOP_TRADING_BLOCK_CODES`), as literal keys so the key checks can see them.
 * A `Record` over the codes: a code added there does not compile until it has
 * its copy here.
 */
const BLOCK_COPY = {
  ESTABLISHMENT_PENDING_APPROVAL: [
    'blocked.ESTABLISHMENT_PENDING_APPROVAL.label',
    'blocked.ESTABLISHMENT_PENDING_APPROVAL.hint',
  ],
  ESTABLISHMENT_SUSPENDED: [
    'blocked.ESTABLISHMENT_SUSPENDED.label',
    'blocked.ESTABLISHMENT_SUSPENDED.hint',
  ],
  ESTABLISHMENT_REJECTED: [
    'blocked.ESTABLISHMENT_REJECTED.label',
    'blocked.ESTABLISHMENT_REJECTED.hint',
  ],
  ESTABLISHMENT_INACTIVE: [
    'blocked.ESTABLISHMENT_INACTIVE.label',
    'blocked.ESTABLISHMENT_INACTIVE.hint',
  ],
  TRIAL_EXPIRED: ['blocked.TRIAL_EXPIRED.label', 'blocked.TRIAL_EXPIRED.hint'],
} as const satisfies Record<ShopTradingBlockCode, readonly [string, string]>;

const BADGE = {
  blocked: 'bg-amber-50 text-amber-700 border-amber-200',
  paused: 'bg-primary/10 text-primary-500 border-primary-500/20',
  open: 'bg-emerald-50 text-emerald-700 border-emerald-200',
} as const;

/**
 * Whether the shop takes orders now, and the one switch the shop has over it
 * (`PATCH /establishments/:id/orders/pause` and `/resume`). A pause takes its
 * offers on sale off sale with it; orders already placed continue. Where the
 * shop stands and which switch the server accepts are the server's
 * (`ordersState`); the card only words them.
 */
export function ShopStatusCard() {
  const t = useTranslations('dashboard.shopStatus');
  const tCommon = useTranslations('common');
  const fmt = useFormat();
  const failureCopy = useFailureCopy();
  const bagShop = useBagShop();
  const shop = bagShop.shop;
  const shopPause = useShopPause(shop?._id ?? '');
  const { mutate } = shopPause;

  const change = useCallback(
    (action: 'pause' | 'resume') =>
      mutate(action, {
        onSuccess: shopPauseError.clear,
        onError: error => {
          const { message, reference } = failureCopy(error, t('failed'));
          shopPauseError.show(message, reference);
        },
      }),
    [mutate, failureCopy, t],
  );

  if (bagShop.isLoading) {
    return (
      <div
        aria-hidden='true'
        className='glass rounded-2xl shadow-soft h-[96px] animate-pulse bg-white/30'
      />
    );
  }
  if (bagShop.isError) {
    const failure = failureCopy(bagShop.error, '');
    return (
      <section role='alert' className='glass rounded-2xl shadow-soft p-lg'>
        <p className='text-sm font-medium text-red-700'>{t('loadFailed')}</p>
        {failure.message !== '' && <p className='text-xs text-red-500 mt-xs'>{failure.message}</p>}
        <FailureReference reference={failure.reference} className='mt-xs' />
        <Button variant='outline' size='sm' className='mt-md' onClick={bagShop.refetch}>
          <RefreshCw aria-hidden='true' />
          {tCommon('retry')}
        </Button>
      </section>
    );
  }
  // No shop yet (a merchant still signing up): nothing to pause.
  if (!shop) return null;

  const state = shop.ordersState;
  // Missing or unparseable (`null`): the line reads without a time.
  const pausedAt = state?.paused ? fmt.dateShortTime(state.pausedAt) : null;
  const badge = !state
    ? null
    : state.block
      ? { tone: BADGE.blocked, label: t(BLOCK_COPY[state.block][0]) }
      : state.paused
        ? { tone: BADGE.paused, label: t('paused') }
        : { tone: BADGE.open, label: t('open') };
  const line = !state
    ? null
    : state.block
      ? t(BLOCK_COPY[state.block][1])
      : state.paused
        ? pausedAt
          ? t('pausedSince', { time: pausedAt })
          : t('pausedNoTime')
        : t('openHint');

  return (
    <section
      aria-labelledby='shop-status-title'
      className='glass rounded-2xl shadow-soft p-lg flex flex-wrap items-center justify-between gap-md'
    >
      <div className='flex items-center gap-sm min-w-0'>
        <div className='h-10 w-10 rounded-xl bg-primary-500/[0.08] grid place-items-center text-primary-500 shrink-0'>
          <Store size={20} aria-hidden='true' />
        </div>
        <div className='min-w-0'>
          <div className='flex items-center gap-sm flex-wrap'>
            <h2 id='shop-status-title' className='font-heading text-lg text-primary-500'>
              {shop.name || t('title')}
            </h2>
            {badge && (
              <span
                className={cn('rounded-full border px-sm py-xxs text-xs font-semibold', badge.tone)}
              >
                {badge.label}
              </span>
            )}
          </div>
          {line !== null && <p className='text-xs text-primary-500/65 mt-xxs'>{line}</p>}
          {state?.publishingStopped && (
            <p className='text-xs text-amber-700 mt-xxs'>{t('publishingStopped')}</p>
          )}
        </div>
      </div>
      {state?.canResume && (
        <Button size='sm' disabled={shopPause.isPending} onClick={() => change('resume')}>
          <Play aria-hidden='true' />
          {t('resume')}
        </Button>
      )}
      {state?.canPause && (
        <Button
          variant='outline'
          size='sm'
          disabled={shopPause.isPending}
          onClick={() => change('pause')}
        >
          <Pause aria-hidden='true' />
          {t('pause')}
        </Button>
      )}
    </section>
  );
}
