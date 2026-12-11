'use client';

import { useState, useMemo, useCallback, useEffect } from 'react';
import dynamic from 'next/dynamic';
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
import { OfferStatus } from '@foodwaste/shared';
import { OfferCard } from './offer-card';
import { useOfferShopOf } from './offer-shop';
import { MERCHANT_OFFER_STATUS, MERCHANT_OFFER_STATUS_TABS } from './offer-status';
import { OneOffOfferPanel } from './one-off-offer-panel';
import {
  useMerchantOffersFiltered,
  useOfferStatusCounts,
  useOfferPause,
  useMyEstablishment,
  useUpdateOfferStatus,
  useDeleteOffer,
  useReactivateOffer,
  useUpdateOffer,
  useOfferShortcuts,
  useMyEstablishments,
} from '@/hooks/use-merchant-dashboard';
import { LocationSwitcher } from '@/components/dashboard/organization/location-switcher';
import { EditOfferModal } from '@/components/dashboard/merchant/edit-offer-modal';
import {
  ReactivateModal,
  type ReactivatableOffer,
} from '@/components/dashboard/merchant/reactivate-modal';
import { UsualOffersRow } from '@/components/dashboard/merchant/usual-offers-row';
import { BagListingsSection } from '@/components/dashboard/merchant/daily-bags/bag-listings-section';
import type { MerchantOffer, OfferShortcut } from '@/types/dashboard';
import type { MerchantOfferFilters } from '@/services/dashboard.service';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useFailureCopy } from '@/lib/use-failure-copy';
import { FailureReference } from '@/components/failure-reference';
import { actionErrorToast } from '@/lib/action-error-toast';
import { shopStatusBlock, type ShopPublishBlock, type ShopStatusBlock } from './shop-publish-block';

/** The banner (title, message) of each shop status that cannot publish. */
const STATUS_BANNER = {
  pending: ['merchantOffers.approvalTitle', 'merchantOffers.approvalMessage'],
  suspended: ['merchantOffers.suspendedTitle', 'merchantOffers.suspendedMessage'],
  rejected: ['merchantOffers.rejectedTitle', 'merchantOffers.rejectedMessage'],
  inactive: ['merchantOffers.inactiveTitle', 'merchantOffers.inactiveMessage'],
} as const satisfies Record<ShopStatusBlock, readonly [string, string]>;

/** Why the shortcuts cannot put an offer back on sale, for each block. */
const SHORTCUTS_BLOCKED = {
  subscriptionSuspended: 'merchantOffers.blockedSuspended',
  pending: 'merchantOffers.blockedApproval',
  suspended: 'merchantOffers.blockedShopSuspended',
  rejected: 'merchantOffers.blockedRejected',
  inactive: 'merchantOffers.blockedInactive',
} as const satisfies Record<ShopPublishBlock, string>;

/**
 * The Repeat yesterday dialog opens only on a click, so it is not in the
 * page's first load (`check:bundle`). It is fetched as soon as there are
 * yesterday's offers to repeat, so the click finds it loaded.
 */
const loadRepeatYesterdayModal = () =>
  import('@/components/dashboard/merchant/repeat-yesterday-modal').then(
    m => m.RepeatYesterdayModal,
  );
const RepeatYesterdayModal = dynamic(loadRepeatYesterdayModal, { ssr: false });

// ─── Constants ────────────────────────────────────────────────────────────────

const PAGE_SIZE = 10;

/** One toast for a failed offer action, taken down by the next action that goes through. */
const actionError = actionErrorToast('merchant-offer-action-error');

/**
 * All, then one tab per offer status (`MERCHANT_OFFER_STATUS`, a `Record` over
 * the shared enum), so no status is left without a tab: a paused offer used
 * to show under All only.
 */
type TabKey = 'all' | OfferStatus;
const TAB_KEYS: readonly TabKey[] = Object.freeze(['all', ...MERCHANT_OFFER_STATUS_TABS]);

const TYPE_FILTER_KEYS = [
  { value: '', i18nKey: 'allTypes' },
  { value: 'surprise_bag', i18nKey: 'surpriseBag' },
  { value: 'specific_items', i18nKey: 'specificItem' },
  { value: 'meal_deal', i18nKey: 'mealDeal' },
] as const;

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

// ─── Main component ───────────────────────────────────────────────────────────

export function MerchantOffersView() {
  const t = useTranslations('dashboard');
  const failureCopy = useFailureCopy();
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
  const [reactivateTarget, setReactivateTarget] = useState<ReactivatableOffer | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<MerchantOffer | null>(null);

  // ── Status counts (lightweight - limit=1, reads meta.total) ────────────────
  const statusCounts = useOfferStatusCounts();
  // All is every status, paused and suspended offers among them.
  const totalCount = MERCHANT_OFFER_STATUS_TABS.reduce((sum, s) => sum + statusCounts[s], 0);
  const tabCount = (key: TabKey): number => (key === 'all' ? totalCount : statusCounts[key]);
  const tabLabel = (key: TabKey): string =>
    t(`merchantOffers.${key === 'all' ? 'tabAll' : MERCHANT_OFFER_STATUS[key].tabKey}`);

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
  // The heading says the list did not load; under it only the server's own
  // words ('' when none came) and its reference.
  const loadFailure = offersQuery.isError ? failureCopy(offersQuery.error, '') : null;
  const { refetch: refetchOffers } = offersQuery;
  const retryOffers = useCallback(() => {
    void refetchOffers();
  }, [refetchOffers]);
  const estabQuery = useMyEstablishment();
  const isEstablishmentApproved = estabQuery.data?.status === 'active';
  const isSuspended = estabQuery.data?.subscriptionStatus === 'suspended';
  // The shop status's own reason it cannot publish (awaiting approval,
  // suspended, not approved, inactive); null while it is still loading.
  const statusBlock = estabQuery.isLoading ? null : shopStatusBlock(estabQuery.data?.status);
  // Why the shortcuts cannot put anything on sale now: a suspended
  // subscription first (the API checks it first), then the shop's status.
  const publishBlock: ShopPublishBlock | null = isSuspended ? 'subscriptionSuspended' : statusBlock;
  const shortcutsBlockedReason = publishBlock ? t(SHORTCUTS_BLOCKED[publishBlock]) : null;
  const shortcutsQuery = useOfferShortcuts();
  const { refetch: refetchShortcuts } = shortcutsQuery;
  const retryShortcuts = useCallback(() => {
    void refetchShortcuts();
  }, [refetchShortcuts]);
  const multiShop = (useMyEstablishments().data?.length ?? 0) > 1;
  const shopOf = useOfferShopOf();
  const reactivateShortcut = useCallback((offer: OfferShortcut) => setReactivateTarget(offer), []);
  const openRepeat = useCallback(() => setRepeatOpen(true), []);
  const closeRepeat = useCallback(() => setRepeatOpen(false), []);
  // The list it showed is another day's: fetch it again, and reopen on the
  // fresh one only.
  const reloadRepeat = useCallback(() => {
    setRepeatOpen(false);
    void refetchShortcuts().then(result => {
      if (result.isSuccess) setRepeatOpen(true);
    });
  }, [refetchShortcuts]);
  // The list went away (another shop picked, the cache cleared): the dialog
  // closes with it, and does not come back on its own when a list arrives.
  if (repeatOpen && !shortcutsQuery.data) setRepeatOpen(false);
  const hasYesterday = (shortcutsQuery.data?.yesterday.length ?? 0) > 0;
  useEffect(() => {
    if (hasYesterday) void loadRepeatYesterdayModal();
  }, [hasYesterday]);

  // ── Mutations ───────────────────────────────────────────────────────────────
  const updateStatus = useUpdateOfferStatus();
  const deleteOffer = useDeleteOffer();
  const reactivate = useReactivateOffer();
  const updateOffer = useUpdateOffer();
  const offerPause = useOfferPause();
  const anyPending =
    updateStatus.isPending || deleteOffer.isPending || reactivate.isPending || offerPause.isPending;

  // A failed action says why, and stays until dismissed (DESIGN.md §13.10):
  // the offer list does not change, so nothing else on the page records it.
  // The next action that goes through takes it down.
  const showActionError = useCallback(
    (error: unknown) => {
      const { message, reference } = failureCopy(error, t('merchantOffers.actionFailed'));
      actionError.show(message, reference);
    },
    [failureCopy, t],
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
      <OneOffOfferPanel open={panelOpen} onClose={() => setPanelOpen(false)} />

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
        />
      )}

      {/* Repeat yesterday: the snapshot is taken as it opens */}
      {repeatOpen && shortcutsQuery.data && (
        <RepeatYesterdayModal
          yesterday={shortcutsQuery.data.yesterday}
          truncated={shortcutsQuery.data.truncated}
          fetchedAt={shortcutsQuery.dataUpdatedAt}
          multiShop={multiShop}
          onClose={closeRepeat}
          onReload={reloadRepeat}
          onEditError={showActionError}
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
        {statusBlock && (
          <div className='flex items-start gap-md rounded-xl bg-amber-50 border border-amber-200 px-lg py-md'>
            <TriangleAlert className='h-4 w-4 text-amber-600 shrink-0 mt-xxs' />
            <div>
              <p className='text-sm font-semibold text-amber-800'>
                {t(STATUS_BANNER[statusBlock][0])}
              </p>
              <p className='text-xs text-amber-700 mt-xxs'>{t(STATUS_BANNER[statusBlock][1])}</p>
            </div>
          </div>
        )}

        {/* ── Surprise Bags: set up once, on sale day after day ────────────── */}
        <BagListingsSection />

        {/* ── Your usual offers · Repeat yesterday ─────────────────────────── */}
        <UsualOffersRow
          data={shortcutsQuery.data}
          isLoading={shortcutsQuery.isLoading}
          error={shortcutsQuery.error}
          isFetching={shortcutsQuery.isFetching}
          onRetry={retryShortcuts}
          multiShop={multiShop}
          shopOf={shopOf}
          blockedReason={shortcutsBlockedReason}
          onReactivate={reactivateShortcut}
          onRepeatYesterday={openRepeat}
        />

        {/* ── Stats chips ───────────────────────────────────────────────────── */}
        <div className='flex gap-md flex-wrap'>
          <StatChip
            icon={Sparkles}
            label={t('merchantOffers.tabActive')}
            count={statusCounts[OfferStatus.ACTIVE]}
            bg='bg-primary-100'
            text='text-primary-500'
            iconColor='text-primary-500/50'
          />
          <StatChip
            icon={FilePen}
            label={t('merchantOffers.tabDraft')}
            count={statusCounts[OfferStatus.DRAFT]}
            bg='bg-slate-100'
            text='text-slate-700'
            iconColor='text-slate-400'
          />
          <StatChip
            icon={PackageOpen}
            label={t('merchantOffers.tabSoldOut')}
            count={statusCounts[OfferStatus.SOLD_OUT]}
            bg='bg-red-100'
            text='text-red-500'
            iconColor='text-red-400/70'
          />
          <StatChip
            icon={CalendarX2}
            label={t('merchantOffers.tabExpired')}
            count={statusCounts[OfferStatus.EXPIRED]}
            bg='bg-amber-100'
            text='text-amber-700'
            iconColor='text-amber-500/70'
          />
          <StatChip
            icon={Ban}
            label={t('merchantOffers.tabCancelled')}
            count={statusCounts[OfferStatus.CANCELLED]}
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
              {tabLabel(key)}
              <span
                className={cn(
                  'min-w-[18px] px-xs py-px rounded-full text-[10px] font-bold tabular-nums text-center',
                  activeTab === key ? 'bg-white/25 text-white' : 'bg-slate-100 text-slate-500',
                )}
              >
                {tabCount(key)}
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
            {loadFailure && loadFailure.message !== '' && (
              <p className='text-xs text-red-500 mt-xs'>{loadFailure.message}</p>
            )}
            <FailureReference reference={loadFailure?.reference ?? null} className='mt-xs' />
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
                shop={shopOf(offer.establishment)}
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
                onPause={() =>
                  offerPause.mutate({ offerId: offer.id, action: 'pause' }, actionCallbacks)
                }
                onResume={() =>
                  offerPause.mutate({ offerId: offer.id, action: 'resume' }, actionCallbacks)
                }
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
