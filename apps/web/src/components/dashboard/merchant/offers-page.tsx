'use client';

import { useState, useMemo, useCallback, useEffect } from 'react';
import {
  Plus,
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  TriangleAlert,
  Package,
  RefreshCw,
  Sparkles,
  FilePen,
  PackageOpen,
  CalendarX2,
  Ban,
  LayoutGrid,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@foodwaste/ui';
import { Button } from '@/components/ui/button';
import { OfferCard } from './offer-card';
import { SurpriseBagPanel } from './surprise-bag-panel';
import {
  useMerchantOffersFiltered,
  useOfferStatusCount,
  useMyEstablishment,
  useUpdateOfferStatus,
  useDeleteOffer,
  useReactivateOffer,
  useUpdateOffer,
} from '@/hooks/use-merchant-dashboard';
import { LocationSwitcher } from '@/components/dashboard/organization/location-switcher';
import { EditOfferModal } from '@/components/dashboard/merchant/edit-offer-modal';
import { deriveUntilFromOffer } from '@/components/dashboard/merchant/reactivate-window';
import type { ReactivateOfferPayload, MerchantOffer } from '@/types/dashboard';
import type { MerchantOfferFilters } from '@/services/dashboard.service';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { serverMessage } from '@/lib/server-message';
import { actionErrorToast } from '@/lib/action-error-toast';

// ─── Constants ────────────────────────────────────────────────────────────────

const PAGE_SIZE = 10;

/** One toast for a failed offer action, taken down by the next action that goes through. */
const actionError = actionErrorToast('merchant-offer-action-error');

const TAB_KEYS = ['all', 'active', 'draft', 'sold_out', 'expired', 'cancelled'] as const;
type TabKey = (typeof TAB_KEYS)[number];

const TAB_I18N_MAP: Record<TabKey, string> = {
  all: 'tabAll',
  active: 'tabActive',
  draft: 'tabDraft',
  sold_out: 'tabSoldOut',
  expired: 'tabExpired',
  cancelled: 'tabCancelled',
};

const TYPE_FILTER_KEYS = [
  { value: '', i18nKey: 'allTypes' },
  { value: 'surprise_bag', i18nKey: 'surpriseBag' },
  { value: 'specific_items', i18nKey: 'specificItem' },
  { value: 'meal_deal', i18nKey: 'mealDeal' },
] as const;

const REACTIVATE_DISCOUNT_OPTIONS = [40, 50, 55, 60, 65, 70, 80, 90] as const;

type TypeFilterValue = (typeof TYPE_FILTER_KEYS)[number]['value'];

const SORT_KEYS = [
  { value: 'newest', i18nKey: 'newest' },
  { value: 'oldest', i18nKey: 'oldest' },
  { value: 'price_asc', i18nKey: 'priceAsc' },
  { value: 'price_desc', i18nKey: 'priceDesc' },
] as const;
type SortKey = (typeof SORT_KEYS)[number]['value'];

/** What each sort option asks the server for; newest first is its default. */
const SORT_PARAMS: Record<SortKey, Pick<MerchantOfferFilters, 'sortBy' | 'sortOrder'>> = {
  newest: {},
  oldest: { sortBy: 'createdAt', sortOrder: 'asc' },
  price_asc: { sortBy: 'pricing.discountedPrice', sortOrder: 'asc' },
  price_desc: { sortBy: 'pricing.discountedPrice', sortOrder: 'desc' },
};

/** The search is sent once the merchant stops typing for this long. */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Longest search the server takes (`maxLength` of `my-offers` `search` in
 * packages/shared/openapi.json; `offers-page-search.test.tsx` holds the two
 * equal). Longer would be refused with a 400.
 */
const SEARCH_MAX_LENGTH = 100;

const NO_OFFERS: MerchantOffer[] = [];

/** The `<select>` value back to its option, or the default when it is not one. */
function optionValue<T extends string>(
  options: readonly { value: T }[],
  value: string,
  fallback: T,
): T {
  return options.find(o => o.value === value)?.value ?? fallback;
}

// ─── Pickup time helpers (mirrored from surprise-bag-panel) ──────────────────

const TIME_OPTIONS = Array.from({ length: 48 }, (_, i) => {
  const h = Math.floor(i / 2);
  const m = (i % 2) * 30;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
});

const UNTIL_OPTIONS = [...TIME_OPTIONS.slice(1), '00:00'];

const PRESET_KEYS = [
  { i18nKey: 'presetLunch', from: '12:00', until: '14:00' },
  { i18nKey: 'presetDinner', from: '18:00', until: '21:00' },
  { i18nKey: 'presetAllDay', from: '08:00', until: '22:00' },
] as const;

function getAvailableFromTimes(day: 'today' | 'tomorrow'): string[] {
  if (day === 'tomorrow') return TIME_OPTIONS;
  const now = new Date();
  const bufferMs = 30 * 60 * 1000;
  const nowMs = (now.getHours() * 60 + now.getMinutes()) * 60 * 1000;
  return TIME_OPTIONS.filter(t => {
    const [h, m] = t.split(':').map(Number);
    return ((h ?? 0) * 60 + (m ?? 0)) * 60 * 1000 > nowMs + bufferMs;
  });
}

function toISO(day: 'today' | 'tomorrow', time: string, overflow = false): string {
  const [h, m] = time.split(':').map(Number);
  const d = new Date();
  if (day === 'tomorrow' || overflow) d.setDate(d.getDate() + 1);
  d.setHours(h ?? 0, m ?? 0, 0, 0);
  return d.toISOString();
}

// ─── Stat chip ───────────────────────────────────────────────────────────────

interface StatChipProps {
  label: string;
  count: number;
  bg: string;
  text: string;
  iconColor: string;
  icon: React.ComponentType<{ className?: string }>;
}

function StatChip({ label, count, bg, text, iconColor, icon: Icon }: StatChipProps) {
  return (
    <div
      className={cn(
        'flex-1 min-w-[100px] rounded-2xl px-lg py-md flex flex-col justify-between',
        bg,
      )}
      style={{ minHeight: 72 }}
    >
      <div className='flex items-start justify-between gap-sm'>
        <span className={cn('font-display text-3xl font-bold leading-none tabular-nums', text)}>
          {count}
        </span>
        <Icon className={cn('h-4 w-4 mt-xxs shrink-0', iconColor)} />
      </div>
      <span className={cn('text-xs font-medium mt-sm block', text)}>{label}</span>
    </div>
  );
}

// ─── Empty state ─────────────────────────────────────────────────────────────

function EmptyOffers({
  hasFilters,
  onClear,
  t,
}: {
  hasFilters: boolean;
  onClear: () => void;
  t: (key: string) => string;
}) {
  return (
    <div className='flex flex-col items-center justify-center py-4xl text-center'>
      <Package className='h-12 w-12 text-slate-300 mb-lg' />
      <p className='text-sm font-semibold text-slate-700'>
        {hasFilters ? t('merchantOffers.noMatchFilters') : t('merchantOffers.noOffers')}
      </p>
      <p className='text-xs text-slate-500 mt-xs max-w-xs'>
        {hasFilters ? t('merchantOffers.clearHint') : t('merchantOffers.createHint')}
      </p>
      {hasFilters && (
        <button
          type='button'
          onClick={onClear}
          className='mt-lg text-xs font-semibold text-primary hover:underline'
        >
          {t('merchantOffers.clearFilters')}
        </button>
      )}
    </div>
  );
}

// ─── Reactivate modal ────────────────────────────────────────────────────────

interface ReactivateModalProps {
  offer: MerchantOffer;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (payload: ReactivateOfferPayload) => void;
  t: (key: string, values?: Record<string, string | number | Date>) => string;
}

function ReactivateModal({ offer, isPending, onClose, onConfirm, t }: ReactivateModalProps) {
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

  const fromOptions = useMemo(() => getAvailableFromTimes(day), [day]);

  const untilInPast = useMemo(() => {
    if (day !== 'today') return false;
    if (pickupUntil === '00:00') return false; // midnight overflows to tomorrow
    const [h, m] = pickupUntil.split(':').map(Number);
    const now = new Date();
    const untilMinutes = (h ?? 0) * 60 + (m ?? 0);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    return untilMinutes <= nowMinutes;
  }, [day, pickupUntil]);

  // Escape closes it, as any dialog should, and as the backdrop's click handler
  // cannot offer a keyboard user.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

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
    const available = getAvailableFromTimes(day);
    setFrom(available.includes(preset.from) ? preset.from : (available[0] ?? preset.from));
    setUntil(preset.until);
  }

  function handleConfirm() {
    const overflow = pickupUntil === '00:00';
    const nowSnap = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const resolvedFrom =
      pickupFrom === 'now' ? `${pad(nowSnap.getHours())}:${pad(nowSnap.getMinutes())}` : pickupFrom;
    onConfirm({
      availableFrom: pickupFrom === 'now' ? nowSnap.toISOString() : toISO(day, pickupFrom),
      availableUntil: toISO(day, pickupUntil, overflow),
      pickupTimeSlots: [{ startTime: resolvedFrom, endTime: pickupUntil }],
      totalQuantity: quantity,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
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
        onClick={onClose}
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
            onClick={onClose}
            className='rounded-full p-1.5 hover:bg-slate-100 transition-colors'
          >
            <X className='h-4 w-4 text-slate-500' />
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

          {/* From / Until selects — always visible */}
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
                {UNTIL_OPTIONS.map(tm => (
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
                      {discountedPrice > 0 ? discountedPrice.toFixed(3) : '—'}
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
            onClick={onClose}
            className='flex-1 h-12 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 transition-colors'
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

// ─── Main component ───────────────────────────────────────────────────────────

export function MerchantOffersView() {
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');

  // ── UI state ────────────────────────────────────────────────────────────────
  const [panelOpen, setPanelOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('all');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilterValue>('');
  const [sort, setSort] = useState<SortKey>('newest');
  const [page, setPage] = useState(1);
  const typedSearch = search.trim();
  const debouncedSearch = useDebouncedValue(typedSearch, SEARCH_DEBOUNCE_MS);
  // Typing is sent once it settles; clearing the box applies at once.
  const settledSearch = typedSearch === '' ? '' : debouncedSearch;
  // A new search starts from page 1 when it is sent, not on each keystroke,
  // so the old search is never fetched again for page 1 in between.
  const [searchedFor, setSearchedFor] = useState(settledSearch);
  if (searchedFor !== settledSearch) {
    setSearchedFor(settledSearch);
    setPage(1);
  }
  const [reactivateTarget, setReactivateTarget] = useState<MerchantOffer | null>(null);
  const [editTarget, setEditTarget] = useState<MerchantOffer | null>(null);

  // ── Status counts (lightweight — limit=1, reads meta.total) ────────────────
  const activeCount = useOfferStatusCount('active').data ?? 0;
  const draftCount = useOfferStatusCount('draft').data ?? 0;
  const soldOutCount = useOfferStatusCount('sold_out').data ?? 0;
  const expiredCount = useOfferStatusCount('expired').data ?? 0;
  const cancelledCount = useOfferStatusCount('cancelled').data ?? 0;
  const totalCount = activeCount + draftCount + soldOutCount + expiredCount + cancelledCount;

  const TAB_COUNTS: Record<TabKey, number> = {
    all: totalCount,
    active: activeCount,
    draft: draftCount,
    sold_out: soldOutCount,
    expired: expiredCount,
    cancelled: cancelledCount,
  };

  // ── Data ────────────────────────────────────────────────────────────────────
  const statusParam = activeTab === 'all' ? undefined : activeTab;
  const offerFilters = useMemo<MerchantOfferFilters>(
    () => ({
      ...(settledSearch ? { search: settledSearch } : {}),
      ...(typeFilter ? { type: typeFilter } : {}),
      ...SORT_PARAMS[sort],
    }),
    [settledSearch, typeFilter, sort],
  );
  const offersQuery = useMerchantOffersFiltered(page, PAGE_SIZE, statusParam, offerFilters);
  const { refetch: refetchOffers } = offersQuery;
  const retryOffers = useCallback(() => {
    void refetchOffers();
  }, [refetchOffers]);
  const estabQuery = useMyEstablishment();
  const isEstablishmentApproved = estabQuery.data?.status === 'active';
  const isSuspended = estabQuery.data?.subscriptionStatus === 'suspended';

  // ── Mutations ───────────────────────────────────────────────────────────────
  const updateStatus = useUpdateOfferStatus();
  const deleteOffer = useDeleteOffer();
  const reactivate = useReactivateOffer();
  const updateOffer = useUpdateOffer();
  const anyPending = updateStatus.isPending || deleteOffer.isPending || reactivate.isPending;

  // A failed action says why, and stays until dismissed (DESIGN.md §13.10):
  // the offer list does not change, so nothing else on the page records it.
  // The next action that goes through takes it down.
  const showActionError = useCallback(
    (error: unknown) => actionError.show(serverMessage(error) ?? t('merchantOffers.actionFailed')),
    [t],
  );
  const actionCallbacks = useMemo(
    () => ({ onSuccess: actionError.clear, onError: showActionError }),
    [showActionError],
  );

  // The server searches, filters and sorts every offer of the shop; this page
  // shows what it returns as it is.
  const displayedOffers = offersQuery.data?.offers ?? NO_OFFERS;

  const meta = offersQuery.data?.meta;
  const hasFilters = typedSearch !== '' || typeFilter !== '';
  // While another search, filter, page or shop loads, the previous rows stay
  // on screen: they cannot be acted on or paged from, as they may no longer
  // be what the merchant asked for.
  const showsPreviousList = offersQuery.isPlaceholderData;
  // A page past the end (another shop picked, the last offer of the last
  // page removed) moves back to the last page that exists.
  const lastPage = meta ? Math.max(1, meta.totalPages) : undefined;
  if (lastPage !== undefined && !showsPreviousList && page > lastPage) {
    setPage(lastPage);
  }

  const handleClearFilters = useCallback(() => {
    setSearch('');
    setTypeFilter('');
    setPage(1);
  }, []);

  const handleTabChange = useCallback((tab: TabKey) => {
    setActiveTab(tab);
    setPage(1);
  }, []);

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <>
      {/* Create offer slide-in panel */}
      <SurpriseBagPanel open={panelOpen} onClose={() => setPanelOpen(false)} />

      {/* Reactivate modal */}
      {reactivateTarget && (
        <ReactivateModal
          offer={reactivateTarget}
          isPending={reactivate.isPending}
          onClose={() => setReactivateTarget(null)}
          onConfirm={payload => {
            reactivate.mutate(
              { offerId: reactivateTarget.id, payload },
              {
                onSuccess: () => {
                  actionError.clear();
                  setReactivateTarget(null);
                },
                onError: showActionError,
              },
            );
          }}
          t={t}
        />
      )}

      {/* Edit modal */}
      {editTarget && (
        <EditOfferModal
          offer={editTarget}
          isPending={updateOffer.isPending}
          onClose={() => setEditTarget(null)}
          onConfirm={payload => {
            updateOffer.mutate(
              { offerId: editTarget.id, payload },
              {
                onSuccess: () => {
                  actionError.clear();
                  setEditTarget(null);
                },
                onError: showActionError,
              },
            );
          }}
        />
      )}

      <div className='space-y-xl'>
        {/* ── Page header ──────────────────────────────────────────────────── */}
        <div className='flex items-center justify-between gap-lg flex-wrap'>
          <div>
            <span className='inline-flex items-center gap-1.5 px-md py-xs rounded-full bg-red-100 text-[12px] font-medium text-red-400 mb-sm'>
              <Sparkles className='h-3 w-3' />
              {t('merchantOffers.manageLabel')}
            </span>
            <h1 className='font-display text-4xl font-bold tracking-tight text-primary-500'>
              {t('merchantOffers.title')}
            </h1>
          </div>
          <div className='flex items-center gap-md'>
            <LocationSwitcher />
            <button
              type='button'
              onClick={() => setPanelOpen(true)}
              disabled={isSuspended}
              className={cn(
                'flex items-center gap-1.5 rounded-xl px-lg py-sm text-sm font-semibold text-white shadow-sm transition-all',
                isSuspended
                  ? 'bg-primary/40 cursor-not-allowed'
                  : 'bg-primary hover:opacity-90 active:scale-[0.97]',
              )}
            >
              <Plus className='h-4 w-4' />
              {t('merchantOffers.newOffer')}
            </button>
          </div>
        </div>

        {/* ── Establishment approval banner ─────────────────────────────────── */}
        {!estabQuery.isLoading && !isEstablishmentApproved && (
          <div className='flex items-start gap-md rounded-xl bg-amber-50 border border-amber-200 px-lg py-md'>
            <TriangleAlert className='h-4 w-4 text-amber-600 shrink-0 mt-xxs' />
            <div>
              <p className='text-sm font-semibold text-amber-800'>
                {t('merchantOffers.approvalTitle')}
              </p>
              <p className='text-xs text-amber-700 mt-xxs'>{t('merchantOffers.approvalMessage')}</p>
            </div>
          </div>
        )}

        {/* ── Stats chips ───────────────────────────────────────────────────── */}
        <div className='flex gap-md flex-wrap'>
          <StatChip
            icon={Sparkles}
            label={t('merchantOffers.tabActive')}
            count={activeCount}
            bg='bg-[#c8e6df]'
            text='text-primary-500'
            iconColor='text-primary-500/50'
          />
          <StatChip
            icon={FilePen}
            label={t('merchantOffers.tabDraft')}
            count={draftCount}
            bg='bg-slate-100'
            text='text-slate-700'
            iconColor='text-slate-400'
          />
          <StatChip
            icon={PackageOpen}
            label={t('merchantOffers.tabSoldOut')}
            count={soldOutCount}
            bg='bg-red-100'
            text='text-red-500'
            iconColor='text-red-400/70'
          />
          <StatChip
            icon={CalendarX2}
            label={t('merchantOffers.tabExpired')}
            count={expiredCount}
            bg='bg-amber-100'
            text='text-amber-700'
            iconColor='text-amber-500/70'
          />
          <StatChip
            icon={Ban}
            label={t('merchantOffers.tabCancelled')}
            count={cancelledCount}
            bg='bg-white border border-slate-200'
            text='text-slate-400'
            iconColor='text-slate-300'
          />
        </div>

        {/* ── Status filter tabs ────────────────────────────────────────────── */}
        <div className='flex gap-1.5 overflow-x-auto pb-xs scrollbar-none'>
          {TAB_KEYS.map(key => (
            <button
              key={key}
              type='button'
              onClick={() => handleTabChange(key)}
              className={cn(
                'shrink-0 flex items-center gap-xs h-6 px-2.5 rounded-full text-[11px] font-semibold border transition-all',
                activeTab === key
                  ? 'bg-primary-500 text-white border-primary-500 shadow-sm'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-primary-500/40 hover:text-primary-500',
              )}
            >
              {key === 'all' && <LayoutGrid className='h-2.5 w-2.5' />}
              {t(`merchantOffers.${TAB_I18N_MAP[key]}`)}
              <span
                className={cn(
                  'min-w-[18px] px-xs py-px rounded-full text-[10px] font-bold tabular-nums text-center',
                  activeTab === key ? 'bg-white/25 text-white' : 'bg-slate-100 text-slate-500',
                )}
              >
                {TAB_COUNTS[key]}
              </span>
            </button>
          ))}
        </div>

        {/* ── Toolbar: search · type filter · sort ─────────────────────────── */}
        <div className='flex items-center gap-sm flex-wrap'>
          <div className='relative flex-1 min-w-[180px]'>
            <Search className='absolute left-md top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none' />
            <input
              type='text'
              placeholder={t('merchantOffers.searchPlaceholder')}
              value={search}
              maxLength={SEARCH_MAX_LENGTH}
              onChange={e => setSearch(e.target.value)}
              className='w-full h-7 rounded-full border border-slate-200 bg-white ps-4xl pe-4xl text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary/50'
            />
            {search && (
              <button
                type='button'
                onClick={() => setSearch('')}
                className='absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600'
              >
                <X className='h-3.5 w-3.5' />
              </button>
            )}
          </div>

          <select
            value={typeFilter}
            onChange={e => {
              setTypeFilter(optionValue(TYPE_FILTER_KEYS, e.target.value, ''));
              setPage(1);
            }}
            className='h-7 rounded-full border border-slate-200 bg-white px-md text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/30'
          >
            {TYPE_FILTER_KEYS.map(o => (
              <option key={o.value} value={o.value}>
                {t(`merchantOffers.${o.i18nKey}`)}
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={e => {
              setSort(optionValue(SORT_KEYS, e.target.value, 'newest'));
              setPage(1);
            }}
            className='h-7 rounded-full border border-slate-200 bg-white px-md text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/30'
          >
            {SORT_KEYS.map(o => (
              <option key={o.value} value={o.value}>
                {t(`merchantOffers.${o.i18nKey}`)}
              </option>
            ))}
          </select>

          {offersQuery.isFetching && !offersQuery.isLoading && (
            <RefreshCw className='h-3.5 w-3.5 text-slate-400 animate-spin shrink-0' />
          )}
        </div>

        {/* ── Offer list ───────────────────────────────────────────────────── */}
        {offersQuery.isLoading ? (
          <div className='space-y-md'>
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className='h-28 rounded-xl bg-slate-100 animate-pulse' />
            ))}
          </div>
        ) : offersQuery.isError ? (
          // A section error (DESIGN.md §15.4): the tabs, search and the rest
          // of the page keep working, and the list can be asked for again.
          <div
            role='alert'
            className='rounded-xl border border-red-200 bg-red-50 px-xl py-2xl text-center'
          >
            <p className='text-sm font-medium text-red-700'>{t('merchantOffers.errorLoading')}</p>
            {/* The server's own message only: an Axios message ("Request failed
                with status code 500") is technical text. */}
            {serverMessage(offersQuery.error) !== null && (
              <p className='text-xs text-red-500 mt-xs'>{serverMessage(offersQuery.error)}</p>
            )}
            <Button
              variant='outline'
              size='sm'
              className='mt-md'
              onClick={retryOffers}
              disabled={offersQuery.isFetching}
            >
              <RefreshCw
                className={cn(offersQuery.isFetching && 'motion-safe:animate-spin')}
                aria-hidden='true'
              />
              {tCommon('retry')}
            </Button>
          </div>
        ) : displayedOffers.length === 0 ? (
          <EmptyOffers hasFilters={hasFilters} onClear={handleClearFilters} t={t} />
        ) : (
          <div className='space-y-md'>
            {displayedOffers.map(offer => (
              <OfferCard
                key={offer.id}
                offer={offer}
                isEstablishmentApproved={isEstablishmentApproved}
                isPending={anyPending || showsPreviousList}
                onPublish={() =>
                  updateStatus.mutate({ offerId: offer.id, status: 'active' }, actionCallbacks)
                }
                onMarkSoldOut={() =>
                  updateStatus.mutate({ offerId: offer.id, status: 'sold_out' }, actionCallbacks)
                }
                onCancelOffer={() =>
                  updateStatus.mutate({ offerId: offer.id, status: 'cancelled' }, actionCallbacks)
                }
                onDelete={() => deleteOffer.mutate(offer.id, actionCallbacks)}
                onReactivate={() => setReactivateTarget(offer)}
                onEdit={() => setEditTarget(offer)}
              />
            ))}
          </div>
        )}

        {/* ── Pagination ───────────────────────────────────────────────────── */}
        {meta && meta.totalPages > 1 && (
          <div className='flex items-center justify-between pt-xs'>
            <p className='text-xs text-slate-500'>
              {t('merchantOffers.pagination', {
                page: meta.page,
                totalPages: meta.totalPages,
                total: meta.total,
              })}
            </p>
            <div className='flex gap-xs'>
              <button
                type='button'
                aria-label={tCommon('table.previousPage')}
                disabled={!meta.hasPrev || showsPreviousList}
                onClick={() => setPage(p => p - 1)}
                className='h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'
              >
                <ChevronLeft className='h-4 w-4' />
              </button>
              <button
                type='button'
                aria-label={tCommon('table.nextPage')}
                disabled={!meta.hasNext || showsPreviousList}
                onClick={() => setPage(p => p + 1)}
                className='h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors'
              >
                <ChevronRight className='h-4 w-4' />
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
