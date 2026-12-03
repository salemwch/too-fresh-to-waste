'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { Pause, Play, RefreshCw, Store } from 'lucide-react';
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
 * Whether the shop takes orders now, and the one switch the shop has over it
 * (`PATCH /establishments/:id/orders/pause` and `/resume`). A pause takes its
 * offers on sale off sale with it; orders already placed continue.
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

  const pausedAt = shop.ordersPause ? fmt.dateShortTime(shop.ordersPause.at) : null;
  const paused = Boolean(shop.ordersPause);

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
            <span
              className={cn(
                'rounded-full border px-sm py-xxs text-xs font-semibold',
                paused
                  ? 'bg-primary/10 text-primary-500 border-primary-500/20'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200',
              )}
            >
              {paused ? t('paused') : t('open')}
            </span>
          </div>
          <p className='text-xs text-primary-500/65 mt-xxs'>
            {paused ? t('pausedSince', { time: pausedAt ?? '' }) : t('openHint')}
          </p>
        </div>
      </div>
      {paused ? (
        <Button size='sm' disabled={shopPause.isPending} onClick={() => change('resume')}>
          <Play aria-hidden='true' />
          {t('resume')}
        </Button>
      ) : (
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
