'use client';

import { useCallback, useState, useMemo, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import { cn } from '@foodwaste/ui';
import {
  UNTIL_TIMES,
  availableFromTimes,
  deriveUntilFromOffer,
  untilHasPassed,
} from '@/components/dashboard/merchant/reactivate-window';
import { TUNIS_TIME_ZONE, clockTime, tunisNow, tunisWallTime } from '@/lib/tunis-clock';
import type { ReactivateOfferPayload, MerchantOffer } from '@/types/dashboard';
import { MISSING_COUNT } from '@/lib/format';

/**
 * The single-offer reactivate dialog: a new window, price and quantity for an
 * offer that ended. Opened from an offer card, a usual-offer card, and a row
 * of the Repeat yesterday dialog (its Edit).
 *
 * Today, now and the windows are read on the Tunisia clock and sent as Tunisia
 * wall times with `timezone: 'Africa/Tunis'`; the server converts them
 * (Luxon). "Right now" is sent as the real instant.
 */

const REACTIVATE_DISCOUNT_OPTIONS = [40, 50, 55, 60, 65, 70, 80, 90] as const;

/** Today's From marks start this long after now. */
const FROM_BUFFER_MINUTES = 30;

const PRESET_KEYS = [
  { i18nKey: 'presetLunch', from: '12:00', until: '14:00' },
  { i18nKey: 'presetDinner', from: '18:00', until: '21:00' },
  { i18nKey: 'presetAllDay', from: '08:00', until: '22:00' },
] as const;

/** What the dialog reads from an offer: an offer card's offer or a shortcut both carry it. */
export type ReactivatableOffer = Pick<
  MerchantOffer,
  'id' | 'title' | 'pricing' | 'totalQuantity' | 'pickupTimeSlots'
>;

export interface ReactivateModalProps {
  offer: ReactivatableOffer;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (payload: ReactivateOfferPayload) => void;
}

export function ReactivateModal({ offer, isPending, onClose, onConfirm }: ReactivateModalProps) {
  const t = useTranslations('dashboard');
  // Opens on "today, starting now, for as long as this offer ran last time", so
  // the common case is read-and-confirm rather than re-entering the same values.
  const [day, setDay] = useState<'today' | 'tomorrow'>('today');
  const [pickupFrom, setFrom] = useState('now');
  const [pickupUntil, setUntil] = useState(() => deriveUntilFromOffer(offer));
  const [quantity, setQty] = useState(offer.totalQuantity ?? 5);
  const [rawOriginalPrice, setRawOriginalPrice] = useState(offer.pricing.originalPrice.toFixed(3));
  const [discount, setDiscount] = useState<number>(() => {
    const { originalPrice: op, discountedPrice: dp } = offer.pricing;
    if (op <= 0) return 50;
    const pct = Math.round(((op - dp) / op) * 100);
    return REACTIVATE_DISCOUNT_OPTIONS.reduce((prev, curr) =>
      Math.abs(curr - pct) < Math.abs(prev - pct) ? curr : prev,
    );
  });

  const parsedOriginalPrice = parseFloat(rawOriginalPrice) || 0;
  const discountedPrice = parsedOriginalPrice > 0 ? parsedOriginalPrice * (1 - discount / 100) : 0;
  const saving = parsedOriginalPrice - discountedPrice;

  const fromOptions = useMemo(() => availableFromTimes(day, FROM_BUFFER_MINUTES), [day]);

  // Midnight ('00:00') overflows to the next day, so it is never in the past.
  const untilInPast = useMemo(
    () => day === 'today' && untilHasPassed(pickupUntil),
    [day, pickupUntil],
  );

  // While the reactivation is in flight the dialog stays: closing it would let
  // the same offer be sent again (another card, a Repeat yesterday run) before
  // the first answer is known.
  const requestClose = useCallback(() => {
    if (!isPending) onClose();
  }, [isPending, onClose]);

  // Escape closes it, as any dialog should, and as the backdrop's click handler
  // cannot offer a keyboard user.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [requestClose]);

  /*
   * Correct a stale From value when the day changes.
   *
   * Adjusted during render: the <select> already shows the new day's first
   * option while React holds the old value, so an effect corrected it a commit
   * after the mismatch was painted. Doing it here also retires the
   * exhaustive-deps suppression, since the comparison is explicit.
   */
  const [lastDay, setLastDay] = useState(day);
  if (lastDay !== day) {
    setLastDay(day);
    if (day === 'today') {
      if (pickupFrom !== 'now' && !fromOptions.includes(pickupFrom)) setFrom('now');
    } else if (pickupFrom === 'now' || !fromOptions.includes(pickupFrom)) {
      setFrom(fromOptions[0] ?? '12:00');
    }
  }

  function applyPreset(preset: (typeof PRESET_KEYS)[number]) {
    const available = availableFromTimes(day, FROM_BUFFER_MINUTES);
    setFrom(available.includes(preset.from) ? preset.from : (available[0] ?? preset.from));
    setUntil(preset.until);
  }

  function handleConfirm() {
    const overflow = pickupUntil === '00:00';
    // One instant for the whole payload, so the day and the slot agree.
    const nowSnap = new Date();
    const resolvedFrom = pickupFrom === 'now' ? clockTime(tunisNow(nowSnap).minutes) : pickupFrom;
    onConfirm({
      availableFrom:
        pickupFrom === 'now'
          ? nowSnap.toISOString()
          : tunisWallTime(day, pickupFrom, false, nowSnap),
      availableUntil: tunisWallTime(day, pickupUntil, overflow, nowSnap),
      pickupTimeSlots: [{ startTime: resolvedFrom, endTime: pickupUntil }],
      totalQuantity: quantity,
      timezone: TUNIS_TIME_ZONE,
      isPickupToday: day === 'today',
      isPickupTomorrow: day === 'tomorrow',
      pricing: {
        originalPrice: parseFloat(parsedOriginalPrice.toFixed(3)),
        discountedPrice: parseFloat(discountedPrice.toFixed(3)),
      },
    });
  }

  const canConfirm =
    parsedOriginalPrice > 0 &&
    !untilInPast &&
    (day === 'tomorrow' || fromOptions.length > 0 || pickupFrom === 'now');

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center p-lg'>
      {/* A button rather than a div with onClick: dismissing by backdrop has to
          be reachable without a mouse, and Escape above covers the keyboard. */}
      <button
        type='button'
        aria-label={t('merchantOffers.cancel')}
        onClick={requestClose}
        className='absolute inset-0 bg-black/40 backdrop-blur-sm'
      />
      <div
        role='dialog'
        aria-modal='true'
        aria-label={t('merchantOffers.reactivateTitle')}
        className='relative bg-white rounded-2xl shadow-2xl w-full max-w-sm flex flex-col max-h-[90vh]'
      >
        {/* Header */}
        <div className='flex items-center justify-between px-xl py-md border-b border-slate-100 shrink-0'>
          <div>
            <p className='text-sm font-bold text-slate-900'>
              {t('merchantOffers.reactivateTitle')}
            </p>
            <p className='text-xs text-slate-500 mt-xxs truncate max-w-[220px]'>{offer.title}</p>
          </div>
          <button
            type='button'
            onClick={requestClose}
            disabled={isPending}
            aria-label={t('merchantOffers.cancel')}
            className='rounded-full p-1.5 hover:bg-slate-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
          >
            <X className='h-4 w-4 text-slate-500' aria-hidden='true' />
          </button>
        </div>

        <div className='px-xl py-md space-y-2.5 overflow-y-auto flex-1'>
          {/* Day toggle */}
          <div>
            <p className='text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-xs'>
              {t('merchantOffers.pickupDay')}
            </p>
            <div className='flex gap-sm'>
              {(['today', 'tomorrow'] as const).map(d => (
                <button
                  key={d}
                  type='button'
                  onClick={() => setDay(d)}
                  className={cn(
                    'flex-1 py-xs rounded-lg text-xs font-semibold border transition-all',
                    day === d
                      ? 'bg-primary text-white border-primary'
                      : 'bg-white text-slate-600 border-slate-200 hover:border-primary/40',
                  )}
                >
                  {d === 'today' ? t('merchantOffers.today') : t('merchantOffers.tomorrow')}
                </button>
              ))}
            </div>
            {day === 'today' && fromOptions.length === 0 && (
              <p className='text-[10px] text-amber-600 mt-1.5'>
                {t('merchantOffers.noSlotsToday')}
              </p>
            )}
          </div>

          {/* Quick presets */}
          <div>
            <p className='text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-xs'>
              {t('merchantOffers.quickPresets')}
            </p>
            <div className='flex gap-sm'>
              {PRESET_KEYS.map(p => {
                const resolvedFrom = fromOptions.includes(p.from)
                  ? p.from
                  : (fromOptions[0] ?? p.from);
                const isActive = pickupFrom === resolvedFrom && pickupUntil === p.until;
                return (
                  <button
                    key={p.i18nKey}
                    type='button'
                    onClick={() => applyPreset(p)}
                    className={cn(
                      'flex-1 flex flex-col items-center rounded-lg border py-xs px-xs transition-all',
                      isActive
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-primary/30',
                    )}
                  >
                    <span className='text-[11px] font-semibold leading-none'>
                      {t(`merchantOffers.${p.i18nKey}`)}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] mt-xxs tabular-nums',
                        isActive ? 'text-primary/70' : 'text-slate-400',
                      )}
                    >
                      {p.from}–{p.until}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* From / Until selects - always visible */}
          <div className='flex gap-md'>
            <div className='flex-1'>
              <label className='text-[10px] font-semibold text-slate-500 block mb-xs'>
                {t('merchantOffers.from')}
              </label>
              <select
                value={pickupFrom}
                onChange={e => setFrom(e.target.value)}
                className='w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30'
              >
                {day === 'today' && <option value='now'>{t('merchantOffers.rightNow')}</option>}
                {fromOptions.map(tm => (
                  <option key={tm} value={tm}>
                    {tm}
                  </option>
                ))}
              </select>
            </div>
            <div className='flex-1'>
              <label className='text-[10px] font-semibold text-slate-500 block mb-xs'>
                {t('merchantOffers.until')}
              </label>
              <select
                value={pickupUntil}
                onChange={e => setUntil(e.target.value)}
                className={cn(
                  'w-full rounded-lg border bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2',
                  untilInPast
                    ? 'border-red-400 focus:ring-red-300'
                    : 'border-slate-200 focus:ring-primary/30',
                )}
              >
                {UNTIL_TIMES.map(tm => (
                  <option key={tm} value={tm}>
                    {tm === '00:00' ? t('merchantOffers.midnight') : tm}
                  </option>
                ))}
              </select>
              {untilInPast && (
                <p className='text-[10px] text-red-500 mt-xs'>{t('merchantOffers.untilInPast')}</p>
              )}
            </div>
          </div>

          {/* Live summary */}
          <p className='text-[11px] font-medium text-slate-600 tabular-nums'>
            {day === 'today' ? t('merchantOffers.today') : t('merchantOffers.tomorrow')} ·{' '}
            {pickupFrom === 'now' ? t('merchantOffers.rightNow') : pickupFrom} –{' '}
            {pickupUntil === '00:00' ? t('merchantOffers.midnight') : pickupUntil}
          </p>

          {/* Pricing */}
          <div>
            <p className='text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-xs'>
              {t('merchantOffers.pricing')}
            </p>
            <div className='space-y-1.5'>
              {/* Original price */}
              <div className='space-y-xs'>
                <p className='text-[10px] text-slate-400'>{t('merchantOffers.originalPrice')}</p>
                <div className='flex gap-xs'>
                  <span className='flex h-7 items-center rounded-md border border-slate-200 bg-slate-100 px-sm text-[11px] font-semibold text-slate-500 shrink-0 select-none'>
                    TND
                  </span>
                  <input
                    type='text'
                    inputMode='decimal'
                    value={rawOriginalPrice}
                    onChange={e => setRawOriginalPrice(e.target.value)}
                    className='h-7 flex-1 rounded-md border border-slate-200 bg-slate-50 px-sm text-[11px] text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors'
                    placeholder='10.000'
                  />
                </div>
              </div>

              {/* Discount pills */}
              <div className='space-y-xs'>
                <p className='text-[10px] text-slate-400'>{t('merchantOffers.discountLabel')}</p>
                <div className='grid grid-cols-7 gap-xs'>
                  {REACTIVATE_DISCOUNT_OPTIONS.map(pct => (
                    <button
                      key={pct}
                      type='button'
                      onClick={() => setDiscount(pct)}
                      className={cn(
                        'h-7 rounded-md border text-[11px] font-semibold transition-all',
                        discount === pct
                          ? 'border-primary bg-primary text-white shadow-sm'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-primary/40 hover:bg-primary/5',
                      )}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              </div>

              {/* Sale price (read-only) */}
              <div className='space-y-xs'>
                <p className='text-[10px] text-slate-400'>{t('merchantOffers.salePrice')}</p>
                <div className='flex gap-xs'>
                  <div
                    className={cn(
                      'flex-1 h-7 rounded-md border flex items-center px-sm',
                      discountedPrice > 0
                        ? 'border-emerald-200 bg-emerald-50'
                        : 'border-slate-200 bg-slate-50',
                    )}
                  >
                    <span
                      className={cn(
                        'text-[11px] font-bold tabular-nums',
                        discountedPrice > 0 ? 'text-emerald-700' : 'text-slate-400',
                      )}
                    >
                      {discountedPrice > 0 ? discountedPrice.toFixed(3) : MISSING_COUNT}
                    </span>
                  </div>
                  <span className='flex h-7 items-center rounded-md border border-slate-200 bg-slate-100 px-sm text-[11px] font-semibold text-slate-500 shrink-0 select-none'>
                    TND
                  </span>
                </div>
                {parsedOriginalPrice > 0 && discountedPrice > 0 && (
                  <p className='text-[11px] font-medium text-emerald-600'>
                    {t('merchantOffers.customerSaves', {
                      saving: saving.toFixed(3),
                      discount,
                    })}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Quantity */}
          <div>
            <p className='text-[11px] font-semibold text-slate-600 uppercase tracking-wide mb-xs'>
              {t('merchantOffers.quantity')}
            </p>
            <div className='flex items-center gap-sm'>
              <button
                type='button'
                onClick={() => setQty(q => Math.max(1, q - 1))}
                className='h-7 w-7 rounded-full border border-slate-200 text-slate-600 hover:bg-slate-100 text-sm font-bold flex items-center justify-center transition-colors flex-shrink-0'
              >
                −
              </button>
              <input
                type='number'
                min={1}
                max={100}
                value={quantity}
                onChange={e => setQty(Math.min(100, Math.max(1, parseInt(e.target.value) || 1)))}
                className='w-16 text-center rounded-lg border border-slate-200 bg-white px-xs py-xs text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30 tabular-nums'
              />
              <button
                type='button'
                onClick={() => setQty(q => Math.min(100, q + 1))}
                className='h-7 w-7 rounded-full border border-slate-200 text-slate-600 hover:bg-slate-100 text-sm font-bold flex items-center justify-center transition-colors flex-shrink-0'
              >
                +
              </button>
              <span className='text-[11px] text-slate-400'>{t('merchantOffers.bagsMax')}</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className='flex gap-sm px-xl pt-sm pb-md border-t border-slate-100 shrink-0'>
          <button
            type='button'
            onClick={requestClose}
            disabled={isPending}
            className='flex-1 h-12 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
          >
            {t('merchantOffers.cancel')}
          </button>
          <button
            type='button'
            disabled={!canConfirm || isPending}
            onClick={handleConfirm}
            className={cn(
              'flex-1 h-12 rounded-lg bg-primary text-white text-[11px] font-bold transition-all',
              'hover:opacity-90 active:scale-[0.97]',
              'disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100',
              isPending && 'animate-pulse',
            )}
          >
            {isPending ? t('merchantOffers.reactivating') : t('merchantOffers.reactivate')}
          </button>
        </div>
      </div>
    </div>
  );
}
