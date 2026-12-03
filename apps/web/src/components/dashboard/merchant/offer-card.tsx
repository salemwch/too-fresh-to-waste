'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  PenLine,
  Trash2,
  RotateCcw,
  Zap,
  Lock,
  CircleAlert,
  Pause,
  Play,
  CalendarClock,
} from 'lucide-react';
import { OfferStatus } from '@foodwaste/shared';
import { cn } from '@foodwaste/ui';
import type { MerchantOffer } from '@/types/dashboard';
import { MISSING_COUNT, useFormat } from '@/lib/use-format';

import { useOfferTypeLabel } from '../use-offer-type-label';

import { MERCHANT_OFFER_STATUS, merchantOfferStatusOf } from './offer-status';

// ─── Constants ───────────────────────────────────────────────────────────────

/** The statuses whose card is dimmed: nothing is on sale and nothing will be on its own. */
const DIMMED: ReadonlySet<OfferStatus> = new Set([
  OfferStatus.EXPIRED,
  OfferStatus.CANCELLED,
  OfferStatus.SOLD_OUT,
  OfferStatus.SUSPENDED,
]);

/** A badge for a status the API sent that is no offer status (none today). */
const UNKNOWN_BADGE = 'bg-slate-100 text-slate-600 border-slate-200';

const PROGRESS_COLOR: Record<string, string> = {
  available: 'bg-emerald-500',
  low_stock: 'bg-amber-400',
  sold_out: 'bg-red-400',
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function pickupLabel(offer: MerchantOffer, today: string, tomorrow: string): string {
  const slot = offer.pickupTimeSlots?.[0];
  if (!slot) return '';
  const day = offer.isPickupToday ? today : offer.isPickupTomorrow ? tomorrow : '';
  return [day, `${slot.startTime} - ${slot.endTime}`].filter(Boolean).join(' · ');
}

// ─── Props ───────────────────────────────────────────────────────────────────

interface OfferCardProps {
  offer: MerchantOffer;
  isEstablishmentApproved: boolean;
  isPending: boolean;
  onPublish: () => void;
  onMarkSoldOut: () => void;
  onCancelOffer: () => void;
  onDelete: () => void;
  onReactivate: () => void;
  onEdit: () => void;
  /** Takes an active offer off sale for now (`PATCH /offers/:id/pause`). */
  onPause: () => void;
  /** Puts a paused offer back on sale (`PATCH /offers/:id/resume`). */
  onResume: () => void;
}

// ─── Component ───────────────────────────────────────────────────────────────

export function OfferCard({
  offer,
  isEstablishmentApproved,
  isPending,
  onPublish,
  onMarkSoldOut,
  onCancelOffer,
  onDelete,
  onReactivate,
  onEdit,
  onPause,
  onResume,
}: OfferCardProps) {
  const t = useTranslations('dashboard.merchantOffers');
  const fmt = useFormat();
  const offerTypeLabel = useOfferTypeLabel();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [imgError, setImgError] = useState(false);

  const status = merchantOfferStatusOf(offer.status);
  const view = status ? MERCHANT_OFFER_STATUS[status] : null;

  const isDraft = status === OfferStatus.DRAFT;
  const isInactive = status !== null && DIMMED.has(status);

  // Revenue: only if soldQuantity is available from the backend
  const revenue =
    offer.soldQuantity != null ? offer.soldQuantity * offer.pricing.discountedPrice : null;

  // Progress bar %
  const soldPct =
    offer.soldQuantity != null && offer.totalQuantity != null && offer.totalQuantity > 0
      ? Math.round((offer.soldQuantity / offer.totalQuantity) * 100)
      : null;

  const pickup = pickupLabel(offer, t('today'), t('tomorrow'));
  const typeLabel = offerTypeLabel(offer.type);

  // ── Shared button styles ────────────────────────────────────────────────
  const btn =
    'inline-flex items-center gap-1.5 h-6 px-md rounded-full text-[11px] font-semibold transition-all disabled:opacity-40 disabled:cursor-not-allowed';
  const prim = 'bg-primary text-white hover:opacity-90 active:scale-[0.97]';
  const sec =
    'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 active:scale-[0.97]';
  const warn =
    'bg-white border border-amber-200 text-amber-700 hover:bg-amber-50 active:scale-[0.97]';
  const dang = 'bg-white border border-red-200 text-red-500 hover:bg-red-50 active:scale-[0.97]';
  const ghost = 'bg-slate-100 border border-slate-200 text-slate-400 cursor-not-allowed';

  /*
   * A render helper, not a component.
   *
   * Declared inside OfferCard and rendered as <Actions />, React saw a new
   * component type on every parent render and remounted the whole action bar -
   * losing focus and any transition mid-flight. It holds no state and calls no
   * hooks, so calling it as a plain function inlines the same JSX with none of
   * that. Extracting it to module scope would mean threading eight props
   * through for no benefit.
   */
  function renderActions() {
    // A status the API added later (none today) gets no action.
    if (status === null) return null;

    const deleteButton = (
      <button
        type='button'
        onClick={() => setConfirmDelete(true)}
        className={cn(btn, dang, 'ms-auto')}
        aria-label={t('card.delete')}
      >
        <Trash2 className='h-3 w-3' />
      </button>
    );

    switch (status) {
      case OfferStatus.DRAFT:
        return (
          <>
            {isEstablishmentApproved ? (
              <button
                type='button'
                disabled={isPending}
                onClick={onPublish}
                className={cn(btn, prim)}
              >
                <Zap className='h-3 w-3' /> {t('card.publishNow')}
              </button>
            ) : (
              <button type='button' disabled className={cn(btn, ghost)}>
                <Lock className='h-3 w-3' /> {t('card.publishNeedsApproval')}
              </button>
            )}
            <button type='button' onClick={onEdit} className={cn(btn, sec)}>
              <PenLine className='h-3 w-3' /> {t('card.edit')}
            </button>
            {deleteButton}
          </>
        );

      case OfferStatus.ACTIVE:
        return (
          <>
            <button
              type='button'
              disabled={isPending}
              onClick={onMarkSoldOut}
              className={cn(btn, warn)}
            >
              {t('card.markSoldOut')}
            </button>
            {/* Reversible, so one tap and no confirmation: Resume undoes it. */}
            <button type='button' disabled={isPending} onClick={onPause} className={cn(btn, sec)}>
              <Pause className='h-3 w-3' /> {t('card.pause')}
            </button>
            <button
              type='button'
              disabled={isPending}
              onClick={() => setConfirmCancel(true)}
              className={cn(btn, sec)}
            >
              {t('card.stopSales')}
            </button>
            <button type='button' onClick={onEdit} className={cn(btn, sec)}>
              <PenLine className='h-3 w-3' /> {t('card.edit')}
            </button>
            {deleteButton}
          </>
        );

      case OfferStatus.PAUSED:
        return (
          <>
            <button type='button' disabled={isPending} onClick={onResume} className={cn(btn, prim)}>
              <Play className='h-3 w-3' /> {t('card.resume')}
            </button>
            <span className='text-[11px] text-slate-600'>{t('card.pausedNote')}</span>
            {deleteButton}
          </>
        );

      case OfferStatus.SOLD_OUT:
      case OfferStatus.EXPIRED:
      case OfferStatus.CANCELLED:
        return (
          <>
            <button
              type='button'
              disabled={isPending}
              onClick={onReactivate}
              className={cn(btn, prim)}
            >
              <RotateCcw className='h-3 w-3' /> {t('reactivate')}
            </button>
            {deleteButton}
          </>
        );

      case OfferStatus.SUSPENDED:
        return (
          <>
            <span className='flex items-center gap-1.5 text-[11px] text-rose-600'>
              <CircleAlert className='h-3.5 w-3.5 shrink-0' />
              {t('card.suspendedNote')}
            </span>
            {deleteButton}
          </>
        );

      default: {
        // Every status is handled above; a new one fails to compile here.
        const unhandled: never = status;
        return unhandled;
      }
    }
  }

  return (
    <div
      className={cn(
        'bg-white rounded-xl border overflow-hidden',
        'transition-shadow duration-150 hover:shadow-md',
        isDraft
          ? 'border-red-300 border-dashed border-2 hover:border-red-400'
          : 'border-slate-200 hover:border-slate-300',
        isInactive && 'opacity-75',
      )}
    >
      {/* ── Draft banner ── */}
      {isDraft && (
        <div className='flex items-center gap-1.5 px-lg py-1.5 bg-red-50 border-b border-dashed border-red-200'>
          <CircleAlert className='h-3 w-3 text-red-500 shrink-0' />
          <span className='text-[11px] font-semibold text-red-600'>{t('card.draftBanner')}</span>
        </div>
      )}

      {/* ── Card body ── */}
      <div className='flex gap-lg p-lg'>
        {/* Image */}
        <div className='w-[72px] h-[72px] shrink-0 rounded-lg overflow-hidden border border-slate-200 bg-slate-100'>
          {offer.image && !imgError ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={offer.image}
              alt={offer.title}
              className={cn('w-full h-full object-cover', isInactive && 'grayscale-[30%]')}
              onError={() => setImgError(true)}
            />
          ) : (
            <div className='w-full h-full flex items-center justify-center bg-primary/10'>
              <span className='text-lg font-bold text-primary'>
                {offer.title.charAt(0).toUpperCase()}
              </span>
            </div>
          )}
        </div>

        {/* Content */}
        <div className='flex-1 min-w-0'>
          {/* Row 1 - Title + status badge */}
          <div className='flex items-start justify-between gap-sm min-w-0'>
            <p className='text-sm font-bold text-slate-900 leading-tight truncate'>{offer.title}</p>
            <span
              className={cn(
                'shrink-0 flex items-center gap-xs px-sm py-xxs rounded-full text-[10px] font-bold border',
                view?.badge ?? UNKNOWN_BADGE,
              )}
            >
              <span className='h-1.5 w-1.5 rounded-full bg-current' />
              {view ? t(view.badgeKey) : MISSING_COUNT}
            </span>
          </div>

          {/* A day of one of the shop's Surprise Bags, not an offer made by hand */}
          {offer.listingId && (
            <p className='mt-xxs inline-flex items-center gap-xs rounded-full border border-primary-500/20 bg-primary/10 px-sm py-xxs text-[10px] font-bold text-primary-500'>
              <CalendarClock className='h-3 w-3' aria-hidden='true' />
              {t('card.dailyBag')}
            </p>
          )}

          {/* Row 2 - Type · pickup */}
          <p className='text-xs text-slate-500 mt-xxs truncate'>
            {typeLabel}
            {typeLabel && pickup && <> &middot; </>}
            {pickup}
          </p>

          {/* Row 3 - Pricing + bags left */}
          <div className='flex items-center gap-sm mt-1.5 flex-wrap'>
            <span className='font-display font-bold text-sm text-white bg-primary-500 px-2.5 py-xxs rounded-full tabular-nums'>
              {fmt.money(offer.pricing.discountedPrice)}
            </span>
            <span className='text-xs text-slate-400 line-through tabular-nums'>
              {fmt.money(offer.pricing.originalPrice)}
            </span>
            <span className='px-sm py-xxs rounded-full bg-primary-500/10 text-[11px] font-bold text-primary-500 border border-primary-500/20'>
              -{offer.pricing.discountPercentage}%
            </span>
            {offer.soldQuantity != null && offer.totalQuantity != null ? (
              <span className='text-xs text-slate-500 tabular-nums'>
                📦 {t('card.sold', { sold: offer.soldQuantity, total: offer.totalQuantity })}
              </span>
            ) : (
              <span className='text-xs text-slate-500 tabular-nums'>
                📦 {t('card.bagsLeft', { count: offer.availableQuantity })}
              </span>
            )}
            {offer.ctaState === 'low_stock' && (
              <span className='px-1.5 py-xxs rounded-full text-[10px] font-bold bg-amber-50 text-amber-600 border border-amber-200'>
                {t('card.lowStock')}
              </span>
            )}
          </div>

          {/* Row 4 - Revenue */}
          {revenue !== null && (
            <div className='mt-xs'>
              <span className='text-xs font-semibold text-emerald-700 tabular-nums'>
                💰 {t('card.earned', { amount: fmt.money(revenue) })}
              </span>
            </div>
          )}

          {/* Progress bar - only when we have exact numbers */}
          {soldPct !== null && (
            <div className='mt-2.5 h-1.5 rounded-full bg-slate-100 overflow-hidden'>
              <div
                className={cn(
                  'h-full rounded-full transition-all duration-500',
                  PROGRESS_COLOR[offer.ctaState] ?? 'bg-emerald-500',
                )}
                style={{ width: `${soldPct}%` }}
              />
            </div>
          )}
        </div>
      </div>

      {/* ── Action bar ── */}
      <div className='flex items-center gap-sm px-lg py-2.5 border-t border-slate-100 bg-slate-50/60 flex-wrap'>
        {renderActions()}
      </div>

      {/* ── Inline delete confirm ── */}
      {confirmDelete && (
        <div className='flex items-center justify-between gap-md px-lg py-md bg-red-50 border-t border-red-200'>
          <p className='text-xs text-red-700 font-medium'>{t('card.deleteConfirm')}</p>
          <div className='flex gap-sm'>
            <button
              type='button'
              onClick={() => setConfirmDelete(false)}
              className={cn(btn, sec, 'text-[11px]')}
            >
              {t('card.keepIt')}
            </button>
            <button
              type='button'
              onClick={() => {
                setConfirmDelete(false);
                onDelete();
              }}
              className='inline-flex items-center h-6 px-md rounded-full text-[11px] font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors'
            >
              {t('card.confirmDelete')}
            </button>
          </div>
        </div>
      )}

      {/* ── Inline stop-sales confirm ── */}
      {confirmCancel && (
        <div className='flex items-center justify-between gap-md px-lg py-md bg-amber-50 border-t border-amber-200'>
          <p className='text-xs text-amber-800 font-medium'>{t('card.stopConfirm')}</p>
          <div className='flex gap-sm'>
            <button
              type='button'
              onClick={() => setConfirmCancel(false)}
              className={cn(btn, sec, 'text-[11px]')}
            >
              {t('card.keepLive')}
            </button>
            <button
              type='button'
              onClick={() => {
                setConfirmCancel(false);
                onCancelOffer();
              }}
              className='inline-flex items-center h-6 px-md rounded-full text-[11px] font-semibold bg-amber-600 text-white hover:bg-amber-700 transition-colors'
            >
              {t('card.confirmStop')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
