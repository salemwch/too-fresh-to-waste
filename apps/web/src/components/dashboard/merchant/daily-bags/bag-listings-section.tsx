'use client';

import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { PenLine, Plus, Power, PowerOff, RefreshCw, ShoppingBag } from 'lucide-react';
import { cn } from '@foodwaste/ui';

import { FailureReference } from '@/components/failure-reference';
import { OfferThumbnail } from '@/components/photo/OfferThumbnail';
import { Button } from '@/components/ui/button';
import {
  isDailyBagsOff,
  useBagListingChange,
  useBagListings,
  useBagShop,
} from '@/hooks/use-daily-bags';
import { actionErrorToast } from '@/lib/action-error-toast';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { useFormat } from '@/lib/use-format';
import type { BagListing } from '@/services/availability.service';

import { BagListingForm } from './bag-listing-form';
import { BagPhotoReminder } from './bag-photo';

/** One toast for a failed switch on or off, taken down by the next that goes through. */
const listingActionError = actionErrorToast('bag-listing-action-error');

/** Each listing status's badge, the merchant offer card's palette (`offer-status.ts`). */
const STATUS_BADGE: Readonly<Record<BagListing['status'], string>> = Object.freeze({
  setup_needed: 'bg-amber-50 text-amber-700 border-amber-200',
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  inactive: 'bg-slate-100 text-slate-500 border-slate-200',
});

/** The form's target: closed, a new bag, or one of the shop's. */
type Editing = { listing: BagListing | null } | null;

/**
 * The Offers page's Surprise Bags: the shop's bags, set up once and put on
 * sale day after day from their week. List, set up, change, switch off and
 * on. Hidden while the feature is switched off (`DAILY_BAGS_UNAVAILABLE`).
 */
export function BagListingsSection() {
  const t = useTranslations('dashboard.bagListings');
  const tCommon = useTranslations('common');
  const failureCopy = useFailureCopy();
  const fmt = useFormat();
  const bagShop = useBagShop();
  const shopId = bagShop.shop?._id;
  const query = useBagListings(shopId);
  const change = useBagListingChange(shopId ?? '');
  const [editing, setEditing] = useState<Editing>(null);
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  const close = useCallback(() => setEditing(null), []);

  const { mutate } = change;
  const callbacks = useMemo(
    () => ({
      onSuccess: listingActionError.clear,
      onError: (error: unknown) => {
        const { message, reference } = failureCopy(error, t('actionFailed'));
        listingActionError.show(message, reference);
      },
    }),
    [failureCopy, t],
  );
  const pending = change.isPending ? change.variables : undefined;
  const busyListing = pending && pending.action !== 'create' ? pending.listingId : null;

  if (bagShop.isLoading || (shopId !== undefined && query.isLoading)) {
    return <div aria-hidden='true' className='h-28 rounded-xl bg-slate-100 animate-pulse' />;
  }
  if (!bagShop.isError && shopId === undefined) return null;
  if (query.isError && isDailyBagsOff(query.error)) return null;

  const loadError = bagShop.isError ? bagShop.error : query.isError ? query.error : null;
  if (loadError !== null) {
    const failure = failureCopy(loadError, '');
    return (
      <section
        role='alert'
        className='rounded-xl border border-red-200 bg-red-50 px-xl py-lg text-center'
      >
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

  const listings = query.data ?? [];

  return (
    <section
      aria-labelledby='bag-listings-title'
      className='rounded-xl border border-slate-200 bg-white p-lg space-y-md'
    >
      {editing && shopId && (
        <BagListingForm establishmentId={shopId} listing={editing.listing} onClose={close} />
      )}

      <div className='flex items-start justify-between gap-md flex-wrap'>
        <div>
          <h2 id='bag-listings-title' className='font-heading text-lg text-primary-500'>
            {t('title')}
          </h2>
          <p className='text-xs text-slate-500 mt-xxs'>{t('subtitle')}</p>
        </div>
        <Button size='sm' variant='outline' onClick={() => setEditing({ listing: null })}>
          <Plus aria-hidden='true' />
          {t('add')}
        </Button>
      </div>

      {listings.length === 0 ? (
        <div className='flex flex-col items-center text-center gap-sm py-md'>
          <ShoppingBag size={40} aria-hidden='true' className='text-primary-500/40' />
          <p className='font-heading text-md text-primary-500'>{t('empty')}</p>
          <p className='text-xs text-slate-500 max-w-xs'>{t('emptyHint')}</p>
        </div>
      ) : (
        <ul className='space-y-sm'>
          {listings.map(listing => {
            const busy = busyListing === listing.id;
            const price = listing.pricing
              ? fmt.money(listing.pricing.discountedPrice, listing.pricing.currency)
              : null;
            return (
              <li
                key={listing.id}
                className='flex flex-wrap items-center justify-between gap-sm rounded-lg border border-slate-200 p-md'
              >
                <div className='flex min-w-0 items-start gap-sm'>
                  {/* The bag's photo, else the shop's, else the cover (§13.18) */}
                  <OfferThumbnail
                    photo={listing.image}
                    shop={bagShop.shop}
                    size='sm'
                    className='border border-slate-200'
                    alt={t('photoAlt', { name: listing.name ?? t('finish') })}
                  />
                  <div className='min-w-0 space-y-xxs'>
                    <div className='flex items-center gap-sm flex-wrap'>
                      <p className='text-sm font-semibold text-slate-900 truncate'>
                        {listing.status === 'setup_needed'
                          ? t('finish')
                          : (listing.name ?? t('finish'))}
                      </p>
                      {listing.isDefault && (
                        <span className='rounded-full border border-primary-500/20 bg-primary/10 px-sm py-xxs text-xs font-semibold text-primary-500'>
                          {t('defaultBadge')}
                        </span>
                      )}
                      <span
                        className={cn(
                          'rounded-full border px-sm py-xxs text-xs font-semibold',
                          STATUS_BADGE[listing.status],
                        )}
                      >
                        {t(`status.${listing.status}`)}
                      </span>
                    </div>
                    <p className='text-xs text-slate-500'>
                      {[
                        price,
                        listing.pickupWindow
                          ? t('pickup', {
                              start: listing.pickupWindow.start,
                              end: listing.pickupWindow.end,
                            })
                          : null,
                        listing.saleTime
                          ? t(listing.autoPublish ? 'automatic' : 'asksEveryDay', {
                              time: listing.saleTime,
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {!listing.image && <BagPhotoReminder>{t('photoReminder')}</BagPhotoReminder>}
                  </div>
                </div>
                <div className='flex items-center gap-sm'>
                  <Button
                    size='sm'
                    variant={listing.status === 'setup_needed' ? 'default' : 'outline'}
                    disabled={busy}
                    onClick={() => setEditing({ listing })}
                  >
                    <PenLine aria-hidden='true' />
                    {listing.status === 'setup_needed' ? t('finish') : t('edit')}
                  </Button>
                  {listing.status === 'active' && (
                    <Button
                      size='sm'
                      variant='outline'
                      disabled={busy}
                      onClick={() =>
                        mutate({ action: 'deactivate', listingId: listing.id }, callbacks)
                      }
                    >
                      <PowerOff aria-hidden='true' />
                      {t('deactivate')}
                    </Button>
                  )}
                  {listing.status === 'inactive' && (
                    <Button
                      size='sm'
                      variant='outline'
                      disabled={busy}
                      onClick={() =>
                        mutate({ action: 'activate', listingId: listing.id }, callbacks)
                      }
                    >
                      <Power aria-hidden='true' />
                      {t('activate')}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
