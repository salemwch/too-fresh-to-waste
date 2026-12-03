import type { ApiSchemas, OrderCancellationCode } from '@foodwaste/shared';
import type { SalesPeriod } from '@/types/payments';

// ─── Backend response envelope ──────────────────────────────────────────────
// The TransformInterceptor wraps all responses in { status, message?, data, meta?, timestamp }

export interface BackendEnvelope<T> {
  status: number;
  message?: string;
  data: T;
  meta?: PaginationMeta;
  timestamp: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

// ─── Order Stats ────────────────────────────────────────────────────────────

/**
 * Mirrors `OrdersService.getOrderStats`'s `OrderStatsResponse` (backend).
 * `totalRevenue` (summed `pricing.total`, food plus delivery - which a
 * merchant never receives), `totalEarnings` (duplicated the shared earnings
 * calculation) and `totalOriginalValue` (no reader left) were removed from
 * the backend response in Task 16; `averageOrderValue` (also
 * `$avg: 'pricing.total'`, the same customer-total figure) was removed in
 * Task 16's fix round 1. See `.claude/work/merchant-earnings.md` for the
 * decision record.
 */
export interface OrderStatsResponse {
  totalOrders: number;
  pendingOrders: number;
  confirmedOrders: number;
  readyOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  /** Sum of items[].quantity for picked_up orders (actual bag count) */
  bagsSaved: number;
}

// ─── Merchant Orders ────────────────────────────────────────────────────────

export interface PopulatedUser {
  _id: string;
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber?: string;
  avatar?: string;
  profileImage?: string;
}

interface PopulatedEstablishment {
  _id: string;
  name: string;
  address?: {
    street?: string;
    city?: string;
    postalCode?: string;
    country?: string;
  };
  phoneNumber?: string;
  type?: string;
  images?: string[];
  averageRating?: number;
}

interface OrderItem {
  offerId: string;
  offerTitle: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  originalPrice: number;
  discountAmount: number;
}

/**
 * A merchant never receives delivery money: the backend strips
 * `deliveryFee` and `total` from every merchant/location-manager order
 * response (`orders/utils/merchant-order-view.ts`). `subtotal` is the food
 * price after the offer discount - the figure this app may show.
 */
interface OrderPricing {
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  currency: string;
}

/**
 * Mirrors `OrderStatus` in packages/shared/src/enums/order.enum.ts.
 *
 * The three delivery states were missing here long after the driver role
 * shipped, so an order the driver had collected arrived with a status this app
 * could not name: the merchant's status badge fell through its lookup table and
 * rendered the raw i18n namespace, and a delivered order matched no tab. The
 * admin type already listed them, which is why only the merchant side broke.
 *
 * Pickup and delivery are separate chains — a delivery order never reaches
 * `ready_for_pickup` or `picked_up`, and a pickup order never reaches
 * `delivered`. Anything switching on this must handle both.
 */
export type OrderStatus =
  | 'pending'
  | 'pending_payment'
  | 'reserved'
  | 'confirmed'
  // Pickup chain
  | 'ready_for_pickup'
  | 'picked_up'
  // Delivery chain: a driver accepted, then collected, then handed over
  | 'driver_assigned'
  | 'out_for_delivery'
  | 'delivered'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'refunded';

/** `amount` (what the customer paid, food + delivery) is stripped for merchant/LM. */
interface OrderPaymentDetails {
  method: 'cash' | 'online' | 'pay_on_delivery';
  currency: string;
}

/**
 * The merchant's own frozen commission decision. Absent until pickup is
 * confirmed - `order.commission` is written by `CommissionService` at that
 * point, never before. Never delivery money.
 */
interface OrderCommission {
  merchantAmount: number;
}

export interface MerchantOrder {
  _id: string;
  orderNumber: string;
  status: OrderStatus;
  paymentStatus: string;
  paymentDetails: OrderPaymentDetails;
  customerId: PopulatedUser;
  establishmentId: PopulatedEstablishment | string;
  items: OrderItem[];
  pricing: OrderPricing;
  /** Present only after pickup is confirmed. */
  commission?: OrderCommission;
  /**
   * "Your earnings" (A2) - the same three-case calculation as the
   * Dashboard/Payments, built server-side by `orderEarningsFor`. Absent
   * entirely until the order has a commission moment (not yet picked up /
   * collected). `amount` is `null` for a REFUNDED order or a post-cutoff
   * order still awaiting its decision (`verifying: true`). Prefer this over
   * `commission.merchantAmount` for the order-detail "Your earnings" row -
   * `commission` alone cannot distinguish "not yet decided" from "nothing
   * owed".
   */
  earnings?: { amount: number | null; verifying: boolean };
  /**
   * Sent on the order view and on list rows. Absent only on an order from before
   * delivery existed, which is a pickup (the schema default): read it as
   * `=== 'delivery'`.
   */
  deliveryMode?: 'pickup' | 'delivery';
  /** Five wrong codes: no code closes this order until it is unlocked. */
  pickupLocked?: boolean;
  /**
   * Set when the platform cancelled the order because the store stopped
   * trading (trial or plan ended, or an admin suspension). Absent otherwise.
   */
  cancellationCode?: OrderCancellationCode;
  pickupDetails: {
    timeSlot?: string;
    scheduledDate?: string;
    /** The order's handover code: 4 digits, or 6 for an order placed before the change. */
    pickupCode?: string;
    instructions?: string;
  };
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Business Metrics (Analytics) ───────────────────────────────────────────

interface MetricValue {
  value: number;
  previousValue?: number;
  changePercentage?: number;
  trend: 'up' | 'down' | 'stable';
}

export interface BusinessMetrics {
  totalEarnings: MetricValue;
  totalOrders: MetricValue;
  /**
   * Food price after the offer discount, per completed order, over the same
   * Earnings population as `totalEarnings`. Never the customer total - a
   * merchant never sees delivery money. Replaces the old `averageOrderValue`
   * (built from `pricing.total`, food plus delivery) and `totalRevenue`,
   * which are both gone from the response.
   */
  averageFoodValue: MetricValue;
  conversionRate: MetricValue;
  customerAcquisitionCost: MetricValue;
  customerLifetimeValue: MetricValue;
  foodWasteSaved: MetricValue;
  carbonFootprintReduced: MetricValue;
  waterSaved: MetricValue;
  packagingSaved: MetricValue;
  energySaved: MetricValue;
}

export interface BusinessMetricsRequest {
  filters: {
    dateRange: {
      startDate: string;
      endDate: string;
    };
    granularity: {
      period: 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';
    };
    categories?: string[];
    establishmentIds?: string[];
  };
  /**
   * The same five periods as the Dashboard and Payments, resolved
   * server-side (Africa/Tunis) - overrides `filters.dateRange` when present.
   * `filters.dateRange` stays required for backward compatibility, but is
   * ignored once `period` is set.
   */
  period?: SalesPeriod;
  includeSustainability?: boolean;
  options?: {
    includeComparisons?: boolean;
  };
}

// ─── Quick Stats ────────────────────────────────────────────────────────────

export interface QuickStatsResponse {
  /** Merchant earnings (food only) - never the customer total. */
  revenue: number;
  orders: number;
  averageFoodValue: number;
  sustainability: {
    foodSaved: number;
    carbonReduced: number;
  };
  period: string;
  generatedAt: string;
}

// ─── Merchant Wallet ──────────────────────────────────────────────────────

export interface MerchantWallet {
  availableBalance: number;
  pendingBalance: number;
  currency: string;
}

// ─── My Establishment ────────────────────────────────────────────────────────

export interface DocumentMetadata {
  fileName: string;
  fileSize: number;
  mimeType: string;
  uploadedAt: string;
  uploadedBy?: string;
  verified?: boolean;
  verifiedAt?: string;
  verifiedBy?: string;
  expiryDate?: string;
  notes?: string;
}

/** @public — used via inline import() type in establishment page */
export interface LegalDocuments {
  siret?: string;
  license?: string;
  vatNumber?: string;
  businessLicenseUrl?: string;
  businessLicenseMetadata?: DocumentMetadata;
  foodSafetyLicenseUrl?: string;
  foodSafetyLicenseMetadata?: DocumentMetadata;
  insuranceDocumentUrl?: string;
  insuranceDocumentMetadata?: DocumentMetadata;
  taxCertificateUrl?: string;
  taxCertificateMetadata?: DocumentMetadata;
  ownerIdDocumentUrl?: string;
  ownerIdDocumentMetadata?: DocumentMetadata;
  /** `_id` names one in `GET /establishments/:id/documents/additional/url?documentId=`. */
  additionalDocuments?: Array<{
    _id?: string;
    type: string;
    url: string;
    metadata: DocumentMetadata;
  }>;
}

/** One shop of `GET /establishments/my-establishment`, as documented (`MyEstablishmentDto`). */
type MyEstablishmentDto = ApiSchemas['MyEstablishmentDto'];

/**
 * Where a shop stands for orders, worked out by the server
 * (`ShopOrdersStateDto`): its platform block, its own pause, a publishing stop
 * for today, and whether the pause and resume routes accept a request now.
 */
export type ShopOrdersState = MyEstablishmentDto['ordersState'];

/**
 * A shop of `my-establishment`: `_id`, `name`, `status` and `ordersState`
 * from the generated DTO; the rest is the stored document the route still
 * sends whole, hand-mirrored until the DTO documents it.
 */
export interface MyEstablishment extends Omit<MyEstablishmentDto, 'ordersState'> {
  /**
   * Required by the DTO. Optional here only so a dashboard deployed before
   * the API it talks to (web and API deploy separately) shows the shop with
   * no switch instead of failing on it.
   */
  ordersState?: ShopOrdersState;
  description?: string;
  type?: string;
  address?: {
    street?: string;
    city?: string;
    postalCode?: string;
    country?: string;
    coordinates?: {
      type: string;
      coordinates: [number, number];
    };
  };
  phoneNumber?: string;
  email?: string;
  website?: string;
  images?: string[];
  cuisineTypes?: string[];
  businessHours?: Record<string, { open: string; close: string; closed: boolean }>;
  acceptsReservations?: boolean;
  isVerified?: boolean;
  isActive?: boolean;
  averageRating?: number;
  totalReviews?: number;
  totalOffers?: number;
  completedOrders?: number;
  rejectionReason?: string;
  googlePlaceId?: string;
  profileImage?: string;
  legalDocuments?: LegalDocuments;
  createdAt?: string;
  updatedAt?: string;
  /** Trial / subscription lifecycle */
  subscriptionStatus?: 'trial' | 'paid' | 'suspended';
  trialEndsAt?: string;
  subscriptionTier?: 'standard' | 'pro';
  subscriptionCycle?: 'monthly' | 'yearly';
  subscriptionExpiresAt?: string;
}

// ─── Created offer (response from POST /offers) ──────────────────────────────

export interface CreatedOfferResponse {
  id: string;
}

// ─── Surprise Bag creation ───────────────────────────────────────────────────

interface SurpriseBagPickupSlot {
  startTime: string; // "18:00"
  endTime: string; // "19:00"
}

export type OfferBagType = 'surprise_bag' | 'specific_items' | 'meal_deal';

export interface CreateSurpriseBagPayload {
  title: string;
  description: string;
  establishmentId: string;
  type: OfferBagType;
  pricing: {
    originalPrice: number;
    discountedPrice: number;
  };
  totalQuantity: number;
  /** What the offer holds (`OfferItemDto`); omitted when the merchant chose none. */
  items?: ApiSchemas['OfferItemDto'][];
  /** Weight per bag as "<number> kg"; omitted when the merchant leaves it empty. */
  estimatedWeight?: string;
  availableFrom: string;
  availableUntil: string;
  pickupTimeSlots: SurpriseBagPickupSlot[];
  isPickupToday: boolean;
  isPickupTomorrow: boolean;
  timezone: string;
  /** True puts the offer on sale at once ("Publish now"); false saves a draft. */
  publish: boolean;
}

// ─── Merchant Offers ────────────────────────────────────────────────────────

interface OfferPricing {
  originalPrice: number;
  discountedPrice: number;
  discountPercentage: number;
  currency: string;
}

export interface MerchantOffer {
  id: string;
  title: string;
  type: string;
  image?: string;
  images?: string[];
  pricing: OfferPricing;
  /** total bags created (may not be returned by all endpoints) */
  totalQuantity?: number;
  /** bags reserved but not yet sold */
  reservedQuantity?: number;
  /** bags confirmed sold */
  soldQuantity?: number;
  /** totalQuantity - reservedQuantity - soldQuantity */
  availableQuantity: number;
  availableFrom?: string;
  availableUntil: string;
  pickupTimeSlots?: Array<{ startTime: string; endTime: string }>;
  isPickupToday?: boolean;
  isPickupTomorrow?: boolean;
  /**
   * Weight of one bag as stored ("1.5 kg"); absent when none was given. Typed
   * from the generated card so a renamed field fails to compile here instead
   * of opening the edit box empty.
   */
  estimatedWeight?: NonNullable<ApiSchemas['OfferCardDto']['estimatedWeight']>;
  status: string;
  /**
   * The Surprise Bag listing this offer is a day of; absent for an offer made
   * by hand. Typed from the generated card (`my-offers` sends
   * `OfferCardDto.listingId`), so a renamed field fails to compile here
   * instead of hiding the daily-bag marker.
   */
  listingId?: NonNullable<ApiSchemas['OfferCardDto']['listingId']>;
  isActive?: boolean;
  isFeatured: boolean;
  establishment: {
    name: string;
    averageRating?: number;
    totalReviews?: number;
    profileImage?: string;
  };
  ctaState: 'available' | 'low_stock' | 'sold_out';
  createdAt?: string;
}

/**
 * One offer of `GET /offers/my-offers/shortcuts`: a usual offer, or one of
 * yesterday's. `repeatable` is `yes` when it can be put on sale again now, or
 * says why not: still on sale (`on_sale`), or orders still being collected
 * (`collecting`). The server judges it the way reactivation does.
 */
export type OfferShortcut = ApiSchemas['OfferShortcutDto'];

/** At most 4 usual offers, and yesterday's: at most 50, `truncated` beyond. */
export type OfferShortcuts = ApiSchemas['OfferShortcutsDto'];

/** What reconciliation reads back from `GET /offers/:id` (the raw offer document). */
export interface OfferWindowReadback {
  status: string;
  availableUntil: string;
}

export interface ReactivateOfferPayload {
  availableFrom: string;
  availableUntil: string;
  pickupTimeSlots: Array<{ startTime: string; endTime: string }>;
  totalQuantity?: number;
  timezone?: string;
  isPickupToday?: boolean;
  isPickupTomorrow?: boolean;
  pricing?: { originalPrice: number; discountedPrice: number };
}

/**
 * Corrections to an offer that is still running.
 *
 * Every field is optional because the backend's UpdateOfferDto extends
 * `PartialType(CreateOfferDto)` — send only what changed. The edit form omits
 * untouched fields rather than echoing them back, so two merchants editing
 * different things cannot overwrite each other's correction.
 */
export interface UpdateOfferPayload {
  title?: string;
  totalQuantity?: number;
  pricing?: { originalPrice: number; discountedPrice: number };
  /** "1.5 kg", or '' to clear the weight. */
  estimatedWeight?: string;
}

// ─── Donation Pool ──────────────────────────────────────────────────────────

export type DonationPoolStatus =
  'active' | 'funded' | 'distributed' | 'archived' | 'season_complete';

export type DonationGoalCategory = 'TSHIRTS' | 'PANTS' | 'SHOES' | 'CHILDREN_STUDIES' | 'MEDICINE';

interface CategoryProgress {
  category: DonationGoalCategory;
  percent: number;
  totalItems: number;
  totalAmount: number;
  targetAmount: number;
  itemPrice: number;
  targetCount: number;
}

export interface CategoryPricingInput {
  category: DonationGoalCategory;
  itemPrice: number;
  targetCount: number;
}

export interface DonationStats {
  totalDonations: number;
  targetAmount: number;
  mealCount: number;
  contributorCount: number;
  progressPercentage: number;
  status: DonationPoolStatus;
  cause: string;
  activeGoalCategory: DonationGoalCategory;
  currency: string;
  targetDate?: string;
  categoryProgress: CategoryProgress[];
  season: number;
  goalIndex: number;
  completedGoals: DonationGoalCategory[];
}

// ─── Fund Ledger ─────────────────────────────────────────────────────────────
// Reuses DonationGoalCategory from the Donation Pool section above.

interface FundedItem {
  category: DonationGoalCategory;
  count: number;
  amountTnd: number;
}

export interface FundLedgerResponse {
  totalTnd: number;
  currency: 'TND';
  contributionCount: number;
  items: FundedItem[];
  totalItems: number;
  firstContributionAt: string | null;
}

// ─── Community Bag Goal ─────────────────────────────────────────────────────

export type MonthlyGoalStatus = 'active' | 'completed' | 'archived';

export interface MonthlyBagGoalStats {
  currentCount: number;
  targetCount: number;
  progressPercentage: number;
  remaining: number;
  cycleNumber: number;
  status: MonthlyGoalStatus;
  lastUpdatedAt: string;
  seasonName?: string;
  endDate?: string;
  participantCount?: number;
}

// ─── Sustainability ──────────────────────────────────────────────────────────

interface EsgTierInfo {
  name: string;
  label: string;
  badge: string | null;
  threshold: number;
  reached: boolean;
}

export interface EsgTierResponse {
  currentTier: string;
  currentLabel: string;
  currentBadge: string | null;
  bagsSaved: number;
  ringProgress: number;
  nextTier: string | null;
  nextMilestoneAt: number | null;
  remaining: number | null;
  allTiers: EsgTierInfo[];
}

export interface MonthlyGoalResponse {
  targetBagsPerMonth: number;
  currentMonthBags: number;
  progressPercentage: number;
  month: string;
  treesEquivalent: number;
}

export interface CarbonMetricsResponse {
  bagsSaved: number;
  foodWeightKg: number;
  carbonKgAvoided: number;
  waterLitersAvoided: number;
  packagingKgSaved: number;
  energyKwhSaved: number;
  carKmEquivalent: number;
  treesEquivalent: number;
  periodLabel: string;
}

export interface SocialImpactResponse {
  bagsSaved: number;
  mealsDistributed: number;
  peopleServedEstimate: number;
  foodWeightKg: number;
  estimatedValueTnd: number;
  periodLabel: string;
}

// ─── Leaderboard ─────────────────────────────────────────────────────────────

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  establishmentId: string;
  displayName: string;
  profileImage: string | null;
  isAnonymous: boolean;
  mealsSaved: number;
}

export interface MerchantRankResponse {
  rank: number;
  mealsSaved: number;
  totalParticipants: number;
  percentile: number;
}

// ─── Streak ───────────────────────────────────────────────────────────────────

export interface StreakResponse {
  currentStreak: number;
  longestStreak: number;
  freezesAvailable: number;
  lastListedDate: string | null;
  streakAtRisk: boolean;
  listedToday: boolean;
  nextFreezeAt: number;
}

// ─── Real-time Metrics (Analytics) ──────────────────────────────────────────

export interface RealTimeMetrics {
  activeUsers: number;
  ordersToday: number;
  revenueToday: number;
  activeOffers: number;
  pendingOrders: number;
  systemHealth: {
    responseTime: number;
    errorRate: number;
    uptime: number;
  };
  lastUpdated: string;
}

// ─── Customer Location (Analytics) ──────────────────────────────────────────

export interface CustomerLocationItem {
  city: string;
  count: number;
  percentage?: number;
}

// ─── Smart Pricing Suggestions ──────────────────────────────────────────────

/**
 * Advice keys emitted by the backend pricing engine. No prose crosses the API
 * boundary — the wording for each key lives in `messages/*.json`, so insights
 * render in the merchant's own locale instead of always in English.
 */
export type PricingInsightType =
  | 'price_above_zone'
  | 'price_below_zone'
  | 'low_fill_rate'
  | 'best_day'
  | 'best_hour'
  | 'low_discount';

export interface PricingInsight {
  type: PricingInsightType;
  impact: 'high' | 'medium' | 'low';
  /** Numeric values interpolated into the translated message. */
  params: Record<string, number>;
}

/**
 * Which population the merchant is being compared against.
 * `category_city` — same business type, same city (like-for-like peers)
 * `city`          — same city, all business types (too few like-for-like peers)
 * `none`          — no peers; the comparison is suppressed rather than faked
 */
type PricingZoneScope = 'category_city' | 'city' | 'none';

/** Where the suggested range came from, so the UI can explain itself. */
type PricingRangeBasis = 'own_history' | 'zone';

interface SuggestedPriceRange {
  min: number;
  max: number;
  currency: string;
  basis: PricingRangeBasis;
}

export interface PricingSuggestions {
  merchantStats: {
    avgDiscountedPrice: number;
    avgOriginalPrice: number;
    avgDiscountPercent: number;
    fillRate: number;
    totalOffers: number;
    totalSold: number;
    bestDayOfWeek: number | null;
    bestHour: number | null;
  };
  zoneStats: {
    avgDiscountedPrice: number;
    avgFillRate: number;
    totalMerchants: number;
    scope: PricingZoneScope;
  };
  insights: PricingInsight[];
  /** `null` when there is neither own history nor a peer set to reason from. */
  suggestedPriceRange: SuggestedPriceRange | null;
  /** Lets the UI state how much evidence sits behind the numbers. */
  sample: {
    windowDays: number;
    merchantOffers: number;
    merchantSoldOutOffers: number;
    peerMerchants: number;
  };
}

// ─── Merchant commission ─────────────────────────────────────────────────────

/**
 * The merchant's own commission statement.
 *
 * `sales - commission = received` for the period, which is identical to any
 * ordinary commission arrangement. The per-order lumpiness (full price on most
 * orders, a partial settlement on some) is a payout detail; the month is what
 * reconciles.
 *
 * The generated DTO, not a hand-written mirror: a backend rename or a new
 * required field (`roundsActive`) fails `type-check` here and in every fixture
 * typed with it (registration-chains.md, "Backend type <-> frontend type").
 */
export type MerchantCommissionStatement = ApiSchemas['MerchantCommissionStatementDto'];
