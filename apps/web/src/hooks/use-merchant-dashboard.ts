'use client';

import { useCallback } from 'react';
import {
  useQuery,
  useQueries,
  useMutation,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type { OfferStatus } from '@foodwaste/shared';
import { dashboardService } from '@/services/dashboard.service';
import type { MerchantOfferFilters } from '@/services/dashboard.service';
import { useAuthStore } from '@/lib/auth';
import { OFFER_STATUSES } from '@/lib/offer-enums';
import type {
  OrderStatsResponse,
  MerchantOrder,
  OrderStatus,
  MerchantOffer,
  OfferShortcuts,
  PaginationMeta,
  MyEstablishment,
  CreateOneOffOfferPayload,
  ReactivateOfferPayload,
  UpdateOfferPayload,
  EsgTierResponse,
  MonthlyGoalResponse,
  CarbonMetricsResponse,
  PricingSuggestions,
  SocialImpactResponse,
  LeaderboardEntry,
  MerchantRankResponse,
  StreakResponse,
  BusinessMetrics,
  BusinessMetricsRequest,
  CustomerLocationItem,
  MerchantWallet,
  MerchantCommissionStatement,
  FundLedgerResponse,
} from '@/types/dashboard';
import type { SalesPeriod } from '@/types/payments';

// ─── Query keys (central, predictable) ─────────────────────────────────────
// startDate is serialised to ISO string so it becomes a stable cache key.

export const dashboardKeys = {
  all: ['merchant-dashboard'] as const,
  orderStats: (period?: SalesPeriod, estId?: string) =>
    [...dashboardKeys.all, 'order-stats', period ?? 'all-time', estId ?? 'all'] as const,
  recentOrders: (page: number, limit: number) =>
    [...dashboardKeys.all, 'recent-orders', page, limit] as const,
  merchantOrders: (page = 1, limit = 50) =>
    [...dashboardKeys.all, 'merchant-orders', page, limit] as const,
  orderDetail: (id: string) => [...dashboardKeys.all, 'order', id] as const,
  offers: (page: number, limit: number, status?: string, filters: MerchantOfferFilters = {}) =>
    [
      ...dashboardKeys.all,
      'offers',
      page,
      limit,
      status,
      filters.search ?? '',
      filters.type ?? '',
      filters.sortBy ?? '',
      filters.sortOrder ?? '',
    ] as const,
  /** Under `all`, so every offer change (`invalidateOfferCaches`) refreshes the shortcuts too. */
  offerShortcuts: (estId?: string) =>
    [...dashboardKeys.all, 'offer-shortcuts', estId ?? 'all'] as const,
  offersStatusCount: (status: string, estId?: string) =>
    [...dashboardKeys.all, 'offers-count', status, estId ?? 'all'] as const,
  activeOfferCount: (estId?: string) =>
    [...dashboardKeys.all, 'active-offer-count', estId ?? 'all'] as const,
  donationStats: () => [...dashboardKeys.all, 'donation-stats'] as const,
  monthlyBagGoal: () => [...dashboardKeys.all, 'community-goal'] as const,
  myEstablishment: () => [...dashboardKeys.all, 'my-establishment'] as const,
  /** Every shop the merchant owns (`useMyEstablishments`), under `myEstablishment`. */
  myEstablishments: () => [...dashboardKeys.myEstablishment(), 'all'] as const,
  /** A shop's Surprise Bags (`GET /establishments/:id/bag-listings`). */
  bagListings: (estId: string) => [...dashboardKeys.all, 'bag-listings', estId] as const,
  /** A shop's daily bag suggestions (`GET /establishments/:id/bag-listings/suggestions`). */
  bagSuggestions: (estId: string) => [...dashboardKeys.all, 'bag-suggestions', estId] as const,
  /** A shop's Surprise Bags today (`GET /establishments/:id/bag-listings/today`). */
  todayBags: (estId: string) => [...dashboardKeys.all, 'today-bags', estId] as const,
  /** Mutation key of a decision on one of a shop's bags today (`useDayChange`). */
  dayChange: (estId: string) => [...dashboardKeys.all, 'day-change', estId] as const,
  /** Mutation key of an offer's pause or resume (`useOfferPause`). */
  offerPause: () => [...dashboardKeys.all, 'offer-pause'] as const,
  esgTier: (estId?: string) => [...dashboardKeys.all, 'esg-tier', estId ?? 'all'] as const,
  monthlyGoal: (estId?: string) => [...dashboardKeys.all, 'monthly-goal', estId ?? 'all'] as const,
  carbonMetrics: (period?: SalesPeriod, since?: string, estId?: string) =>
    [
      ...dashboardKeys.all,
      'carbon-metrics',
      period ?? 'none',
      since ?? 'all',
      estId ?? 'all',
    ] as const,
  socialImpact: (period?: SalesPeriod, since?: string, estId?: string) =>
    [
      ...dashboardKeys.all,
      'social-impact',
      period ?? 'none',
      since ?? 'all',
      estId ?? 'all',
    ] as const,
  leaderboard: (limit: number) => [...dashboardKeys.all, 'leaderboard', limit] as const,
  myRank: (estId?: string) => [...dashboardKeys.all, 'my-rank', estId ?? 'all'] as const,
  streak: () => [...dashboardKeys.all, 'streak'] as const,
  businessMetrics: (period: SalesPeriod, estId?: string) =>
    [...dashboardKeys.all, 'business-metrics', period, estId ?? 'all'] as const,
  customerLocations: (limit: number, estId?: string) =>
    [...dashboardKeys.all, 'customer-locations', limit, estId ?? 'all'] as const,
  pricingSuggestions: () => [...dashboardKeys.all, 'pricing-suggestions'] as const,
  myWallet: (estId?: string) => [...dashboardKeys.all, 'my-wallet', estId ?? 'all'] as const,
  fundLedger: (establishmentId?: string) =>
    [...dashboardKeys.all, 'fund-ledger', establishmentId ?? 'all'] as const,
  commissionStatement: (estId?: string) =>
    [...dashboardKeys.all, 'commission-statement', estId ?? 'all'] as const,
  salesSummary: (period: SalesPeriod, estId?: string) =>
    [...dashboardKeys.all, 'sales-summary', period, estId ?? 'all'] as const,
  salesChart: (period: SalesPeriod, estId?: string) =>
    [...dashboardKeys.all, 'sales-chart', period, estId ?? 'all'] as const,
  wins: (period: SalesPeriod, estId?: string) =>
    [...dashboardKeys.all, 'wins', period, estId ?? 'all'] as const,
};

// ─── Result types ───────────────────────────────────────────────────────────

interface MerchantOrdersResult {
  orders: MerchantOrder[];
  meta: PaginationMeta | undefined;
}

interface MerchantOffersResult {
  offers: MerchantOffer[];
  meta: PaginationMeta | undefined;
}

// ─── Hooks ──────────────────────────────────────────────────────────────────

/**
 * Order stats: totals, breakdown by status, revenue summary.
 *
 * `period` is resolved server-side in Africa/Tunis via `resolveSalesPeriod`,
 * the same clock as the earnings summary/chart. The KPI cards filter by
 * `createdAt`, not by the commission moment, so the two populations overlap
 * but are not equal. Backend: `GET /orders/stats?period=`.
 */
export function useOrderStats(period?: SalesPeriod) {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.orderStats(period, estId ?? undefined),
    queryFn: async (): Promise<OrderStatsResponse> => {
      const response = await dashboardService.getOrderStats(period, estId ?? undefined);
      return response.data.data;
    },
    staleTime: 2 * 60 * 1000,
  });
}

/** Stale for 10 min: a merchant's shops rarely change. */
const MY_ESTABLISHMENTS_STALE_MS = 10 * 60 * 1000;

async function fetchMyEstablishments(): Promise<MyEstablishment[]> {
  const response = await dashboardService.getMyEstablishment();
  const list = response.data.data;
  return Array.isArray(list) ? list : [];
}

/**
 * The shop the owner picked in the location switcher (`activeEstablishmentId`),
 * or the first shop when none is picked ("All locations") or the pick is no
 * longer one of theirs; `null` when they have no shop.
 */
export function selectedShop(
  shops: readonly MyEstablishment[],
  picked: string | null,
): MyEstablishment | null {
  return (picked ? shops.find(shop => shop._id === picked) : undefined) ?? shops[0] ?? null;
}

/**
 * The shop the owner picked (`selectedShop`), for every merchant dashboard
 * reader. It reads the same cached list as `useMyEstablishments`, so one
 * request serves both and a new pick shows at once, without a request.
 * Backend: GET /establishments/my-establishment
 */
export function useMyEstablishment() {
  const picked = useAuthStore(s => s.activeEstablishmentId);
  const pick = useCallback((shops: MyEstablishment[]) => selectedShop(shops, picked), [picked]);
  return useQuery({
    queryKey: dashboardKeys.myEstablishments(),
    queryFn: fetchMyEstablishments,
    select: pick,
    staleTime: MY_ESTABLISHMENTS_STALE_MS,
  });
}

/**
 * All establishments owned by the authenticated merchant.
 * Backend: GET /establishments/my-establishment
 * Used by LocationSwitcher for multi-location orgs.
 */
export function useMyEstablishments() {
  return useQuery({
    queryKey: dashboardKeys.myEstablishments(),
    queryFn: fetchMyEstablishments,
    staleTime: MY_ESTABLISHMENTS_STALE_MS,
  });
}

/**
 * Writes a shop the server just answered (a save or a photo upload on the shop
 * page, `PATCH /establishments/:id`, which sends `MyEstablishmentDto` as
 * `my-establishment` does) into the cached list both shop hooks read, so the
 * dashboard's shop card and header show it without reading the list again.
 * Only a shop already cached is replaced; nothing cached stays nothing, and the
 * next read fetches.
 */
export function useStoreSavedEstablishment(): (saved: MyEstablishment) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (saved: MyEstablishment) => {
      queryClient.setQueryData<MyEstablishment[]>(dashboardKeys.myEstablishments(), list =>
        list?.map(shop => (shop._id === saved._id ? saved : shop)),
      );
    },
    [queryClient],
  );
}

const NO_OFFER_FILTERS: MerchantOfferFilters = Object.freeze({});

/**
 * Merchant offers with status filter, search, type and sort — used by the
 * Offers management page. All of them run on the server, across every page.
 * Backend: GET /offers/my-offers?page=&limit=&status=&search=&type=&sortBy=&sortOrder=
 */
export function useMerchantOffersFiltered(
  page = 1,
  limit = 10,
  status?: string,
  filters: MerchantOfferFilters = NO_OFFER_FILTERS,
) {
  const activeEstablishmentId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: [
      ...dashboardKeys.offers(page, limit, status, filters),
      activeEstablishmentId ?? 'all',
    ] as const,
    queryFn: async (): Promise<MerchantOffersResult> => {
      const response = await dashboardService.getMerchantOffers(
        page,
        limit,
        status,
        activeEstablishmentId ?? undefined,
        filters,
      );
      return {
        offers: response.data.data,
        meta: response.data.meta,
      };
    },
    staleTime: 60 * 1000,
    placeholderData: prev => prev,
  });
}

/**
 * The Offers page shortcuts for the shop picked in the switcher (every shop
 * for "all"): the usual offers, and yesterday's for "Repeat yesterday".
 * Backend: GET /offers/my-offers/shortcuts?establishmentId=
 */
export function useOfferShortcuts() {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.offerShortcuts(estId ?? undefined),
    queryFn: async (): Promise<OfferShortcuts> => {
      const response = await dashboardService.getOfferShortcuts(estId ?? undefined);
      return response.data.data;
    },
    staleTime: 60 * 1000,
  });
}

/**
 * Count of offers for a given status — lightweight (limit=1, reads meta.total).
 * Used by the stats bar on the Offers page.
 */
export function useOfferStatusCount(status: string, enabled = true) {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({ ...offerStatusCountQuery(status, estId ?? undefined), enabled });
}

/** One status count's query: `useOfferStatusCount` and `useOfferStatusCounts` ask the same. */
function offerStatusCountQuery(status: string, estId: string | undefined) {
  return {
    queryKey: dashboardKeys.offersStatusCount(status, estId),
    queryFn: async (): Promise<number> => {
      const response = await dashboardService.getMerchantOffers(1, 1, status, estId);
      return response.data.meta?.total ?? 0;
    },
    staleTime: 2 * 60 * 1000,
  };
}

/** Every status's count, 0 while one is loading or failed. */
function countsByStatus(
  results: readonly UseQueryResult<number>[],
): Readonly<Record<OfferStatus, number>> {
  return Object.fromEntries(
    OFFER_STATUSES.map((status, index) => [status, results[index]?.data ?? 0]),
  ) as Record<OfferStatus, number>;
}

/**
 * The count of every offer status, one light request each (limit 1, reads
 * `meta.total`), for the status tabs on the Offers page. Shares its cache
 * with `useOfferStatusCount`.
 */
export function useOfferStatusCounts(): Readonly<Record<OfferStatus, number>> {
  const estId = useAuthStore(s => s.activeEstablishmentId) ?? undefined;
  return useQueries({
    queries: OFFER_STATUSES.map(status => offerStatusCountQuery(status, estId)),
    combine: countsByStatus,
  });
}

/**
 * Create a one-off offer (specific items or a meal deal), made by hand.
 * On success, invalidates offers and active-offer-count caches.
 * Backend: POST /offers
 */
export function useCreateOneOffOffer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      payload,
      imageFile,
    }: {
      payload: CreateOneOffOfferPayload;
      imageFile?: File | null;
    }) => dashboardService.createOneOffOffer(payload, imageFile),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
    },
  });
}

/** Invalidates all offer-related cache keys, the shortcuts among them. */
export function invalidateOfferCaches(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
}

/**
 * Update offer status: active | draft | cancelled | sold_out (merchant-allowed).
 * Backend: PATCH /offers/:id/status
 */
export function useUpdateOfferStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ offerId, status }: { offerId: string; status: string }) =>
      dashboardService.updateOfferStatus(offerId, status),
    onSuccess: () => invalidateOfferCaches(queryClient),
  });
}

/**
 * Pause an offer on sale, or resume a paused one.
 * Backend: PATCH /offers/:id/pause, PATCH /offers/:id/resume
 */
export function useOfferPause() {
  const queryClient = useQueryClient();
  return useMutation({
    // Keyed, so a list can tell which offers still wait for their answer.
    mutationKey: dashboardKeys.offerPause(),
    mutationFn: ({ offerId, action }: { offerId: string; action: 'pause' | 'resume' }) =>
      action === 'pause'
        ? dashboardService.pauseOffer(offerId)
        : dashboardService.resumeOffer(offerId),
    onSuccess: () => invalidateOfferCaches(queryClient),
  });
}

/**
 * Soft-delete an offer.
 * Backend: DELETE /offers/:id
 */
export function useDeleteOffer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (offerId: string) => dashboardService.deleteOffer(offerId),
    onSuccess: () => invalidateOfferCaches(queryClient),
  });
}

/**
 * Reactivate an expired / cancelled offer with new availability window.
 * Backend: PATCH /offers/:id/reactivate
 */
export function useReactivateOffer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ offerId, payload }: { offerId: string; payload: ReactivateOfferPayload }) =>
      dashboardService.reactivateOffer(offerId, payload),
    onSuccess: () => invalidateOfferCaches(queryClient),
  });
}

/**
 * Correct an offer that is still running.
 *
 * Shares invalidateOfferCaches with reactivate because an edit moves the same
 * things a reactivation does — price, quantity, pickup window — and the offer
 * appears in the list, the counts and the dashboard alike.
 */
export function useUpdateOffer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ offerId, payload }: { offerId: string; payload: UpdateOfferPayload }) =>
      dashboardService.updateOffer(offerId, payload),
    onSuccess: () => invalidateOfferCaches(queryClient),
  });
}

// ─── Orders page hooks ───────────────────────────────────────────────────────

/** All status values that belong to the "History" tab. */
/**
 * Terminal states — the Active tab is everything else.
 *
 * `delivered` belongs here for the same reason `picked_up` does: it is where a
 * delivery order finishes. Leaving it out kept completed deliveries in Active
 * forever, so a merchant's Active list only ever grew.
 *
 * `refunded` belongs here too: the money went back, so the order is over, and
 * Active kept showing it a live handover code and a cancel button.
 */
export const HISTORY_STATUSES: OrderStatus[] = [
  'picked_up',
  'delivered',
  'completed',
  'cancelled',
  'expired',
  'refunded',
];

/**
 * All merchant orders (up to 50) — used as the source for the orders page.
 * Client-side splits into Active vs History tabs.
 * Backend: GET /orders/merchant-orders?page=1&limit=50
 */
export function useMerchantOrders() {
  const activeEstablishmentId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: [...dashboardKeys.merchantOrders(), activeEstablishmentId ?? 'all'] as const,
    queryFn: async (): Promise<MerchantOrdersResult> => {
      const response = await dashboardService.getMerchantOrders(
        1,
        50,
        activeEstablishmentId ?? undefined,
      );
      return {
        orders: response.data.data,
        meta: response.data.meta,
      };
    },
    staleTime: 30 * 1000,
    // The poll is what moves a status on screen: the socket brings new orders
    // (`order:new`), but nothing emits `order:status_updated` yet.
    refetchInterval: 60 * 1000,
  });
}

/**
 * Single order detail — used for the split-panel right side.
 * Backend: GET /orders/:id
 */
export function useOrderDetail(orderId: string | null) {
  return useQuery({
    queryKey: dashboardKeys.orderDetail(orderId ?? ''),
    queryFn: async (): Promise<MerchantOrder> => {
      const response = await dashboardService.getOrderById(orderId!);
      return response.data.data;
    },
    enabled: !!orderId,
    staleTime: 30 * 1000,
  });
}

// ─── Sustainability hooks ────────────────────────────────────────────────────

export function useEsgTier() {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.esgTier(estId ?? undefined),
    queryFn: async (): Promise<EsgTierResponse> => {
      const response = await dashboardService.getEsgTier(estId ?? undefined);
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useMonthlyGoal() {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.monthlyGoal(estId ?? undefined),
    queryFn: async (): Promise<MonthlyGoalResponse> => {
      const response = await dashboardService.getMonthlyGoal(estId ?? undefined);
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * `period` is resolved server-side in Africa/Tunis, exactly like the earnings
 * summary/chart. `since` is the older cutoff the ESG and Community pages
 * still use (they call this with neither, i.e. all-time); when both are
 * sent, the backend prefers `period`. Backend: `GET /sustainability/carbon-metrics`.
 */
export function useCarbonMetrics(period?: SalesPeriod, since?: string) {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.carbonMetrics(period, since, estId ?? undefined),
    queryFn: async (): Promise<CarbonMetricsResponse> => {
      const response = await dashboardService.getCarbonMetrics(period, since, estId ?? undefined);
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

/** See `useCarbonMetrics` - same `period`/`since` contract. */
export function useSocialImpact(period?: SalesPeriod, since?: string) {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.socialImpact(period, since, estId ?? undefined),
    queryFn: async (): Promise<SocialImpactResponse> => {
      const response = await dashboardService.getSocialImpact(period, since, estId ?? undefined);
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Charity donation contributions funded by this merchant's completed orders.
 * Backend: GET /sustainability/fund-ledger?establishmentId=
 */
export function useFundLedger() {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.fundLedger(estId ?? undefined),
    queryFn: async (): Promise<FundLedgerResponse> => {
      const response = await dashboardService.getFundLedger(estId ?? undefined);
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * Cancel an active order.
 * Backend: PATCH /orders/:id/cancel
 */
export function useCancelOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, reason }: { orderId: string; reason: string }) =>
      dashboardService.cancelOrder(orderId, reason),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.merchantOrders() });
    },
  });
}

/**
 * Unlocks a pickup order the wrong codes locked. Settled, not success: a refusal
 * usually means the row was stale (someone else unlocked it), so both reload
 * either way, and returning them keeps the button busy until they have.
 */
export function useUnlockPickup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) => dashboardService.unlockPickup(orderId),
    onSettled: (_data, _error, orderId) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: dashboardKeys.merchantOrders() }),
        queryClient.invalidateQueries({ queryKey: dashboardKeys.orderDetail(orderId) }),
      ]),
  });
}

export function useLeaderboard(limit = 50) {
  return useQuery({
    queryKey: dashboardKeys.leaderboard(limit),
    queryFn: async (): Promise<LeaderboardEntry[]> => {
      const response = await dashboardService.getLeaderboard(limit);
      return response.data.data;
    },
    staleTime: 0, // always considered stale → refetch on every mount
    gcTime: 0, // purge cache immediately on unmount → next visit always fresh
  });
}

export function useMerchantRank() {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.myRank(estId ?? undefined),
    queryFn: async (): Promise<MerchantRankResponse> => {
      const response = await dashboardService.getMyRank(estId ?? undefined);
      return response.data.data;
    },
    staleTime: 0,
    gcTime: 0,
  });
}

export function useStreakData() {
  return useQuery({
    queryKey: dashboardKeys.streak(),
    queryFn: async (): Promise<StreakResponse> => {
      const response = await dashboardService.getStreakData();
      return response.data.data;
    },
    staleTime: 60 * 1000,
    refetchInterval: 5 * 60 * 1000, // re-check every 5 min so streakAtRisk flag updates
  });
}

export function useUpdateLeaderboardPreference() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (anonymous: boolean) => dashboardService.updateLeaderboardPreference(anonymous),
    onMutate: async (anonymous: boolean) => {
      await queryClient.cancelQueries({ queryKey: dashboardKeys.leaderboard(50) });
      const prev = queryClient.getQueryData<LeaderboardEntry[]>(dashboardKeys.leaderboard(50));
      const currentUser = useAuthStore.getState().user;
      const prevAnonymous = currentUser?.leaderboardAnonymous;
      if (prev && currentUser) {
        queryClient.setQueryData<LeaderboardEntry[]>(
          dashboardKeys.leaderboard(50),
          prev.map(entry =>
            entry.userId === currentUser.userId
              ? {
                  ...entry,
                  isAnonymous: anonymous,
                  displayName: anonymous ? 'Anonymous' : entry.displayName,
                  profileImage: anonymous ? null : entry.profileImage,
                }
              : entry,
          ),
        );
      }
      // Optimistically close the first-visit dialog
      if (currentUser) {
        useAuthStore.getState().setUser({ ...currentUser, leaderboardAnonymous: anonymous });
      }
      return { prev, prevAnonymous };
    },
    onSuccess: (_data, anonymous) => {
      // Confirm the server-settled value in the auth store
      const current = useAuthStore.getState().user;
      if (current) {
        useAuthStore.getState().setUser({ ...current, leaderboardAnonymous: anonymous });
      }
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.myRank() });
      void queryClient.invalidateQueries({ queryKey: dashboardKeys.leaderboard(50) });
    },
    onError: (_err, _anonymous, context) => {
      // Roll back the optimistic cache update
      if (context?.prev !== undefined) {
        queryClient.setQueryData(dashboardKeys.leaderboard(50), context.prev);
      }
      // Roll back the auth store optimistic update
      const current = useAuthStore.getState().user;
      if (current) {
        useAuthStore.getState().setUser({
          ...current,
          ...(context?.prevAnonymous !== undefined
            ? { leaderboardAnonymous: context.prevAnonymous }
            : {}),
        });
      }
    },
  });
}

// ─── Analytics hooks ────────────────────────────────────────────────────────

/**
 * `period` is resolved server-side in Africa/Tunis via `resolveSalesPeriod`,
 * the same clock as the earnings summary/chart. The Analytics KPI cards
 * filter by `createdAt`, not by the commission moment, so the two populations
 * overlap but are not equal. `filters.dateRange` is still sent (the backend
 * DTO requires it) but is ignored once `period` is set; it is never used to
 * compute the actual window client-side any more.
 */
export function useBusinessMetrics(period: SalesPeriod) {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.businessMetrics(period, estId ?? undefined),
    queryFn: async (): Promise<BusinessMetrics> => {
      const now = new Date().toISOString();
      const request: BusinessMetricsRequest = {
        filters: {
          // Placeholder, schema-valid dateRange - the backend overrides it
          // from `period` before this is ever read.
          dateRange: { startDate: now, endDate: now },
          granularity: { period: 'day' },
          ...(estId ? { establishmentIds: [estId] } : {}),
        },
        period,
        includeSustainability: true,
        options: { includeComparisons: true },
      };
      const response = await dashboardService.getBusinessMetrics(request);
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useCustomerLocations(limit = 5) {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.customerLocations(limit, estId ?? undefined),
    queryFn: async (): Promise<CustomerLocationItem[]> => {
      const response = await dashboardService.getCustomerLocations(
        limit,
        undefined,
        estId ?? undefined,
      );
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function usePricingSuggestions() {
  return useQuery({
    queryKey: dashboardKeys.pricingSuggestions(),
    queryFn: async (): Promise<PricingSuggestions> => {
      const response = await dashboardService.getPricingSuggestions();
      return response.data.data;
    },
    staleTime: 10 * 60 * 1000,
  });
}

/**
 * Merchant's wallet balance (available + pending payout).
 * Backend: GET /payments/my-wallet
 */
export function useMyWallet() {
  const estId = useAuthStore(s => s.activeEstablishmentId);
  return useQuery({
    queryKey: dashboardKeys.myWallet(estId ?? undefined),
    queryFn: async (): Promise<MerchantWallet> => {
      const response = await dashboardService.getMyWallet(estId ?? undefined);
      return response.data.data;
    },
    staleTime: 60 * 1000,
  });
}

/**
 * The merchant's commission statement for the current month.
 *
 * With no establishment selected ("All locations") it asks for the statement
 * across every establishment the merchant owns. It used to be disabled there,
 * because a summed balance hides which location carries it - but a disabled
 * query reads as "loading", so the card showed a skeleton forever. The backend
 * now returns the balance per establishment (`dueByEstablishment`) alongside
 * the total, which answers the original concern without hiding the card.
 */
export function useCommissionStatement() {
  const estId = useAuthStore(s => s.activeEstablishmentId) ?? undefined;

  return useQuery({
    queryKey: dashboardKeys.commissionStatement(estId),
    queryFn: async (): Promise<MerchantCommissionStatement> => {
      const response = await dashboardService.getMyCommission(estId);
      return response.data.data;
    },
    // Moves only when an order completes; a shorter window is wasted requests.
    staleTime: 60 * 1000,
  });
}
