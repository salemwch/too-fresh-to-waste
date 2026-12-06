'use client';

import { memo, useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Minus, Pause, Play, Plus, RefreshCw, RotateCcw, ShoppingBag } from 'lucide-react';
import { cn } from '@foodwaste/ui';

import { FailureReference } from '@/components/failure-reference';
import { OfferThumbnail } from '@/components/photo/OfferThumbnail';
import { Button } from '@/components/ui/button';
import { useOfferPause } from '@/hooks/use-merchant-dashboard';
import {
  isDailyBagsOff,
  useBagShop,
  useDayChange,
  usePendingDayChanges,
  usePendingOfferPauses,
  useTodayBags,
  type DayChange,
} from '@/hooks/use-daily-bags';
import { Link } from '@/i18n/routing';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { tunisNow } from '@/lib/tunis-clock';
import { useFormat } from '@/lib/use-format';
import type { DailyBag } from '@/services/availability.service';
import type { MyEstablishment } from '@/types/dashboard';

import { BagPhotoReminder } from './bag-photo';
import { BagSuggestion } from './bag-suggestion';
import {
  DAY_FAILURE_COPY,
  DAY_STATE_BADGE,
  MAX_DAY_QUANTITY,
  dayActions,
  dayFailureKey,
  minDayQuantity,
  saleDue,
  shopMayResumeSale,
} from './day-actions';

const OFFERS_PATH = '/merchant/offers';

/** One toast for a failed decision on today's bags, taken down by the next that goes through. */
const dayActionError = actionErrorToast('daily-bag-action-error');

/**
 * The dashboard's "Today's Surprise Bags": each of the shop's bags today,
 * where it stands, and what the shop can decide about it (`day-actions.ts`).
 * Hidden while the feature is switched off (`DAILY_BAGS_UNAVAILABLE`).
 */
export function TodayBagsCard() {
  const t = useTranslations('dashboard.dailyBags');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const bagShop = useBagShop();
  const shopId = bagShop.shop?._id;
  const query = useTodayBags(shopId);
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);

  const dayChange = useDayChange(shopId ?? '');
  const offerPause = useOfferPause();

  const showError = useCallback(
    (error: unknown) => {
      const { message, reference } = failureCopy(error, t('actionFailed'));
      dayActionError.show(message, reference);
    },
    [failureCopy, t],
  );
  const callbacks = useMemo(
    () => ({ onSuccess: dayActionError.clear, onError: showError }),
    [showError],
  );
  const { mutate: changeDay } = dayChange;
  const { mutate: changeOffer } = offerPause;
  const onDay = useCallback(
    (change: DayChange) => changeDay(change, callbacks),
    [changeDay, callbacks],
  );
  const onOffer = useCallback(
    (offerId: string, action: 'pause' | 'resume') => changeOffer({ offerId, action }, callbacks),
    [changeOffer, callbacks],
  );

  // The bags and offers a request is running for: each one's buttons wait for
  // its own answer, whatever was tapped after it.
  const busyListings = usePendingDayChanges(shopId ?? '');
  const busyOffers = usePendingOfferPauses();
  // No shop: the card shows no bag, so nothing reads it.
  const shopAllowsResume = bagShop.shop ? shopMayResumeSale(bagShop.shop.ordersState) : false;

  if (bagShop.isLoading || (shopId !== undefined && query.isLoading)) {
    return (
      <div
        aria-hidden='true'
        className='glass rounded-2xl shadow-soft h-[160px] animate-pulse bg-white/30'
      />
    );
  }
  // No shop yet (a merchant still signing up): nothing to plan.
  if (!bagShop.isError && shopId === undefined) return null;
  // Switched off for everyone: the section is not there yet.
  if (query.isError && isDailyBagsOff(query.error)) return null;

  const loadError = bagShop.isError ? bagShop.error : query.isError ? query.error : null;
  if (loadError !== null) {
    const failure = failureCopy(loadError, '');
    return (
      <section role='alert' className='glass rounded-2xl shadow-soft p-lg'>
        <p className='text-sm font-medium text-red-700'>{t('loadFailed')}</p>
        {failure.message !== '' && <p className='text-xs text-red-500 mt-xs'>{failure.message}</p>}
        <FailureReference reference={failure.reference} className='mt-xs' />
        <Button
          variant='outline'
          size='sm'
          className='mt-md'
          onClick={bagShop.isError ? bagShop.refetch : retry}
        >
          <RefreshCw aria-hidden='true' />
          {tCommon('retry')}
        </Button>
      </section>
    );
  }

  const bags = query.data ?? [];

  return (
    <section aria-labelledby='today-bags-title' className='glass rounded-2xl shadow-soft p-lg'>
      <div className='flex items-center gap-sm mb-md'>
        <div className='h-10 w-10 rounded-xl bg-primary-500/[0.08] grid place-items-center text-primary-500 shrink-0'>
          <ShoppingBag size={20} aria-hidden='true' />
        </div>
        <div className='min-w-0'>
          <h2 id='today-bags-title' className='font-heading text-lg text-primary-500 leading-tight'>
            {t('title')}
          </h2>
          <p className='text-xs text-primary-500/65 mt-xxs'>{t('subtitle')}</p>
        </div>
      </div>

      {shopId !== undefined && <BagSuggestion establishmentId={shopId} />}

      {bags.length === 0 ? (
        <div className='flex flex-col items-center text-center gap-sm py-md'>
          <ShoppingBag size={40} aria-hidden='true' className='text-primary-500/40' />
          <p className='font-heading text-md text-primary-500'>{t('empty')}</p>
          <p className='text-xs text-primary-500/65 max-w-xs'>{t('emptyHint')}</p>
          <Button asChild size='sm'>
            <Link href={OFFERS_PATH}>{t('setUp')}</Link>
          </Button>
        </div>
      ) : (
        <ul className='space-y-md'>
          {bags.map(bag => (
            <TodayBagRow
              key={bag.listingId}
              bag={bag}
              busy={
                busyListings.has(bag.listingId) ||
                (bag.offer ? busyOffers.has(bag.offer.id) : false)
              }
              onDay={onDay}
              onOffer={onOffer}
              shop={bagShop.shop}
              shopAllowsResume={shopAllowsResume}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface TodayBagRowProps {
  bag: DailyBag;
  /** The bag's shop: its photo, else its cover, stands in for no bag photo (§13.18). */
  shop: MyEstablishment | null;
  /** The shop's own check lets a paused sale resume (`shopMayResumeSale`). */
  shopAllowsResume: boolean;
  busy: boolean;
  onDay: (change: DayChange) => void;
  onOffer: (offerId: string, action: 'pause' | 'resume') => void;
}

const TodayBagRow = memo(function TodayBagRow({
  bag,
  busy,
  onDay,
  onOffer,
  shop,
  shopAllowsResume,
}: TodayBagRowProps) {
  const t = useTranslations('dashboard.dailyBags');
  const fmt = useFormat();
  const actions = dayActions(bag, shopAllowsResume);
  const min = minDayQuantity(bag);
  const { listingId } = bag;
  const quantity = bag.quantity;
  const booked = bag.offer ? bag.offer.reservedQuantity + bag.offer.soldQuantity : 0;
  const offerId = bag.offer?.id;

  const setQuantity = (next: number) => onDay({ action: 'quantity', listingId, quantity: next });

  return (
    <li className='rounded-xl border border-slate-200 bg-white p-md space-y-sm'>
      <div className='flex items-start justify-between gap-sm'>
        <div className='flex min-w-0 items-start gap-sm'>
          {/* The bag's photo, else the shop's, else the cover (§13.18) */}
          <OfferThumbnail
            photo={bag.image}
            shop={shop}
            size='sm'
            alt={t('photoAlt', { name: bag.name ?? t('untitled') })}
            className='border border-slate-200'
          />
          <div className='min-w-0'>
            <p className='text-sm font-semibold text-slate-900 truncate'>
              {bag.name ?? t('untitled')}
            </p>
            {bag.pickupWindow && (
              <p className='text-xs text-slate-500 mt-xxs'>
                {t('pickup', { start: bag.pickupWindow.start, end: bag.pickupWindow.end })}
              </p>
            )}
          </div>
        </div>
        <span
          className={cn(
            'shrink-0 rounded-full border px-sm py-xxs text-xs font-semibold',
            DAY_STATE_BADGE[bag.state],
          )}
        >
          {t(`state.${bag.state}`)}
        </span>
      </div>

      <DayLine bag={bag} />

      {!bag.image && (
        <BagPhotoReminder>
          {t('photoReminder')}{' '}
          <Link href={OFFERS_PATH} className='font-semibold underline underline-offset-2'>
            {t('addPhoto')}
          </Link>
        </BagPhotoReminder>
      )}

      {actions.quantity && (
        <div className='flex items-center gap-sm'>
          <span className='text-xs text-slate-600'>{t('quantityLabel')}</span>
          <button
            type='button'
            aria-label={t('decrease')}
            disabled={busy || quantity === undefined || quantity <= min}
            onClick={() => quantity !== undefined && setQuantity(quantity - 1)}
            className='flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'
          >
            <Minus className='h-4 w-4' aria-hidden='true' />
          </button>
          <output
            aria-live='polite'
            className='min-w-12 text-center text-sm font-bold tabular-nums text-slate-900'
          >
            {quantity === undefined ? t('noQuantity') : fmt.count(quantity)}
          </output>
          <button
            type='button'
            aria-label={t('increase')}
            disabled={busy || (quantity ?? 0) >= MAX_DAY_QUANTITY}
            onClick={() => setQuantity(Math.max(min, (quantity ?? 0) + 1))}
            className='flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'
          >
            <Plus className='h-4 w-4' aria-hidden='true' />
          </button>
          {booked > 0 && (
            <span className='text-xs text-slate-500'>{t('booked', { count: booked })}</span>
          )}
        </div>
      )}

      <div className='flex flex-wrap items-center gap-sm'>
        {actions.publish && (
          <Button
            size={actions.prominent ? 'lg' : 'sm'}
            className={cn(actions.prominent && 'w-full sm:w-auto')}
            disabled={busy || quantity === undefined}
            onClick={() => onDay({ action: 'publish', listingId })}
          >
            {actions.publish === 'retry' ? (
              <RotateCcw aria-hidden='true' />
            ) : actions.publish === 'reopen' ? (
              <Play aria-hidden='true' />
            ) : null}
            {actions.publish === 'retry'
              ? t('retry')
              : actions.publish === 'reopen'
                ? t('reopen')
                : t('publish', { count: quantity ?? 0 })}
          </Button>
        )}
        {actions.pauseDay && (
          <Button
            variant='outline'
            size='sm'
            disabled={busy}
            onClick={() => onDay({ action: 'pause', listingId })}
          >
            <Pause aria-hidden='true' />
            {t('pauseToday')}
          </Button>
        )}
        {actions.resumeDay && (
          <Button size='sm' disabled={busy} onClick={() => onDay({ action: 'resume', listingId })}>
            <Play aria-hidden='true' />
            {t('resumeToday')}
          </Button>
        )}
        {actions.pauseOffer && offerId && (
          <Button
            variant='outline'
            size='sm'
            disabled={busy}
            onClick={() => onOffer(offerId, 'pause')}
          >
            <Pause aria-hidden='true' />
            {t('pauseSale')}
          </Button>
        )}
        {actions.resumeOffer && offerId && (
          <Button size='sm' disabled={busy} onClick={() => onOffer(offerId, 'resume')}>
            <Play aria-hidden='true' />
            {t('resumeSale')}
          </Button>
        )}
        {bag.state === 'setup_needed' && (
          <Button asChild variant='outline' size='sm'>
            <Link href={OFFERS_PATH}>{t('finishSetup')}</Link>
          </Button>
        )}
      </div>
    </li>
  );
});

/** The one line under a bag that says what happens next, or why it is not on sale. */
function DayLine({ bag }: { bag: DailyBag }) {
  const t = useTranslations('dashboard.dailyBags');
  // Read on each render: the card reads today again every minute (`useTodayBags`).
  const due = saleDue(bag, tunisNow());
  let line: string | null = null;
  switch (bag.state) {
    case 'planned':
    case 'adjusted':
      line = due
        ? t('dueLine')
        : bag.autoPublish && bag.saleTime
          ? t('autoLine', { time: bag.saleTime })
          : t('askLine');
      break;
    case 'not_scheduled':
      line = due ? t('notScheduledDueLine') : t('notScheduledLine');
      break;
    case 'failed':
      line = t(DAY_FAILURE_COPY[dayFailureKey(bag.failure?.code)]);
      break;
    case 'switched_off':
      line = t('switchedOffLine');
      break;
    case 'ended':
      line = t('endedLine');
      break;
    case 'paused':
      line = due ? t('pausedDueLine') : null;
      break;
    case 'published':
    case 'cancelled':
    case 'setup_needed':
      line = null;
      break;
    default: {
      const unhandled: never = bag.state;
      return unhandled;
    }
  }
  if (line === null) return null;
  return (
    <p
      {...(bag.state === 'failed' ? { role: 'alert' } : {})}
      className={cn('text-xs', bag.state === 'failed' ? 'text-red-600' : 'text-slate-600')}
    >
      {line}
    </p>
  );
}
