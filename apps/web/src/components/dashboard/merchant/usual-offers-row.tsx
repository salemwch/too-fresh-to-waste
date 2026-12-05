'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Package, RefreshCw, Repeat, RotateCcw } from 'lucide-react';
import { cn } from '@foodwaste/ui';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useShowAfterDelay } from '@/hooks/use-show-after-delay';
import { FailureReference } from '@/components/failure-reference';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat } from '@/lib/use-format';
import type { OfferShortcut, OfferShortcuts } from '@/types/dashboard';

interface UsualOffersRowProps {
  data: OfferShortcuts | undefined;
  isLoading: boolean;
  error: unknown;
  isFetching: boolean;
  onRetry: () => void;
  /** The owner has several shops: each card names its own. */
  multiShop: boolean;
  /** Why nothing here can be put on sale now (shop not approved, suspended), or null. */
  blockedReason: string | null;
  onReactivate: (offer: OfferShortcut) => void;
  onRepeatYesterday: () => void;
}

const SKELETON_CARDS = [0, 1, 2, 3] as const;
const REASON_ID = 'usual-offers-blocked-reason';
const REPEAT_REASON_ID = 'repeat-yesterday-reason';

/**
 * "Your usual offers": what the server ranks as this shop's habits (at most
 * four; the server decides how many), each one Reactivate away from today, and
 * "Repeat yesterday" for the whole of yesterday at once.
 */
export function UsualOffersRow({
  data,
  isLoading,
  error,
  isFetching,
  onRetry,
  multiShop,
  blockedReason,
  onReactivate,
  onRepeatYesterday,
}: UsualOffersRowProps) {
  const tm = useTranslations('dashboard.merchantOffers');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const showSkeleton = useShowAfterDelay(isLoading);

  const yesterdayCount = data?.yesterday.length ?? 0;
  const repeatReason = data && yesterdayCount === 0 ? tm('repeatNoneYesterday') : null;
  const repeatDisabled = !data || yesterdayCount === 0 || blockedReason !== null;

  let body: React.ReactNode;
  if (isLoading) {
    body = (
      <div
        className={cn(
          'grid grid-cols-1 gap-md sm:grid-cols-2 lg:grid-cols-4',
          !showSkeleton && 'opacity-0',
        )}
        aria-busy='true'
        aria-hidden={!showSkeleton}
        data-testid='usual-offers-skeleton'
      >
        {SKELETON_CARDS.map(i => (
          <Skeleton key={i} className='h-28 rounded-lg' />
        ))}
      </div>
    );
  } else if (error) {
    // The heading says the row did not load; under it only the server's own
    // words ('' when none came) and its reference.
    const { message, reference } = failureCopy(error, '');
    body = (
      <div role='alert' className='rounded-lg border border-red-200 bg-red-50 px-lg py-md'>
        <p className='text-sm font-medium text-red-700'>{tm('usualError')}</p>
        {message !== '' && <p className='text-xs text-red-500 mt-xs'>{message}</p>}
        <FailureReference reference={reference} className='mt-xs' />
        <Button
          variant='outline'
          size='sm'
          className='mt-sm'
          onClick={onRetry}
          disabled={isFetching}
        >
          <RefreshCw className={cn(isFetching && 'motion-safe:animate-spin')} aria-hidden='true' />
          {tCommon('retry')}
        </Button>
      </div>
    );
  } else if (!data || data.usual.length === 0) {
    body = <p className='text-xs text-slate-500'>{tm('usualEmpty')}</p>;
  } else {
    body = (
      <ul className='grid grid-cols-1 gap-md sm:grid-cols-2 lg:grid-cols-4'>
        {data.usual.map(offer => (
          <UsualOfferCard
            key={offer.id}
            offer={offer}
            multiShop={multiShop}
            blocked={blockedReason !== null}
            onReactivate={onReactivate}
          />
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby='usual-offers-title' className='space-y-md'>
      <div className='flex items-start justify-between gap-md flex-wrap'>
        <div>
          <h2 id='usual-offers-title' className='text-base font-semibold text-slate-900'>
            {tm('usualTitle')}
          </h2>
          {blockedReason !== null && (
            <p id={REASON_ID} className='text-xs text-amber-700 mt-xxs'>
              {blockedReason}
            </p>
          )}
        </div>
        <div className='flex flex-col items-end gap-xxs'>
          <Button
            variant='outline'
            size='sm'
            onClick={onRepeatYesterday}
            disabled={repeatDisabled}
            // A blocked shop's reason is the one under the title.
            {...(blockedReason !== null
              ? { 'aria-describedby': REASON_ID }
              : repeatReason !== null
                ? { 'aria-describedby': REPEAT_REASON_ID }
                : {})}
          >
            <Repeat aria-hidden='true' />
            {tm('repeatYesterday')}
          </Button>
          {repeatReason !== null && blockedReason === null && (
            <p id={REPEAT_REASON_ID} className='text-xs text-slate-500'>
              {repeatReason}
            </p>
          )}
        </div>
      </div>
      {body}
    </section>
  );
}

interface UsualOfferCardProps {
  offer: OfferShortcut;
  multiShop: boolean;
  blocked: boolean;
  onReactivate: (offer: OfferShortcut) => void;
}

function UsualOfferCard({ offer, multiShop, blocked, onReactivate }: UsualOfferCardProps) {
  const tm = useTranslations('dashboard.merchantOffers');
  const fmt = useFormat();
  const [imageFailed, setImageFailed] = useState(false);
  const { originalPrice, discountedPrice, currency } = offer.pricing;

  return (
    <li className='flex flex-col gap-sm rounded-lg border border-border bg-white p-md shadow-sm'>
      <div className='flex items-start gap-sm'>
        <div className='h-12 w-12 shrink-0 overflow-hidden rounded-md bg-slate-100 flex items-center justify-center'>
          {offer.image && !imageFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={offer.image}
              alt=''
              className='h-full w-full object-cover'
              onError={() => setImageFailed(true)}
            />
          ) : (
            <Package className='h-5 w-5 text-slate-400' aria-hidden='true' />
          )}
        </div>
        <div className='min-w-0 flex-1'>
          <p className='truncate text-sm font-semibold text-slate-900'>{offer.title}</p>
          {multiShop && (
            <p className='truncate text-xs text-slate-500'>{offer.establishment.name}</p>
          )}
          <p className='text-xs tabular-nums'>
            <span className='font-semibold text-slate-900'>
              {fmt.money(discountedPrice, currency)}
            </span>{' '}
            <span className='text-slate-400 line-through'>
              {fmt.money(originalPrice, currency)}
            </span>
          </p>
        </div>
      </div>
      <p className='text-xs text-slate-600'>
        {tm('usualLastQuantity', { count: offer.totalQuantity })} ·{' '}
        {tm('usualComebacks', { count: offer.comebackCount })}
      </p>
      <Button
        size='sm'
        onClick={() => onReactivate(offer)}
        disabled={blocked}
        aria-label={tm('usualReactivateLabel', { title: offer.title })}
        {...(blocked ? { 'aria-describedby': REASON_ID } : {})}
      >
        <RotateCcw aria-hidden='true' />
        {tm('reactivate')}
      </Button>
    </li>
  );
}
