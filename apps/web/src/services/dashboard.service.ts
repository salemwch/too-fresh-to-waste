import type { ApiSchemas, paths } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import { isObjectIdString } from '@/lib/object-id';
import type {
  BackendEnvelope,
  OrderStatsResponse,
  MerchantOrder,
  BusinessMetrics,
  BusinessMetricsRequest,
  QuickStatsResponse,
  MerchantOffer,
  OfferShortcuts,
  OfferWindowReadback,
  MyEstablishment,
  CreateOneOffOfferPayload,
  CreatedOfferResponse,
  ReactivateOfferPayload,
  UpdateOfferPayload,
  DonationStats,
  MonthlyBagGoalStats,
  EsgTierResponse,
  MonthlyGoalResponse,
  CarbonMetricsResponse,
  SocialImpactResponse,
  LeaderboardEntry,
  MerchantRankResponse,
  StreakResponse,
  RealTimeMetrics,
  CustomerLocationItem,
  PricingSuggestions,
  MerchantWallet,
  MerchantCommissionStatement,
  FundLedgerResponse,
} from '@/types/dashboard';
import type { MerchantSalesChart, MerchantSalesSummary, SalesPeriod } from '@/types/payments';

/**
 * The search, type and sort the merchant Offers page sends, typed from the
 * route's OpenAPI query so a renamed or dropped parameter fails here.
 */
export type MerchantOfferFilters = Pick<
  NonNullable<paths['/api/v1/offers/my-offers']['get']['parameters']['query']>,
  'search' | 'type' | 'sortBy' | 'sortOrder'
>;

const ORDERS_BASE = '/orders';
const OFFERS_BASE = '/offers';
const ANALYTICS_BASE = '/analytics';
const ESTABLISHMENTS_BASE = '/establishments';
const DONATIONS_BASE = '/donations';
const COMMUNITY_GOAL_BASE = '/community-goal';
const SUSTAINABILITY_BASE = '/sustainability';
const LEADERBOARD_BASE = '/leaderboard';
const PAYMENTS_BASE = '/payments';
const MERCHANT_WINS_BASE = '/merchant-wins';

/** `GET /merchant-wins`: the My wins page, from the generated contract. */
export type MerchantWins = ApiSchemas['MerchantWinsResponseDto'];

export const dashboardService = {
  /** GET /merchant-wins?period=&establishmentId= */
  getMerchantWins(period: SalesPeriod, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantWins>>(MERCHANT_WINS_BASE, {
      params: { period, ...(establishmentId ? { establishmentId } : {}) },
    });
  },

  /** GET /orders/merchant-sales-summary?period=&establishmentId= */
  getSalesSummary(period: SalesPeriod, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantSalesSummary>>(
      `${ORDERS_BASE}/merchant-sales-summary`,
      {
        params: { period, ...(establishmentId ? { establishmentId } : {}) },
      },
    );
  },

  /** GET /orders/merchant-sales-chart?period=&establishmentId= */
  getSalesChart(period: SalesPeriod, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantSalesChart>>(
      `${ORDERS_BASE}/merchant-sales-chart`,
      {
        params: { period, ...(establishmentId ? { establishmentId } : {}) },
      },
    );
  },

  /** GET /orders/stats?period= - resolved server-side in Africa/Tunis. */
  getOrderStats(period?: SalesPeriod, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<OrderStatsResponse>>(`${ORDERS_BASE}/stats`, {
      params: {
        ...(period ? { period } : {}),
        ...(establishmentId ? { establishmentId } : {}),
      },
    });
  },

  /**
   * GET /orders/merchant-orders?page=&limit=
   * Paginated list of orders for the authenticated merchant
   */
  getMerchantOrders(page = 1, limit = 10, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantOrder[]>>(`${ORDERS_BASE}/merchant-orders`, {
      params: {
        page,
        limit,
        ...(establishmentId && establishmentId !== 'all' ? { establishmentId } : {}),
      },
    });
  },

  /**
   * GET /orders/:id
   * Single order detail for merchant (includes pickupCode). Only an ObjectId
   * is sent: anything else is refused before a request, since `.` and `..`
   * survive encodeURIComponent and would point the request at another route.
   */
  getOrderById(id: string) {
    if (!isObjectIdString(id)) return Promise.reject(new Error('Refused: not an order id'));
    return apiClient.get<BackendEnvelope<MerchantOrder>>(
      `${ORDERS_BASE}/${encodeURIComponent(id)}`,
    );
  },

  /**
   * PATCH /orders/:id/cancel
   * Merchant cancels an active order with a reason.
   */
  cancelOrder(id: string, reason: string) {
    return apiClient.patch<BackendEnvelope<MerchantOrder>>(`${ORDERS_BASE}/${id}/cancel`, {
      reason,
    });
  },

  /**
   * PATCH /orders/:id/unlock-pickup
   * Reopens a code five wrong attempts locked. The merchant on its own order,
   * a location manager on the assigned location, an admin on any order.
   */
  unlockPickup(id: string) {
    return apiClient.patch<BackendEnvelope<MerchantOrder>>(`${ORDERS_BASE}/${id}/unlock-pickup`);
  },

  /**
   * GET /offers/my-offers?page=&limit=&status=&search=&type=&sortBy=&sortOrder=
   * Paginated list of offers owned by the authenticated merchant. The search,
   * type and sort run on the server, across every page.
   */
  getMerchantOffers(
    page = 1,
    limit = 10,
    status?: string,
    establishmentId?: string,
    filters: MerchantOfferFilters = {},
  ) {
    return apiClient.get<BackendEnvelope<MerchantOffer[]>>(`${OFFERS_BASE}/my-offers`, {
      params: {
        page,
        limit,
        ...(status ? { status } : {}),
        ...(establishmentId && establishmentId !== 'all' ? { establishmentId } : {}),
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.type ? { type: filters.type } : {}),
        ...(filters.sortBy ? { sortBy: filters.sortBy } : {}),
        ...(filters.sortOrder ? { sortOrder: filters.sortOrder } : {}),
      },
    });
  },

  /**
   * GET /offers/my-offers/shortcuts?establishmentId=
   * The shop's usual offers and yesterday's, for the Offers page shortcuts.
   * No shop (or "all") asks for every shop the merchant may manage.
   */
  getOfferShortcuts(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<OfferShortcuts>>(`${OFFERS_BASE}/my-offers/shortcuts`, {
      params: establishmentId && establishmentId !== 'all' ? { establishmentId } : {},
    });
  },

  /**
   * GET /offers/:id
   * One offer as stored. Read back after a reactivation whose answer was lost,
   * to learn whether it went through.
   */
  getOffer(offerId: string) {
    return apiClient.get<BackendEnvelope<OfferWindowReadback>>(`${OFFERS_BASE}/${offerId}`);
  },

  /**
   * POST /analytics/business-metrics
   * Comprehensive business KPIs (revenue, orders, sustainability)
   */
  getBusinessMetrics(request: BusinessMetricsRequest) {
    return apiClient.post<BackendEnvelope<BusinessMetrics>>(
      `${ANALYTICS_BASE}/business-metrics`,
      request,
    );
  },

  /**
   * GET /analytics/quick-stats?period=
   * Lightweight KPI snapshot for a given period
   */
  getQuickStats(period: 'today' | 'week' | 'month' | 'quarter' = 'month') {
    return apiClient.get<BackendEnvelope<QuickStatsResponse>>(`${ANALYTICS_BASE}/quick-stats`, {
      params: { period },
    });
  },

  /**
   * GET /establishments/my-establishment
   * Returns the list of establishments owned by the authenticated merchant.
   */
  getMyEstablishment() {
    return apiClient.get<BackendEnvelope<MyEstablishment[]>>(
      `${ESTABLISHMENTS_BASE}/my-establishment`,
    );
  },

  /**
   * GET /payments/my-wallet?establishmentId=
   * Available/pending payout balance for the authenticated merchant.
   */
  getMyWallet(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantWallet>>(`${PAYMENTS_BASE}/my-wallet`, {
      params: {
        ...(establishmentId ? { establishmentId } : {}),
      },
    });
  },

  /**
   * GET /payments/my-commission/:establishmentId
   * Sold, commission and received for the period, plus the outstanding balance.
   */
  getMyCommission(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantCommissionStatement>>(
      establishmentId
        ? `${PAYMENTS_BASE}/my-commission/${establishmentId}`
        : `${PAYMENTS_BASE}/my-commission`,
    );
  },

  /**
   * POST /offers (multipart/form-data when image provided, JSON otherwise)
   * Sends offer data + image in a single request so the offer is created
   * with its image atomically - no second upload step needed.
   */
  createOneOffOffer(payload: CreateOneOffOfferPayload, imageFile?: File | null) {
    if (!imageFile) {
      return apiClient.post<BackendEnvelope<CreatedOfferResponse>>(`${OFFERS_BASE}`, payload);
    }

    const formData = new FormData();
    formData.append('images', imageFile, imageFile.name);
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'pricing' && typeof value === 'object' && value !== null) {
        const pricing = value as Record<string, unknown>;
        for (const [pk, pv] of Object.entries(pricing)) {
          formData.append(`pricing[${pk}]`, String(pv));
        }
      } else if (key === 'items' && Array.isArray(value)) {
        // items[i][id], items[i][name]: the nested form the API's multipart parser reads.
        value.forEach((item: { id: string; name?: string }, i: number) => {
          formData.append(`items[${i}][id]`, item.id);
          if (item.name !== undefined) formData.append(`items[${i}][name]`, item.name);
        });
      } else if (key === 'pickupTimeSlots' && Array.isArray(value)) {
        value.forEach((slot: Record<string, string>, i: number) => {
          formData.append(`pickupTimeSlots[${i}][startTime]`, slot.startTime);
          formData.append(`pickupTimeSlots[${i}][endTime]`, slot.endTime);
        });
      } else if (value !== undefined && value !== null) {
        formData.append(key, String(value));
      }
    }

    return apiClient.post<BackendEnvelope<CreatedOfferResponse>>(`${OFFERS_BASE}`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * PATCH /offers/:id  (multipart/form-data)
   * Upload a single image to an existing offer after creation.
   * The field name 'images' matches FilesInterceptor('images', 5) in the controller.
   */
  uploadOfferImage(offerId: string, imageFile: File) {
    const formData = new FormData();
    formData.append('images', imageFile, imageFile.name);
    return apiClient.patch<BackendEnvelope<unknown>>(`${OFFERS_BASE}/${offerId}/images`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * PATCH /offers/:id/status
   * Merchant can set: active | draft | cancelled
   * Admin can set all statuses including suspended.
   */
  updateOfferStatus(offerId: string, status: string) {
    return apiClient.patch<BackendEnvelope<{ id: string; status: string }>>(
      `${OFFERS_BASE}/${offerId}/status`,
      { status },
    );
  },

  /**
   * PATCH /offers/:id/pause
   * Takes an offer on sale off sale for now: no new reservation, the ones
   * made go ahead, the window keeps running. Refused once the window has passed
   * or when the offer is not on sale.
   */
  pauseOffer(offerId: string) {
    return apiClient.patch<BackendEnvelope<ApiSchemas['OfferPauseStateDto']>>(
      `${OFFERS_BASE}/${offerId}/pause`,
    );
  },

  /**
   * PATCH /offers/:id/resume
   * Puts a paused offer back on sale (active, or sold out with no bag left).
   * Refused once its window has passed or while the shop cannot trade.
   */
  resumeOffer(offerId: string) {
    return apiClient.patch<BackendEnvelope<ApiSchemas['OfferPauseStateDto']>>(
      `${OFFERS_BASE}/${offerId}/resume`,
    );
  },

  /**
   * DELETE /offers/:id
   * Soft-delete - sets isDeleted=true, status=cancelled.
   * Fails if offer has active reservations (reservedQuantity > 0).
   */
  deleteOffer(offerId: string) {
    return apiClient.delete<BackendEnvelope<{ offerId: string }>>(`${OFFERS_BASE}/${offerId}`);
  },

  /**
   * PATCH /offers/:id/enable
   * Sets isActive = true (offer becomes visible to customers again).
   */
  enableOffer(offerId: string) {
    return apiClient.patch<BackendEnvelope<unknown>>(`${OFFERS_BASE}/${offerId}/enable`);
  },

  /**
   * PATCH /offers/:id/disable
   * Sets isActive = false (hides from listings without cancelling).
   * Fails if reservedQuantity > 0.
   */
  disableOffer(offerId: string) {
    return apiClient.patch<BackendEnvelope<unknown>>(`${OFFERS_BASE}/${offerId}/disable`);
  },

  /**
   * PATCH /offers/:id/reactivate
   * Reactivates an expired / cancelled offer with new availability window.
   */
  reactivateOffer(offerId: string, payload: ReactivateOfferPayload) {
    return apiClient.patch<BackendEnvelope<MerchantOffer>>(
      `${OFFERS_BASE}/${offerId}/reactivate`,
      payload,
    );
  },

  /**
   * PATCH /offers/:id
   * Corrects a live or draft offer in place.
   *
   * Distinct from reactivateOffer, which opens a *new* availability window on a
   * finished offer. This one edits an offer that is still running, so a merchant
   * who mistyped a price or a quantity can fix it rather than cancel and repost.
   *
   * The endpoint is declared multipart because it also accepts image uploads.
   * Multer ignores a request that is not multipart, so a plain JSON body still
   * reaches `@Body()` - images are edited elsewhere.
   */
  updateOffer(offerId: string, payload: UpdateOfferPayload) {
    return apiClient.patch<BackendEnvelope<MerchantOffer>>(`${OFFERS_BASE}/${offerId}`, payload);
  },

  // ── Donation Pool ──────────────────────────────────────────────────────

  /**
   * GET /donations/stats
   * Public donation pool statistics (no auth required). The active pool, or
   * the completed season waiting for approval; null when neither exists.
   */
  getDonationStats() {
    return apiClient.get<BackendEnvelope<DonationStats | null>>(`${DONATIONS_BASE}/stats`);
  },

  // ── Admin donation pool ───────────────────────────────────────────────
  /** The same pool as getDonationStats, for the admin page; null when none exists. */
  getAdminDonationPool() {
    return apiClient.get<BackendEnvelope<DonationStats | null>>('/admin/donations/pool');
  },

  updateAdminDonationPool(payload: {
    targetAmount?: number;
    cause?: string;
    activeGoalCategory?: string;
    targetDate?: string | null;
    categoryPricing?: Array<{ category: string; itemPrice: number; targetCount: number }>;
  }) {
    return apiClient.patch<BackendEnvelope<DonationStats>>('/admin/donations/pool', payload);
  },

  /** `season` is the round the admin saw (none when no pool was shown); another round now is a 409. */
  resetAdminDonationPool(season: number | undefined) {
    return apiClient.post<BackendEnvelope<DonationStats>>(
      '/admin/donations/pool/reset',
      season === undefined ? {} : { season },
    );
  },

  getAdminDonationHistory() {
    return apiClient.get<
      BackendEnvelope<
        Array<{
          season: number;
          pools: Array<{
            _id: string;
            activeGoalCategory: string;
            targetAmount: number;
            currentAmount: number;
            status: string;
            cause: string;
            startDate: string;
            archivedAt?: string;
            contributorCount: number;
            mealCount: number;
            goalIndex: number;
            completedGoals: string[];
          }>;
        }>
      >
    >('/admin/donations/history');
  },

  // ── Monthly Bag Goal ───────────────────────────────────────────────────

  /**
   * GET /community-goal/stats
   * Public community bag goal progress (no auth required).
   */
  getMonthlyBagGoalStats() {
    return apiClient.get<BackendEnvelope<MonthlyBagGoalStats>>(`${COMMUNITY_GOAL_BASE}/stats`);
  },

  getAdminMonthlyBagGoal() {
    return apiClient.get<BackendEnvelope<MonthlyBagGoalStats>>(`${COMMUNITY_GOAL_BASE}/stats`);
  },

  updateAdminMonthlyBagGoal(payload: {
    targetCount: number;
    seasonName?: string;
    endDate?: string;
  }) {
    return apiClient.post<BackendEnvelope<MonthlyBagGoalStats>>(
      '/admin/community-goal/target',
      payload,
    );
  },

  resetAdminMonthlyBagGoal() {
    return apiClient.post<BackendEnvelope<MonthlyBagGoalStats>>('/admin/community-goal/reset');
  },

  // ── Sustainability ─────────────────────────────────────────────────────

  getEsgTier(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<EsgTierResponse>>(`${SUSTAINABILITY_BASE}/tier`, {
      params: { ...(establishmentId ? { establishmentId } : {}) },
    });
  },

  getMonthlyGoal(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MonthlyGoalResponse>>(
      `${SUSTAINABILITY_BASE}/monthly-goal`,
      { params: { ...(establishmentId ? { establishmentId } : {}) } },
    );
  },

  updateMonthlyGoal(targetBagsPerMonth: number, establishmentId?: string) {
    return apiClient.patch<BackendEnvelope<MonthlyGoalResponse>>(
      `${SUSTAINABILITY_BASE}/monthly-goal`,
      { targetBagsPerMonth },
      { params: { ...(establishmentId ? { establishmentId } : {}) } },
    );
  },

  /** GET /sustainability/carbon-metrics?period=&since= - `period` wins when both are sent. */
  getCarbonMetrics(period?: SalesPeriod, since?: string, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<CarbonMetricsResponse>>(
      `${SUSTAINABILITY_BASE}/carbon-metrics`,
      {
        params: {
          ...(period ? { period } : {}),
          ...(since ? { since } : {}),
          ...(establishmentId ? { establishmentId } : {}),
        },
      },
    );
  },

  /** GET /sustainability/social-impact?period=&since= - `period` wins when both are sent. */
  getSocialImpact(period?: SalesPeriod, since?: string, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<SocialImpactResponse>>(
      `${SUSTAINABILITY_BASE}/social-impact`,
      {
        params: {
          ...(period ? { period } : {}),
          ...(since ? { since } : {}),
          ...(establishmentId ? { establishmentId } : {}),
        },
      },
    );
  },

  downloadCarbonBalanceReport() {
    return apiClient.get(`${SUSTAINABILITY_BASE}/reports/carbon-balance`, {
      responseType: 'blob',
    });
  },

  /**
   * GET /sustainability/fund-ledger?establishmentId=
   * Charity donation contributions funded by this merchant's orders.
   */
  getFundLedger(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<FundLedgerResponse>>(
      `${SUSTAINABILITY_BASE}/fund-ledger`,
      {
        params: {
          ...(establishmentId ? { establishmentId } : {}),
        },
      },
    );
  },

  // ── Leaderboard ────────────────────────────────────────────────────────────

  getLeaderboard(limit = 50) {
    return apiClient.get<BackendEnvelope<LeaderboardEntry[]>>(LEADERBOARD_BASE, {
      params: { limit },
    });
  },

  getMyRank(establishmentId?: string) {
    return apiClient.get<BackendEnvelope<MerchantRankResponse>>(`${LEADERBOARD_BASE}/my-rank`, {
      params: { ...(establishmentId ? { establishmentId } : {}) },
    });
  },

  updateLeaderboardPreference(anonymous: boolean) {
    return apiClient.patch<BackendEnvelope<{ message: string }>>(`${LEADERBOARD_BASE}/preference`, {
      anonymous,
    });
  },

  getStreakData() {
    return apiClient.get<BackendEnvelope<StreakResponse>>(`${SUSTAINABILITY_BASE}/streak`);
  },

  // ── Analytics ─────────────────────────────────────────────────────────────

  getRealTimeMetrics() {
    return apiClient.get<BackendEnvelope<RealTimeMetrics>>(`${ANALYTICS_BASE}/real-time`);
  },

  getCustomerLocations(limit = 5, startDate?: string, establishmentId?: string) {
    return apiClient.get<BackendEnvelope<CustomerLocationItem[]>>(
      `${ORDERS_BASE}/merchant-customer-locations`,
      {
        params: {
          limit,
          ...(startDate ? { startDate } : {}),
          ...(establishmentId ? { establishmentId } : {}),
        },
      },
    );
  },

  getPricingSuggestions() {
    return apiClient.get<BackendEnvelope<PricingSuggestions>>('/offers/pricing-suggestions');
  },
};
