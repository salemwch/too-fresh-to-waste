import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import {
  ClientSession,
  Connection,
  FilterQuery,
  Model,
  Types,
  isValidObjectId,
  PipelineStage,
  FlattenMaps,
  UpdateQuery,
} from 'mongoose';

import { OPEN_ORDER_STATUSES, UserRole, millimesOf, offerCategoriesOf } from '@foodwaste/shared';
import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CacheService } from '../common/services/cache.service';
import { CronLockService } from '../common/services/cron-lock.service';
import { AppLoggerService } from '../common/services/logger.service';
import { haversineMeters } from '../common/utils/geo.util';
import { RegexSecurityUtil, type WordCondition } from '../common/utils/regex-security.util';
import { TimezoneUtil } from '../common/utils/timezone.util';
import { firstShopPhoto } from '../common/utils/shop-photo.util';
import { refIdOf } from '../common/utils/mongo.utils';
import { EstablishmentsService } from '../establishments/establishments.service';
import { resolveEstablishmentScope } from '../establishments/utils/establishment-scope.util';
import { assertShopStaff } from '../establishments/utils/shop-staff.util';
import { storeStopCode, type StoreTradingInput } from '../establishments/utils/store-trading.util';
import { StreakService } from '../sustainability/services/streak.service';
import {
  EstablishmentDocument,
  EstablishmentType,
  type OrdersPause,
  type OwnerHold,
} from '../establishments/schemas/establishment.schema';
import {
  OWNER_STANDING_PROJECTION,
  heldForOwner,
  heldStatusOf,
  ownerLetsShopTrade,
  type OwnerStanding,
  type ShopHoldSync,
} from '../establishments/utils/owner-hold.util';

import {
  MIN_EXISTENCE_MS,
  URGENCY_THRESHOLD_MS,
  AUTO_FEATURE_ENABLED,
  AUTO_FEATURE_CRON_SCHEDULE,
  MIN_EXISTENCE_HOURS,
  URGENCY_THRESHOLD_HOURS,
} from './config/featuring.config';
import { CreateOfferDto } from './DTO/create-offer.dto';
import {
  assertCanPublish,
  assertNoOwnerHold,
  assertPublishingNotStopped,
  assertShopNotPaused,
  assertStoreTrading,
  ownerHoldRefusal,
  publishingDayOf,
  tradingRefusal,
  type PublishGateInput,
} from './utils/publish-gate.util';
import {
  DailyAvailability,
  type DailyAvailabilityDocument,
} from '../availability/schemas/daily-availability.schema';
import type { PublishingStop } from '../establishments/schemas/establishment.schema';
import { OfferCardDto } from './DTO/offer-list.dto';
import type { MyOffersFilters } from './DTO/my-offers-query.dto';
import type { OfferShortcutDto, OfferShortcutsDto } from './DTO/offer-shortcuts.dto';
import { ReactivateOfferDto } from './DTO/reactivate-offer.dto';
import { SearchOffersDto, OfferSortField } from './DTO/search-offers.dto';
import { UpdateOfferDto } from './DTO/update-offer.dto';
import { OfferPresenter } from './presenters/offer.presenter';
import { resolveEstablishmentTypeFilter } from './utils/establishment-type-filter.util';
import {
  HOLDS_RESERVATIONS,
  NO_RESERVATIONS,
  TOGGLABLE_STATUSES,
  judgedStatus,
  onSaleRefusal,
  pauseRefusal,
  reactivationStateOf,
  resumeRefusal,
  retotalRefusal,
  ruleFor,
  windowStillOpen,
  type OfferStatusRule,
} from './utils/offer-status-machine.util';
import {
  MADE_BY_HAND,
  SHORTCUT_FIELDS,
  USUAL_STATUSES,
  YESTERDAY_OFFERS_MAX,
  YESTERDAY_STATUSES,
  pickUsual,
  previousTunisDay,
  toOfferShortcut,
  usualRecencyCutoff,
  type ShortcutRow,
} from './utils/offer-shortcuts.util';
import {
  stockStatusTarget,
  syncSoldOutStatus,
  type SoldOutTransition,
} from './utils/offer-stock-status.util';
import {
  ORDERABLE_FIELDS,
  afterWrite,
  comebackReasonOf,
  windowOpenAt,
  withComebackStamp,
  type OrderableOffer,
} from './utils/orderable.util';
import { validatedOfferPricing, type OfferPricing } from './utils/offer-pricing.util';
import { paidPriceStages } from './utils/paid-price.stages';
import { isPriceReduced, PRICE_REDUCED_PROJECTION } from './utils/price-reduced.util';
import { pickupMinutes } from './utils/pickup-time.util';
import { urgentWindowOf } from './utils/urgent-window.util';
import {
  Offer,
  OfferDocument,
  OfferStatus,
  OfferType,
  Currency,
  type OfferDynamicPricing,
  type OfferPause,
  type OfferPauseScope,
} from './schemas/offer.schema';
import {
  ListingOfferEvent,
  type ListingOfferEventDocument,
  type ListingOfferEventType,
} from './schemas/listing-offer-event.schema';

import { appError } from '../common/errors';
// OFFER_LIST_FIELDS no longer needed — aggregation pipelines select fields via $project

/**
 * Advice keys emitted by the pricing engine. The backend never sends prose —
 * each insight is a key plus numeric parameters, and the client owns the
 * wording so it can be rendered in the merchant's locale (en / fr / ar).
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
  /** Numbers only — formatting and pluralisation belong to the locale layer. */
  params: Record<string, number>;
}

/**
 * Which population the merchant is being compared against.
 * `category_city` — same establishment type, same city (a like-for-like peer set)
 * `city`          — same city, all establishment types (fallback: too few peers)
 * `none`          — no peers at all; the comparison is suppressed rather than faked
 */
export type PricingZoneScope = 'category_city' | 'city' | 'none';

/** Where the suggested range came from, so the UI can explain itself. */
export type PricingRangeBasis = 'own_history' | 'zone';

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
  suggestedPriceRange: {
    min: number;
    max: number;
    currency: string;
    basis: PricingRangeBasis;
  } | null;
  /** Lets the UI state how much evidence is behind the numbers. */
  sample: {
    windowDays: number;
    merchantOffers: number;
    merchantSoldOutOffers: number;
    peerMerchants: number;
  };
}

/** Internal shape returned by the merchant-side pricing aggregation. */
interface MerchantPricingStats {
  avgDiscountedPrice: number;
  avgOriginalPrice: number;
  avgDiscountPercent: number;
  /** Average price of offers that actually sold through. */
  avgSoldOutPrice: number;
  fillRate: number;
  totalOffers: number;
  totalSold: number;
  /** Offers that finished running (sold out or expired). */
  concludedOffers: number;
  soldOutOffers: number;
  bestDayOfWeek: number | null;
  bestHour: number | null;
}

/** Internal shape returned by the peer-comparison aggregation. */
interface ZonePricingStats {
  avgDiscountedPrice: number;
  avgFillRate: number;
  totalMerchants: number;
  scope: PricingZoneScope;
}

/** The one point pricing suggestions are about, for a location manager. */
type PricingEstablishment = Pick<EstablishmentDocument, '_id' | 'address' | 'type'>;
/**
 * Base offer properties required by presenter (minimum interface)
 * Ensures type safety while allowing flexibility for different query types
 *
 * ✅ TYPE SAFETY: Defines minimum required fields without relying on `any`
 */
interface OfferBase {
  _id: unknown;
  title: string;
  type: OfferType;
  images?: string[];
  pricing: {
    originalPrice: number;
    discountedPrice: number;
    discountPercentage: number;
    currency: Currency;
  };
  totalQuantity: number;
  soldQuantity: number;
  reservedQuantity: number;
  availableFrom: Date;
  availableUntil: Date;
  pickupTimeSlots?: Array<{
    startTime: string;
    endTime: string;
  }>;
  status: OfferStatus;
  establishmentId?: unknown;
  merchantId?: unknown;
  isFeaturedManual?: boolean;
  isFeaturedAuto?: boolean;
  featuredAt?: Date;
  isPickupToday?: boolean;
  isPickupTomorrow?: boolean;
  estimatedWeight?: string;
  listingId?: unknown;
}

/**
 * Lean result type for Offer documents
 * Combines Mongoose lean results with optional aggregation fields
 *
 * ✅ TYPE SAFETY: Union of FlattenMaps and OfferBase for maximum compatibility
 */
export type OfferLean = (FlattenMaps<OfferDocument> | OfferBase) & {
  distance?: number;
};

/**
 * Module scope rather than an instance field: stateless, and the specs build
 * this service with Object.create(prototype), which skips field initialisers.
 */
const searchRegex = new RegexSecurityUtil();

// Core business interfaces for type safety
interface MongoQuery {
  isDeleted?: { $ne: boolean };
  /** `{ $in: [] }` matches nothing: a status the caller may not list. */
  status?: OfferStatus | { $in: OfferStatus[] };
  isActive?: boolean;
  /** The typed search, kept apart from `$or` (the featured filter uses it). */
  $and?: WordCondition[];
  type?: string;
  isFeaturedManual?: boolean;
  isFeaturedAuto?: boolean;
  $or?: Array<{ isFeaturedManual?: boolean; isFeaturedAuto?: boolean }>;
  /** `{ $in: [...] }`: the shops `GET /offers/my-offers` lists. */
  establishmentId?: Types.ObjectId | { $in: Types.ObjectId[] };
  merchantId?: Types.ObjectId;
  categories?: { $in: string[] };
  tags?: { $in: string[] };
  'pricing.discountedPrice'?: {
    $gte?: number;
    $lte?: number;
  };
  'pricing.discountPercentage'?: { $gte: number };
  availableFrom?: { $lte: Date };
  availableUntil?: { $gte: Date } | { $lte: Date; $gte: Date };
  'establishment.address.coordinates'?: {
    $near: {
      $geometry: {
        type: 'Point';
        coordinates: [number, number];
      };
      $maxDistance: number;
    };
  };
}

interface MongoSort {
  [field: string]: 1 | -1;
}

interface AggregateCountResult {
  total: number;
}

interface OfferPickupTimeSlot {
  startTime: string;
  endTime: string;
  maxOrders?: number | undefined; // Optional — business decides. No limit if unset.
  currentOrders?: number | undefined;
}

/** What every new offer is checked on (`newOffer`), whoever makes it. */
interface NewOfferFields {
  pricing: Partial<OfferPricing>;
  pickupTimeSlots: OfferPickupTimeSlot[];
  totalQuantity: number;
  availableFrom: Date;
  availableUntil: Date;
}

/**
 * One day of a Surprise Bag listing, as it goes on sale
 * (`publishFromListing`): the listing's bag, today's quantity, its pickup on
 * that day.
 */
export interface ListingDayOffer {
  listingId: Types.ObjectId;
  /** The Tunis day, `YYYY-MM-DD`. */
  availabilityDate: string;
  establishmentId: Types.ObjectId;
  title: string;
  description: string;
  categories: string[];
  images: string[];
  pricing: Partial<OfferPricing>;
  totalQuantity: number;
  pickupTimeSlots: Array<{ startTime: string; endTime: string }>;
  /** The pickup's end that day. */
  availableUntil: Date;
  /** When the listing has dynamic pricing on: its five levels, starting at level 0 (`dayDynamicPricing`). */
  dynamicPricing?: Pick<
    OfferDynamicPricing,
    'startPrice' | 'deepestDiscount' | 'levels' | 'level' | 'checkpoint'
  >;
}

/** What `publishFromListing` put on sale, and whose listing streak it counts for. */
export interface ListingPublication {
  offerId: Types.ObjectId;
  listingOwnerId: string | null;
}

interface StatusUpdateData extends PublicationFields {
  status: OfferStatus;
}

/** What a publication writes beside the status (see `publishes`). */
interface PublicationFields {
  publishedAt?: Date;
  isActive?: true;
}

/** Populated establishment reference returned by aggregation lookups */
interface PopulatedEstRef {
  _id?: Types.ObjectId;
  address?: { coordinates?: { coordinates?: number[] } };
}

interface FavoriteSignalRecord {
  type?: string;
  itemId?: Types.ObjectId | string;
  itemName?: string;
}

/**
 * A discovery page in the shape it is cached: identical for every viewer.
 *
 * ## Why this type exists
 *
 * The featured and urgent lists used to be cached under a key containing the
 * caller's `userId`, because the cards carry `isFavorite`. That made the cache
 * per-user rather than shared, and at 50k users it stops being a cache at all:
 * a session is "open the app, browse, leave", which is over long before the
 * 60–120s TTL can be reused, so nearly every home screen ran the full
 * aggregation — the exact query the cache existed to avoid. It also stored
 * ~50k near-identical copies of the same list, and made each offer mutation's
 * `delByPrefix` SCAN walk all of them.
 *
 * The fix is to cache only what every viewer shares, and compute the two
 * per-viewer fields in process:
 *
 * - `isFavorite` — from the viewer's favourite ids (one indexed query).
 * - `distance`   — pure arithmetic from `coordinates` below.
 *
 * Both are microseconds of CPU against a multi-stage `$lookup` aggregation, so
 * one cache entry now serves every user *and* every location.
 */
interface CachedOfferPage {
  /** Cards with `isFavorite` and `distance` deliberately unset. */
  data: OfferCardDto[];
  total: number;
  /**
   * `offerId -> [lng, lat]`, used only to recompute `distance` per request.
   *
   * Carried alongside the cards rather than on them because `OfferCardDto`
   * intentionally exposes no establishment address — see the privacy note on
   * that DTO. These coordinates never reach a client; they exist so the
   * location-aware variant can share the same cache entry as everyone else,
   * instead of bypassing the cache entirely as it did before.
   */
  coordinates: Record<string, [number, number]>;
}

/** The signed-in caller of `GET /offers/:id`, as `req.user` carries it. */
export interface OfferViewer {
  userId: string;
  role: UserRole | string;
  assignedEstablishmentId?: string | undefined;
}

/**
 * The caller of a method that takes its parts one by one (`update`, `remove`,
 * `reactivateOffer`, `toggleOfferActive`); an empty assigned point is none.
 */
function viewerOf(
  userId: string,
  role: UserRole | string,
  assignedEstablishmentId?: string,
): OfferViewer {
  return {
    userId,
    role,
    ...(assignedEstablishmentId ? { assignedEstablishmentId } : {}),
  };
}

/** Administrators and moderators see every offer and every contact. */
function isStaff(viewer: OfferViewer): boolean {
  return viewer.role === UserRole.ADMIN || viewer.role === UserRole.MODERATOR;
}

/** What `pauseOffer` and `resumeOffer` answer: the sale state after the change. */
export interface OfferPauseState {
  _id: Types.ObjectId;
  status: OfferStatus;
  isActive: boolean;
  pause?: OfferPause;
}

const PAUSE_STATE_FIELDS = '_id status isActive pause';

/**
 * The statuses a merchant or location manager may put an offer in. The rest
 * are set by the platform: EXPIRED by the expiry job, SUSPENDED by
 * moderation and establishment suspension. Only an administrator sets those
 * by hand.
 */
const MERCHANT_SETTABLE_STATUSES: ReadonlySet<string> = new Set([
  OfferStatus.ACTIVE,
  OfferStatus.DRAFT,
  OfferStatus.CANCELLED,
  OfferStatus.SOLD_OUT,
]);

/**
 * The statuses anyone may list: what a shop shows the public. Drafts,
 * cancelled and suspended offers are listed only to those who work on the
 * shop (see `listsAsInsider`).
 */
const PUBLIC_LIST_STATUSES: ReadonlySet<string> = new Set([
  OfferStatus.ACTIVE,
  OfferStatus.SOLD_OUT,
  OfferStatus.EXPIRED,
]);

/**
 * The statuses that take an offer away from customers who already reserved
 * it: a cancelled offer is not collected, and a draft is hidden from them
 * (`GET /offers/:id` answers 404 to anyone outside the shop). SOLD_OUT only
 * stops new sales, so a merchant may set it with reservations open.
 */
const STATUSES_THAT_STRAND_RESERVATIONS: ReadonlySet<string> = new Set([
  OfferStatus.CANCELLED,
  OfferStatus.DRAFT,
]);

/**
 * The statuses of a published offer: on sale, sold out, paused by its shop or
 * suspended by moderation. An administrator's cancel of one, while its window
 * is open, stops the shop's publications for the day (`publishingStopOf`). A
 * draft was never published and an expired offer has ended, so cancelling
 * either takes nothing off sale (owner, 2026-12-02).
 */
const PUBLISHED_STATUSES: ReadonlySet<unknown> = new Set([
  OfferStatus.ACTIVE,
  OfferStatus.SOLD_OUT,
  OfferStatus.PAUSED,
  OfferStatus.SUSPENDED,
]);

/**
 * The statuses in which a listing's day takes its bag's new photo at once
 * (`showListingPhoto`, owner 2026-12-06): on sale, sold out, or paused (by
 * the shop, its owner hold or a stop), so it shows the moment it sells again.
 * Not a cancelled, draft or expired offer, nor one under moderation.
 */
const PHOTO_FOLLOWS_LISTING: readonly OfferStatus[] = [
  OfferStatus.ACTIVE,
  OfferStatus.SOLD_OUT,
  OfferStatus.PAUSED,
];

/** The fields of an offer that decide who works on it. */
interface OfferRefs {
  status?: unknown;
  merchantId?: unknown;
  establishmentId?: unknown;
}

/** The fields of an offer a record of its listing's day names (`listingEventOf`). */
interface ListingOfferRefs {
  _id?: unknown;
  listingId?: unknown;
  availabilityDate?: unknown;
  establishmentId?: unknown;
  availableUntil?: unknown;
}

/**
 * The fields of an offer that decide which status it may move to: who works
 * on it, what `isOrderableNow` reads, and the listing's day it was made for.
 */
interface OfferStatusRefs extends OfferRefs, OrderableOffer, ListingOfferRefs {}

/**
 * The fields the checks before a write read (`assertCanUpdateOffer`, and a
 * lost race judged again in `changedOfferError`): who works on the offer,
 * what `isOrderableNow` reads, so `updateStatus` can judge a comeback on it,
 * and its listing's day, so a status change of a listing's offer is recorded
 * (`listingEventOf`) and today's bag is not deleted (`assertMayDelete`).
 */
const STATUS_REF_FIELDS = `merchantId establishmentId listingId availabilityDate ${ORDERABLE_FIELDS}`;

/**
 * The admin actions on one offer. Each is the rule of its single route
 * (`PATCH /offers/:id/enable`, `/disable`, `/feature`, `/unfeature`,
 * `DELETE /offers/:id`), and the admin bulk action runs that same rule once
 * per offer (`applyAdminOfferAction`), so the two cannot drift apart.
 */
export type AdminOfferAction = 'enable' | 'disable' | 'feature' | 'unfeature' | 'delete';

/**
 * The cache namespace of each discovery list. Its pages are cached with
 * `CacheService.getOrSetInNamespace` and `invalidateDiscoveryCaches`
 * invalidates the namespace as a whole (`invalidateNamespace`).
 */
const FEATURED_LIST = 'offers:featured:';
const URGENT_LIST = 'offers:urgent:';
/** Both lists hold only visible offers, and their cards copy the offer's own fields. */
const EVERY_DISCOVERY_LIST = [FEATURED_LIST, URGENT_LIST] as const;

/**
 * The cached discovery lists each admin action changes, purged once the
 * write is done: by a single route after its offer, by the bulk action once
 * per call (`purgeDiscoveryListsAfter`). Both lists hold only visible offers
 * (`isActive: true`), so showing or hiding one changes both.
 */
const DISCOVERY_LISTS_CHANGED_BY: Readonly<Record<AdminOfferAction, readonly string[]>> = {
  enable: EVERY_DISCOVERY_LIST,
  disable: EVERY_DISCOVERY_LIST,
  feature: [FEATURED_LIST],
  unfeature: [FEATURED_LIST],
  delete: EVERY_DISCOVERY_LIST,
};

/**
 * The bags an offer has committed: reserved by customers or sold. A count
 * missing from a document is 0 (the schema default).
 */
const COMMITTED_BAGS = {
  $add: [{ $ifNull: ['$reservedQuantity', 0] }, { $ifNull: ['$soldQuantity', 0] }],
} as const;

/** The committed bags of a read offer, as `COMMITTED_BAGS` counts them in a filter. */
function committedBags(offer: OfferStatusRefs): number {
  return Number(offer.reservedQuantity ?? 0) + Number(offer.soldQuantity ?? 0);
}

/**
 * Fewer bags than customers already reserved or bought would leave the
 * offer owing bags it does not have. No one, an administrator included.
 *
 * @throws BadRequestException OFFER_QUANTITY_BELOW_COMMITTED
 */
function assertCoversCommitted(offer: OfferStatusRefs, total: number): void {
  if (total < committedBags(offer)) {
    throw new BadRequestException(
      appError('OFFER_QUANTITY_BELOW_COMMITTED', { committed: committedBags(offer) }),
    );
  }
}

/**
 * The filter a write carries for the bags it was judged on, so a reservation
 * or another change landing after the check is judged again rather than
 * written over: putting the offer on sale needs a bag left over the
 * committed ones (with the new total when the write sets one), and a new
 * total may not go below them. `total` is the total the write sets, if any.
 */
function bagsGuard(target: unknown, total: number | undefined): FilterQuery<OfferDocument> {
  if (target === OfferStatus.ACTIVE) {
    return { $expr: { $gt: [total ?? { $ifNull: ['$totalQuantity', 0] }, COMMITTED_BAGS] } };
  }
  return total === undefined ? {} : { $expr: { $gte: [total, COMMITTED_BAGS] } };
}

/**
 * Whether a status change publishes the offer: it goes on sale from a status
 * that was not on sale. ACTIVE sent to an offer already ACTIVE (a form sent
 * back whole) is not a new publication, so its date and the streak stay.
 */
function publishes(from: unknown, to: unknown): boolean {
  return to === OfferStatus.ACTIVE && from !== OfferStatus.ACTIVE;
}

/** A record of a listing's offer as it is written (`ListingOfferEvent`). */
interface NewListingOfferEvent {
  offerId: Types.ObjectId;
  listingId: Types.ObjectId;
  establishmentId: Types.ObjectId;
  date: string;
  type: ListingOfferEventType;
  from?: string;
  by: Types.ObjectId;
  role: string;
  at: Date;
}

/** The listing's day an offer was made for, as its record and its day name it. */
type ListingDay = Pick<NewListingOfferEvent, 'offerId' | 'listingId' | 'establishmentId' | 'date'>;

/**
 * The writes that go with a status write, in its transaction
 * (`writeWithEffects`); each absent or null when it does not apply.
 */
interface WriteEffects {
  /** The write puts an offer of this shop on sale (`claimShopForSale`). */
  claim?: SaleClaim | null;
  /** The record of a listing's offer (`listingEventOf`). */
  event?: NewListingOfferEvent | null;
  /** An administrator's cancel stops the shop's publications for its day. */
  stop?: ShopPublishingStop | null;
  /** A listing's offer deleted: its day lets go of it, for a new publication. */
  release?: ListingDay | null;
}

/** The shop fields an owner-hold sync reads: its owner, the hold, and what a release judges. */
const OWNER_HOLD_SHOP_FIELDS =
  'ownerId ownerHold ordersPause status subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop';

/** A shop as an owner-hold sync reads it (`OffersService.syncOwnerHold`). */
interface OwnerHoldShop extends PublishGateInput {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  ownerHold?: OwnerHold | null;
  ordersPause?: OrdersPause | null;
}

/** A claim on the shop by a write that puts one of its offers on sale. */
interface SaleClaim {
  establishmentId: Types.ObjectId;
  /** A publication (a stop refuses it); a resumed pause is not one. */
  publication: boolean;
  at: Date;
}

/** An administrator's stop of a shop's publications, as written. */
interface ShopPublishingStop {
  establishmentId: Types.ObjectId;
  stop: PublishingStop;
}

/** Who a record names: the person who acted, in the role they acted in. */
function madeBy(actor: OfferViewer): Pick<NewListingOfferEvent, 'by' | 'role'> {
  return { by: new Types.ObjectId(actor.userId), role: actor.role };
}

/** The listing's day an offer was made for; null for an offer no listing made (no listing, or no day). */
function listingDayOf(offer: ListingOfferRefs): ListingDay | null {
  const offerId = refIdOf(offer._id);
  const listingId = refIdOf(offer.listingId);
  const establishmentId = refIdOf(offer.establishmentId);
  if (
    offerId === undefined ||
    listingId === undefined ||
    establishmentId === undefined ||
    typeof offer.availabilityDate !== 'string'
  ) {
    return null;
  }
  return {
    offerId: new Types.ObjectId(offerId),
    listingId: new Types.ObjectId(listingId),
    establishmentId: new Types.ObjectId(establishmentId),
    date: offer.availabilityDate,
  };
}

/**
 * The record a status change of a listing's offer makes: `reopened` from
 * CANCELLED back on sale; `cancelled` into CANCELLED from any other status
 * while its window is open (a cancel after it ends takes nothing off sale).
 * Null for any other change, and for an offer no listing made.
 */
function listingEventOf(
  offer: ListingOfferRefs,
  from: unknown,
  to: unknown,
  actor: OfferViewer,
  at: Date,
): NewListingOfferEvent | null {
  const day = listingDayOf(offer);
  if (day === null) {
    return null;
  }
  const type = listingEventTypeOf(from, to, windowOpenAt(offer.availableUntil, at));
  if (type === null) {
    return null;
  }
  return { ...day, type, from: String(from), ...madeBy(actor), at };
}

function listingEventTypeOf(
  from: unknown,
  to: unknown,
  windowOpen: boolean,
): ListingOfferEventType | null {
  if (from === OfferStatus.CANCELLED && to === OfferStatus.ACTIVE) {
    return 'reopened';
  }
  if (to === OfferStatus.CANCELLED && from !== OfferStatus.CANCELLED && windowOpen) {
    return 'cancelled';
  }
  return null;
}

/** The availability window an update leaves, and whether it differs from the stored one. */
interface WindowAfterUpdate {
  from: Date;
  until: Date;
  moved: boolean;
}

/** A stored date (a Date, or a string from a lean read); anything else is an invalid date. */
function storedDate(value: unknown): Date {
  return value instanceof Date || typeof value === 'string' ? new Date(value) : new Date(NaN);
}

/** Whether an update's prices differ from the offer's, in whole millimes; none sent: no. */
function changesOfferPrice(
  current: { originalPrice: number; discountedPrice: number },
  next: { originalPrice?: number; discountedPrice?: number } | undefined,
): boolean {
  const differs = (value: number | undefined, stored: number): boolean =>
    value !== undefined && millimesOf(value) !== millimesOf(stored);
  return (
    next !== undefined &&
    (differs(next.originalPrice, current.originalPrice) ||
      differs(next.discountedPrice, current.discountedPrice))
  );
}

/** The stock a dynamic pricing step was judged on (`writeDynamicPricingStep`); absent counts stay absent. */
export interface DynamicPricingStock {
  totalQuantity: number;
  reservedQuantity?: number | undefined;
  soldQuantity?: number | undefined;
}

/** Whether an update moves the offer's pickup window; a bound sent unchanged does not. */
function movesOfferWindow(
  offer: { availableFrom: unknown; availableUntil: unknown },
  update: { availableFrom?: string | Date; availableUntil?: string | Date },
): boolean {
  const moves = (value: string | Date | undefined, stored: unknown): boolean =>
    value !== undefined && new Date(value).getTime() !== storedDate(stored).getTime();
  return (
    moves(update.availableFrom, offer.availableFrom) ||
    moves(update.availableUntil, offer.availableUntil)
  );
}

@Injectable()
export class OffersService {
  // Cache TTL constants (seconds)
  private static readonly TTL_FEATURED = 120; // 2 min — offers change infrequently
  private static readonly TTL_URGENT = 60; // 1 min — expiry-based, time-sensitive

  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    @InjectModel(ListingOfferEvent.name)
    private readonly listingEventModel: Model<ListingOfferEventDocument>,
    @InjectModel(DailyAvailability.name)
    private readonly dayModel: Model<DailyAvailabilityDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly logger: AppLoggerService,
    private readonly establishmentsService: EstablishmentsService,
    private readonly cacheService: CacheService,
    private readonly streakService: StreakService,
    private readonly cronLock: CronLockService,
  ) {}

  /**
   * Invalidates cached discovery lists after an offer mutation.
   *
   * Each list's namespace moves to a new generation
   * (`CacheService.invalidateNamespace`), so a page a read built from the
   * database before this write is never served after it, even when that read
   * stores its page after this ran: it lands under the old generation, which
   * no read uses any more. A prefix purge alone could not do that; it ran
   * before the slow read stored anything.
   *
   * Awaited by every write that calls it, so the write answers only once the
   * lists are on their new generation: a read sent after that answer is
   * never served the page from before it. A Redis failure does not fail the
   * write: `invalidateNamespace` never rejects for one (it logs it, and the
   * old pages then live until their TTL). The lists are invalidated together.
   *
   * The writes that call it: `update` (any field, and the status it sets),
   * `updateStatus`, `reactivateOffer`, `reserveQuantity` / `cancelReservation`
   * when the stock sync moves the status, `remove`, `toggleOfferActive`,
   * `setManualFeatured` and the admin bulk action (`purgeDiscoveryListsAfter`).
   * Not every offer write: the expiry cron (`updateExpiredOffers`), a
   * suspension (`deactivateEstablishmentOffers`) and the order stock writes
   * that reserve or release bags (the reservation in `OrderService.create`,
   * `releaseReservation` in `orders/utils/offer-inventory.util.ts`) leave a
   * cached page as it is until its TTL (open question in
   * `.claude/work/open-work-2026-11-12.md`). Moving reserved bags to sold
   * changes neither the status nor the bags left, so no card.
   */
  private async invalidateDiscoveryCaches(...lists: string[]): Promise<void> {
    await Promise.all(
      lists.map(async list => {
        await this.cacheService.invalidateNamespace(list);
      }),
    );
  }

  // ============================================================================
  // PRODUCTION-GRADE: Helper for mapping offers with isFavorite field
  // ============================================================================

  /**
   * Map offers to DTOs with isFavorite field (production-grade implementation)
   * Efficiently checks favorite status using Set lookup (O(1) per offer)
   *
   * Performance:
   * - Single favorites query (O(n) where n = user's favorites count)
   * - Set lookup per offer (O(1))
   * - Total: O(n + m) where m = offers count
   *
   * @param offers - Array of offer entities (supports documents, lean results, and aggregations)
   * @param userId - Current user ID (optional, for authenticated requests)
   * @returns Array of OfferCardDto with isFavorite field
   */
  /**
   * Haversine distance in meters between two lat/lng points.
   * O(1) — pure math, no DB calls.
   */
  private calculateDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
    return haversineMeters({ lat: lat1, lng: lng1 }, { lat: lat2, lng: lng2 });
  }

  private async getUserFavoriteOfferIds(userId: string): Promise<string[]> {
    const favorites = (await this.connection
      .collection('favorites')
      .find({
        userId: new Types.ObjectId(userId),
        type: 'offer',
        isActive: true,
      })
      .project({ itemId: 1 })
      .toArray()) as Array<{ itemId?: Types.ObjectId | string }>;

    return favorites.flatMap(favorite =>
      favorite.itemId !== undefined ? [favorite.itemId.toString()] : [],
    );
  }

  private async getUserFavoriteSignals(userId: string): Promise<{
    establishmentIds: string[];
    categories: string[];
  }> {
    const favorites = (await this.connection
      .collection('favorites')
      .find({
        userId: new Types.ObjectId(userId),
        isActive: true,
        type: { $in: ['establishment', 'category'] },
      })
      .project({ type: 1, itemId: 1, itemName: 1 })
      .toArray()) as FavoriteSignalRecord[];

    const establishmentIds = favorites
      .filter(favorite => favorite.type === 'establishment' && favorite.itemId !== undefined)
      .map(favorite => favorite.itemId?.toString() ?? '')
      .filter((itemId): itemId is string => itemId.length > 0);

    const categories = favorites
      .filter(favorite => favorite.type === 'category')
      .map(favorite => favorite.itemName ?? '')
      .filter((category): category is string => category.length > 0);

    return { establishmentIds, categories };
  }

  /**
   * The viewer's favourited offer ids, or an empty set.
   *
   * Never throws: a favourites outage must degrade to "no hearts filled in",
   * not to a failed home screen. Mirrors the graceful degradation already in
   * `mapOffersToDto`.
   *
   * Deliberately **not** cached in Redis. The query is served by the
   * `user_favorites_lookup` index on `{ userId, type, isActive }` and returns a
   * handful of ids, so the win would be small — while a stale entry means a
   * user taps the heart and watches it revert, which is exactly the kind of
   * "the app is broken" moment worth one indexed read per request to avoid.
   */
  private async getFavoriteOfferIdSet(userId: string): Promise<Set<string>> {
    try {
      return new Set(await this.getUserFavoriteOfferIds(userId));
    } catch (error) {
      this.logger.warn(
        'Failed to fetch user favorites, serving discovery list without isFavorite',
        'OffersService',
        { userId, error },
      );
      return new Set();
    }
  }

  /**
   * Applies the two per-viewer fields to a shared cached page.
   *
   * Returns new card objects rather than mutating the ones it was given.
   *
   * With today's `CacheService` that is defensive, not load-bearing: a hit
   * arrives as a fresh `JSON.parse`, a miss produces a fresh aggregation
   * result, and `set()` snapshots the value before this method ever sees it —
   * so nothing is shared to corrupt.
   *
   * It stops being merely defensive the moment anything holds a page in
   * process — an LRU in front of Redis, or single-flight coalescing so
   * concurrent misses share one factory call. Both are natural next steps for
   * this exact path, and under either one, personalising in place would write
   * the first user's `isFavorite` into the object handed to everyone else.
   * Copying costs one shallow spread per card and removes the trap in advance.
   * `personalizeOfferPage` leaves its input untouched — asserted directly, since
   * no cache shape available here can demonstrate the consequence.
   */
  private async personalizeOfferPage(
    page: CachedOfferPage,
    userId?: string,
    userLocation?: { latitude: number; longitude: number },
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const favoriteSet = userId ? await this.getFavoriteOfferIdSet(userId) : undefined;

    // Nothing to personalise — hand back the cards unchanged rather than
    // allocating a parallel array on every anonymous request.
    if (!favoriteSet && !userLocation) {
      return { data: page.data, total: page.total };
    }

    const data = page.data.map(card => {
      const personalized: OfferCardDto = { ...card };

      if (favoriteSet) {
        personalized.isFavorite = favoriteSet.has(card.id);
      }

      if (userLocation) {
        const coordinates = page.coordinates[card.id];
        // Absent for an establishment with no geocoded address. Leaving
        // `distance` unset is correct: the card renders without it, whereas a
        // fabricated 0 would sort that offer to the top as "nearest".
        if (coordinates) {
          const [longitude, latitude] = coordinates;
          personalized.distance = Math.round(
            this.calculateDistance(
              userLocation.latitude,
              userLocation.longitude,
              latitude,
              longitude,
            ),
          );
        }
      }

      return personalized;
    });

    return { data, total: page.total };
  }

  /**
   * Extracts `offerId -> [lng, lat]` from populated aggregation results.
   *
   * Only entries with a well-formed coordinate pair are included, so a missing
   * or malformed address simply yields no distance rather than `NaN` — which
   * would serialise as `null` and read to the client as "distance unknown"
   * only by accident.
   */
  private extractOfferCoordinates(
    offers: (OfferDocument | OfferLean)[],
  ): Record<string, [number, number]> {
    const coordinates: Record<string, [number, number]> = {};

    for (const offer of offers) {
      const establishment = (offer as OfferLean).establishmentId as PopulatedEstRef | undefined;
      const pair = establishment?.address?.coordinates?.coordinates;

      if (!Array.isArray(pair) || pair.length !== 2) {
        continue;
      }

      const [longitude, latitude] = pair;
      if (typeof longitude !== 'number' || typeof latitude !== 'number') {
        continue;
      }

      const offerId = typeof offer._id === 'string' ? offer._id : (offer._id?.toString() ?? '');
      if (offerId.length > 0) {
        coordinates[offerId] = [longitude, latitude];
      }
    }

    return coordinates;
  }

  private async mapOffersToDto(
    offers: (OfferDocument | OfferLean)[],
    userId?: string,
    prefetchedFavoriteSet?: Set<string>, // avoids a second DB hit when caller already fetched IDs
  ): Promise<OfferCardDto[]> {
    let favoriteSet: Set<string> = prefetchedFavoriteSet ?? new Set();

    // Only fetch from DB when not pre-supplied by the caller
    if (userId && !prefetchedFavoriteSet) {
      try {
        const favoriteIds = await this.getUserFavoriteOfferIds(userId);
        favoriteSet = new Set(favoriteIds); // O(1) lookup per offer

        this.logger.debug(`Fetched ${favoriteIds.length} favorite IDs for user`, 'OffersService', {
          userId,
          count: favoriteIds.length,
        });
      } catch (error) {
        // Graceful degradation: log warning but continue without isFavorite
        this.logger.warn(
          `Failed to fetch user favorites, continuing without isFavorite field`,
          'OffersService',
          { userId, error },
        );
      }
    }

    // Map offers to DTOs with isFavorite
    return offers.map(offer => {
      // ✅ TYPE SAFETY: Extract distance from lean objects (aggregations)
      const distance = (offer as OfferLean).distance;

      // ✅ TYPE SAFETY: Handle both ObjectId and string _id
      const offerId = typeof offer._id === 'string' ? offer._id : (offer._id?.toString() ?? '');

      return OfferPresenter.toCardDto(
        offer,
        distance,
        userId ? favoriteSet.has(offerId) : undefined,
      );
    });
  }

  /**
   * A new offer of the caller's shop, from the merchant's create form
   * (`POST /offers`): a draft, or on sale at once with `publish` ("Publish
   * now", owner 2026-12-02). Any shop that trades may prepare a draft, one
   * awaiting approval or paused included (`validateEstablishmentOwnerOnly`).
   *
   * A publication is a Publish Now of the new draft in the same request
   * (`moveStatus`, which `updateStatus` runs too): its checks before
   * anything is written, so a refusal saves nothing, not even a draft; the
   * offer saved ACTIVE with the sale claim in one transaction; then the
   * discovery lists and the owner's listing streak. Never stored as a draft
   * first.
   *
   * @throws ForbiddenException OFFER_NOT_YOURS, a stopped store's codes; for
   *         a publication also the publish gate's (approval, SHOP_PAUSED,
   *         SHOP_PUBLISHING_STOPPED)
   * @throws BadRequestException OFFER_START_IN_PAST, the checks of every new
   *         offer (`newOffer`); for a publication also OFFER_WINDOW_PASSED
   */
  async create(createOfferDto: CreateOfferDto, actor: OfferViewer): Promise<OfferDocument> {
    const { publish, ...fields } = createOfferDto;
    // What the offer holds decides where customers find it: its items set
    // its categories (`OFFER_ITEM_IDS` are the canonical ones and `other`);
    // items that are all `other` keep the categories sent.
    if (fields.items) {
      const categories = offerCategoriesOf(fields.items, fields.categories);
      if (categories) {
        fields.categories = categories;
      }
    }
    const establishment = await this.validateEstablishmentOwnerOnly(
      fields.establishmentId,
      actor.userId,
      actor.role,
      actor.assignedEstablishmentId,
    );
    // ✅ TIMEZONE: Convert local time (Tunisia) to UTC using proper timezone library
    // User inputs local time (e.g., 23:20 Tunisia) → Backend stores UTC (22:20)
    const timezone = fields.timezone ?? 'Africa/Tunis';

    const availableFrom = TimezoneUtil.toUTC(fields.availableFrom, timezone);
    const availableUntil = TimezoneUtil.toUTC(fields.availableUntil, timezone);
    const now = new Date();

    // 2-minute grace period covers network latency and the "Right Now" use case
    // where the frontend captures the timestamp at submit time (seconds included).
    if (availableFrom < new Date(now.getTime() - 2 * 60 * 1000)) {
      throw new BadRequestException(appError('OFFER_START_IN_PAST'));
    }

    const offer = this.newOffer(
      {
        ...fields,
        availableFrom,
        availableUntil,
        // Explicit override — must come AFTER the spread so the merchant's
        // choice is never overwritten by the DTO's class-field default (false).
        isPickupToday: fields.isPickupToday === true,
        isPickupTomorrow: fields.isPickupTomorrow === true,
        cancellationDeadline: fields.cancellationDeadline
          ? TimezoneUtil.toUTC(fields.cancellationDeadline, timezone)
          : new Date(availableFrom.getTime() - 2 * 60 * 60 * 1000), // 2 hours before
      },
      establishment,
    );

    if (publish !== true) {
      const savedOffer = await offer.save();
      return savedOffer;
    }
    const published = await this.moveStatus(
      offer,
      OfferStatus.ACTIVE,
      actor,
      async (change, _at, session) => {
        // A new document on every attempt: the transaction runs this again
        // after a write conflict (another sale claim on the shop), and the
        // attempt before was rolled back with the offer it inserted. A
        // document already saved once would not be inserted again.
        const written = await new this.offerModel({ ...offer.toObject(), ...change }).save({
          session,
        });
        return written;
      },
    );
    if (published === null) {
      // Unreachable: `save` resolves with the document it inserted, never
      // null; `moveStatus` allows null for a guarded update that matched nothing.
      throw new ConflictException(appError('OFFER_CHANGED'));
    }
    return published;
  }

  /**
   * Puts one day of a Surprise Bag listing on sale
   * (`.claude/work/merchant-daily-availability.md`, Publication): a new
   * offer built and checked as `create` builds one (`newOffer`), allowed by
   * the same gate as any publication (`publishGate`: the shop's staff, an
   * approved shop that trades and is not paused), saved ACTIVE with its
   * listing and day. On sale at once and until the pickup ends: the bags are
   * packed when the shop says yes.
   *
   * Written in the caller's transaction, which marks the day published in
   * the same commit; the caller runs `afterListingPublished` once it commits.
   * A second offer for the same listing and day is refused by
   * `offers_listing_day`. The same transaction claims the shop
   * (`EstablishmentsService.claimForSale`), so a shop pause at the same
   * moment conflicts with it and one of the two retries, and records the
   * publication (`ListingOfferEvent`).
   *
   * @throws ForbiddenException the publish gate's codes, SHOP_PAUSED or
   *         SHOP_PUBLISHING_STOPPED (since the gate read the shop); FORBIDDEN
   *         for an administrator, as a listing's day is the shop's own sale
   * @throws BadRequestException OFFER_END_BEFORE_START, the pricing and slot codes
   */
  async publishFromListing(
    day: ListingDayOffer,
    actor: OfferViewer,
    session: ClientSession,
  ): Promise<ListingPublication> {
    const shop = await this.publishGate({ establishmentId: day.establishmentId }, actor);
    if (shop === null) {
      throw new ForbiddenException(appError('FORBIDDEN'));
    }
    const offer = this.newOffer(
      {
        ...day,
        type: OfferType.SURPRISE_BAG,
        status: OfferStatus.ACTIVE,
        ...this.statusWriteFields(OfferStatus.DRAFT, OfferStatus.ACTIVE),
        availableFrom: new Date(),
        isPickupToday: true,
      },
      shop,
    );
    const at = new Date();
    await this.claimShopForSale(
      { establishmentId: day.establishmentId, publication: true, at },
      session,
    );
    await offer.save({ session });
    const offerId = offer._id as Types.ObjectId;
    const published: NewListingOfferEvent = {
      offerId,
      listingId: day.listingId,
      establishmentId: day.establishmentId,
      date: day.availabilityDate,
      type: 'published',
      ...madeBy(actor),
      at,
    };
    await this.listingEventModel.create([published], { session });
    return { offerId, listingOwnerId: this.listingOwnerOf(shop) };
  }

  /**
   * Today's number of bags of an offer a listing put on sale
   * (`.claude/work/merchant-daily-availability.md`, One bag, one day): the
   * total changes and the status follows it as `update` makes it follow a
   * new total (`statusMovedByTotal`, then `syncSoldOutStatus` in the write's
   * transaction), never below the bags reserved or sold. Unlike `update`,
   * bags customers booked do not block it: their orders hold their own
   * bags, and only the number left for others moves. Only an offer a listing
   * made (`listingId`); any other reads as not found.
   *
   * The write holds the counts it was judged on (`bagsGuard`) and, when the
   * status follows, the status; a booking landing meanwhile makes it judged
   * again on the offer as it is (`changedOfferError`).
   *
   * @throws NotFoundException OFFER_NOT_FOUND
   * @throws ForbiddenException OFFER_NOT_YOURS, OFFER_SUSPENDED (under moderation: `retotalRefusal`)
   * @throws BadRequestException OFFER_WINDOW_PASSED (over), OFFER_QUANTITY_BELOW_COMMITTED,
   *         the status machine's refusals
   * @throws ConflictException OFFER_CHANGED
   */
  async setListingOfferTotal(id: string, total: number, actor: OfferViewer): Promise<void> {
    const _id = new Types.ObjectId(id);
    const offer = await this.offerModel
      .findOne({ _id, listingId: { $type: 'objectId' } })
      .select(`${STATUS_REF_FIELDS} pickupTimeSlots`)
      .lean<OfferStatusRefs & { pickupTimeSlots?: OfferPickupTimeSlot[] }>()
      .exec();
    if (!offer) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    await this.assertMayManage(offer, actor);
    const change: UpdateOfferDto = { totalQuantity: total };
    this.assertMayRetotal(offer, change, actor);
    this.validatePickupSlotsAgainstQuantity(offer.pickupTimeSlots ?? [], total);

    const statusFollowsQuantity = this.statusFollowsTotal(offer, change);
    const transitions = await this.writeOfferUpdate(
      {
        _id,
        ...(statusFollowsQuantity ? { status: offer.status } : {}),
        ...bagsGuard(undefined, total),
      },
      { totalQuantity: total, lastModifiedBy: new Types.ObjectId(actor.userId) },
      statusFollowsQuantity,
    );
    if (transitions === null) {
      throw await this.changedOfferError(id, current => {
        this.assertMayRetotal(current, change, actor);
      });
    }
    if (transitions.length === 0) {
      // The cards copy the bags left; without this they kept the old number until the TTL.
      await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    }
    await this.afterStockSync(id, transitions, 'a quantity change');
  }

  /**
   * What a new total alone may not do: change an offer under moderation or
   * over (`retotalRefusal`), move the status where the status machine
   * refuses (`statusMovedByTotal`), or go below the bags reserved or sold
   * (`assertCoversCommitted`).
   *
   * @throws ForbiddenException OFFER_SUSPENDED
   * @throws BadRequestException OFFER_WINDOW_PASSED, the status machine's, OFFER_QUANTITY_BELOW_COMMITTED
   */
  private assertMayRetotal(
    offer: OfferStatusRefs,
    change: UpdateOfferDto,
    actor: OfferViewer,
  ): void {
    const refusal = retotalRefusal(offer, actor.role === UserRole.ADMIN);
    if (refusal === 'OFFER_SUSPENDED') {
      throw new ForbiddenException(appError(refusal));
    }
    if (refusal !== null) {
      throw new BadRequestException(appError(refusal));
    }
    const movedByTotal = this.statusMovedByTotal(offer, change);
    if (movedByTotal !== null) {
      this.assertMayChangeStatus(
        offer,
        movedByTotal,
        actor,
        offer.availableUntil,
        change.totalQuantity,
      );
    }
    if (change.totalQuantity !== undefined) {
      assertCoversCommitted(offer, change.totalQuantity);
    }
  }

  /**
   * One judged fifth of a listing day offer's dynamic pricing
   * (`DynamicPricingService`): the fifth recorded and, when the level moves,
   * the price set to that level's (`dynamicPriceLevels`, judged again by the
   * pricing rule). Written only on the offer as it was judged: still ACTIVE,
   * not stopped by a price set by hand, at the level, fifth and price read.
   * The fifth alone orders the writes (it only goes up, and the level moves
   * only with it), so two sweeps judging the same fifth write once and a slow
   * one never moves it back. The level, price and stock read are in the
   * filter too, so a write judged on anything another writer changed since
   * (a booking, bags added, a price) fails closed and the next run judges
   * again. The discovery lists are purged only when the price moved (a level
   * held at the price before it moves the level alone), as `update` does for
   * a price. Orders keep the price they copied (`OrderService.create`).
   *
   * @returns whether this call wrote
   * @throws BadRequestException the pricing rule's codes, for a level it
   *         refuses (not expected: the levels were judged at publication)
   */
  async writeDynamicPricingStep(
    offerId: Types.ObjectId,
    from: { level: number; checkpoint: number; price: number; stock: DynamicPricingStock },
    to: { level: number; checkpoint: number; price: number; originalPrice: number },
  ): Promise<boolean> {
    const pricing =
      to.level !== from.level
        ? validatedOfferPricing({ originalPrice: to.originalPrice, discountedPrice: to.price })
        : null;
    const priceMoves =
      pricing !== null && millimesOf(pricing.discountedPrice) !== millimesOf(from.price);
    // A count never written is absent, not 0: matched as absent, so a first booking fails it.
    const sameCount = (count: number | undefined) => count ?? { $exists: false };
    const written = await this.offerModel
      .updateOne(
        {
          _id: offerId,
          status: OfferStatus.ACTIVE,
          'pricing.discountedPrice': from.price,
          'dynamicPricing.level': from.level,
          'dynamicPricing.checkpoint': from.checkpoint,
          'dynamicPricing.stoppedAt': { $exists: false },
          totalQuantity: from.stock.totalQuantity,
          reservedQuantity: sameCount(from.stock.reservedQuantity),
          soldQuantity: sameCount(from.stock.soldQuantity),
        },
        {
          $set: {
            'dynamicPricing.checkpoint': to.checkpoint,
            ...(pricing && {
              'dynamicPricing.level': to.level,
              'pricing.discountedPrice': pricing.discountedPrice,
              'pricing.discountPercentage': pricing.discountPercentage,
            }),
          },
        },
      )
      .exec();
    if (written.modifiedCount !== 1) {
      return false;
    }
    if (priceMoves) {
      // The cards copy the price; without this they kept the old one until the TTL.
      await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    }
    return true;
  }

  /** What follows a listing's day going on sale, once its transaction committed (`afterStatusChange`). */
  async afterListingPublished(publication: ListingPublication): Promise<void> {
    await this.afterStatusChange(OfferStatus.DRAFT, OfferStatus.ACTIVE, publication.listingOwnerId);
  }

  /**
   * A Surprise Bag's new photo on that bag's offer of `date` (its shop's
   * today), as `image` alone, while customers can get it or will once it
   * resumes (`PHOTO_FOLLOWS_LISTING`) and its pickup has not ended. Every
   * other offer keeps its photo: another day's, a cancelled or ended one, a
   * deleted one. Orders keep their own copy (`OrderItem.offerImage`). The
   * discovery lists are purged once an offer changed, as `update` does for a
   * photo. `image` is the storage URL, never client input.
   */
  async showListingPhoto(
    listingId: Types.ObjectId,
    date: string,
    image: string,
    actor: Pick<OfferViewer, 'userId'>,
  ): Promise<void> {
    const written = await this.offerModel
      .updateOne(
        {
          listingId,
          availabilityDate: date,
          isDeleted: false,
          status: { $in: PHOTO_FOLLOWS_LISTING },
          availableUntil: { $gt: new Date() },
        },
        { $set: { images: [image], lastModifiedBy: new Types.ObjectId(actor.userId) } },
      )
      .exec();
    if (written.modifiedCount > 0) {
      await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    }
  }

  /**
   * A new offer of `establishment`, not saved, after the checks every new
   * offer passes whoever makes it (`create` by hand, `publishFromListing`
   * from a listing): a window that ends after it starts, the pricing rule,
   * pickup slots in order and within the quantity.
   *
   * @throws BadRequestException OFFER_END_BEFORE_START, the pricing and slot codes
   */
  private newOffer<T extends NewOfferFields>(
    fields: T,
    establishment: EstablishmentDocument,
  ): OfferDocument {
    if (fields.availableUntil <= fields.availableFrom) {
      throw new BadRequestException(appError('OFFER_END_BEFORE_START'));
    }
    // ✅ SECURITY: Calculate discount percentage and enforce TND currency
    const pricing = validatedOfferPricing(fields.pricing);
    this.validatePickupTimeSlots(fields.pickupTimeSlots);
    this.validatePickupSlotsAgainstQuantity(fields.pickupTimeSlots, fields.totalQuantity);

    return new this.offerModel({
      ...fields,
      pricing,
      establishmentId: establishment._id,
      // The establishment's owner, also when their location manager creates
      // it: the owner's pricing history and the offer page read `merchantId`.
      merchantId: establishment.ownerId,
    });
  }

  /**
   * One page of offer cards. A caller who works on the offers asked for (see
   * `listsAsInsider`) sees what they ask for. Anyone else sees visible
   * offers in a public status only: active ones when they name no status,
   * none when they name a status that is not public, and active ones only
   * inside their availability window.
   *
   * `workedOnEstablishments` is for `GET /offers/my-offers`: the
   * establishments the caller works on, resolved by `findMyOffers`. The list
   * is narrowed to them and the caller sees it as an insider.
   */
  async findAll(
    page: number,
    limit: number,
    filters: SearchOffersDto,
    viewer: OfferViewer,
    workedOnEstablishments?: readonly string[],
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const userId = viewer.userId; // for isFavorite
    // ✅ ENTERPRISE: DOS protection - limit max page size
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;
    const query: MongoQuery = { isDeleted: { $ne: true } };
    const sort: MongoSort = {};

    /*
     * Resolved HERE, not just before the default pipeline.
     *
     * The establishment-filter branch below builds its own aggregation and
     * emits `{ $sort: sort }`. While this ran later, that branch always saw
     * `{}` and MongoDB rejected the stage — "$sort stage must have at least
     * one sort key" — so every filtered `/offers` request WITHOUT lat/lng
     * returned HTTP 500. The geo branch was unaffected because `$geoNear`
     * supplies its own ordering.
     *
     * Resolving once also guarantees the two branches order results
     * identically, which is the behaviour callers actually depend on.
     */
    // ✅ SECURITY: Whitelist-based sorting to prevent prototype pollution
    if (filters.sortBy !== null && filters.sortBy !== undefined) {
      const allowedSortFields: Record<OfferSortField, string> = {
        [OfferSortField.CREATED_AT]: 'createdAt',
        [OfferSortField.PRICE]: 'pricing.discountedPrice',
        [OfferSortField.DISCOUNT]: 'pricing.discountPercentage',
        [OfferSortField.EXPIRY]: 'availableUntil',
      };

      const safeField = allowedSortFields[filters.sortBy];
      if (safeField) {
        const order = filters.sortOrder === 'asc' ? 1 : -1;
        sort[safeField] = order;
      }
    } else {
      sort['createdAt'] = -1;
    }
    // The merchant's own list pages through offers that can share a creation
    // time or a price, so `_id` breaks the tie and no offer shows on two pages
    // or on none. It costs a sort bounded by one merchant's offers (47 ms at
    // 5,000, `.claude/work/merchant-offer-shortcuts.md`); the public feed keeps
    // its index-ordered sort.
    if (workedOnEstablishments !== undefined) {
      sort['_id'] = Object.values(sort)[0] ?? -1;
    }

    // A query naming no merchant, shop, status or scope is the consumer feed:
    // live, visible offers in their window, for everyone, staff included.
    const consumerFeed =
      (filters.merchantId === null || filters.merchantId === undefined) &&
      (filters.establishmentId === null || filters.establishmentId === undefined) &&
      (filters.status === null || filters.status === undefined) &&
      workedOnEstablishments === undefined;
    if (consumerFeed) {
      query.status = OfferStatus.ACTIVE;
      query.isActive = true;
    }
    if (filters.search) {
      /*
       * A forgiving regex, not `$text` (2026-10-18). `$text` matched whole
       * words only ("msa" found nothing, "msaken" missed "M'saken"), and it
       * is only legal in a pipeline's first `$match`, so the location and
       * shop-type branches below, which run these filters inside `$lookup` or
       * after the soft-delete middleware's `$match`, failed with a 500.
       * For a consumer query the set is first narrowed to live offers in their
       * time window (and the location, when given), so the scan is over
       * today's offers. For an insider, or a status other than active, that
       * narrowing is skipped and the scan covers every offer in that status; it stops once
       * the page is full, but a rare word reads them all. Fine at today's
       * volume; an indexed search field is the step if that grows.
       *
       * Each word may be in the title or the description, in any order, and a
       * part of a word is enough. Unlike `$text`, which matched ANY word,
       * every word typed must appear, so adding a word narrows the results.
       */
      const words = searchRegex.buildWordsSearch(filters.search, ['title', 'description']);
      if (words.length > 0) {
        query.$and = words;
      }
    }
    if (filters.type !== null && filters.type !== undefined) {
      query.type = filters.type;
    }
    if (filters.status !== null && filters.status !== undefined) {
      query.status = filters.status;
    }
    // ✅ FIX: Query actual database fields, not virtual field
    // isFeatured is virtual (isFeaturedManual || isFeaturedAuto)
    if (filters.isFeatured !== undefined) {
      if (filters.isFeatured) {
        // When filtering for featured offers, use $or
        query.$or = [{ isFeaturedManual: true }, { isFeaturedAuto: true }];
      } else {
        // When filtering for NON-featured offers
        query.isFeaturedManual = false;
        query.isFeaturedAuto = false;
      }
    }
    if (filters.establishmentId) {
      if (!isValidObjectId(filters.establishmentId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      query.establishmentId = new Types.ObjectId(filters.establishmentId);
    }
    if (filters.merchantId) {
      if (!isValidObjectId(filters.merchantId)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }
      query.merchantId = new Types.ObjectId(filters.merchantId);
    }
    if (workedOnEstablishments !== undefined) {
      query.establishmentId = {
        $in: workedOnEstablishments.map(id => new Types.ObjectId(id)),
      };
    }
    const insider =
      workedOnEstablishments !== undefined || (await this.listsAsInsider(filters, viewer));
    if (!insider) {
      query.isActive = true;
      const requested = filters.status;
      if (requested === null || requested === undefined) {
        query.status = OfferStatus.ACTIVE;
      } else if (!PUBLIC_LIST_STATUSES.has(requested)) {
        query.status = { $in: [] };
      }
    }
    if (filters.categories && filters.categories.length > 0) {
      query.categories = { $in: filters.categories };
    }
    if (filters.tags && filters.tags.length > 0) {
      query.tags = { $in: filters.tags };
    }

    // ✅ NEW: Establishment filters (requires aggregation pipeline)
    const hasEstablishmentFilters =
      (filters.establishmentTypes?.length ?? 0) > 0 || (filters.cuisineTypes?.length ?? 0) > 0;

    if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
      query['pricing.discountedPrice'] = {};
      if (filters.minPrice !== undefined) {
        query['pricing.discountedPrice'].$gte = filters.minPrice;
      }
      if (filters.maxPrice !== undefined) {
        query['pricing.discountedPrice'].$lte = filters.maxPrice;
      }
    }
    if (filters.minDiscount) {
      query['pricing.discountPercentage'] = { $gte: filters.minDiscount };
    }

    // The availability window: always on the consumer feed, and on every list
    // of active offers for a caller who does not work on them, whatever the
    // query names. Only insiders see active offers outside it (scheduled ones,
    // and ones the expiry job has not reached yet), to manage them. Sold-out
    // and expired offers are past history, not on sale, so the window does
    // not apply to them: an expired offer is outside it by definition.
    if (consumerFeed || (!insider && query.status === OfferStatus.ACTIVE)) {
      const now = new Date();
      query.availableFrom = { $lte: now };
      query.availableUntil = { $gte: now };
    }

    // ✅ NEW: Handle establishment filters with aggregation pipeline
    if (
      hasEstablishmentFilters &&
      filters.longitude === undefined &&
      filters.latitude === undefined
    ) {
      // Use aggregation pipeline for establishment filtering
      const pipeline: PipelineStage[] = [
        // Match offers first
        { $match: query },
        // Lookup establishment details
        {
          $lookup: {
            from: 'establishments',
            localField: 'establishmentId',
            foreignField: '_id',
            as: 'establishment',
          },
        },
        { $unwind: '$establishment' },
        // Apply establishment filters
        {
          $match: {
            ...(filters.establishmentTypes &&
              filters.establishmentTypes.length > 0 && {
                'establishment.type': { $in: filters.establishmentTypes },
              }),
            ...(filters.cuisineTypes &&
              filters.cuisineTypes.length > 0 && {
                'establishment.cuisineTypes': { $in: filters.cuisineTypes },
              }),
          },
        },
        // Lookup merchant data (offer creator — may be location_manager)
        {
          $lookup: {
            from: 'users',
            localField: 'merchantId',
            foreignField: '_id',
            as: 'merchantData',
          },
        },
        { $unwind: { path: '$merchantData', preserveNullAndEmptyArrays: true } },
        // Lookup establishment owner (the actual merchant)
        {
          $lookup: {
            from: 'users',
            localField: 'establishment.ownerId',
            foreignField: '_id',
            pipeline: [{ $project: { profileImage: 1 } }],
            as: '_ownerData',
          },
        },
        // Project required fields
        {
          $project: {
            title: 1,
            description: 1,
            type: 1,
            images: 1,
            pricing: 1,
            ...PRICE_REDUCED_PROJECTION,
            totalQuantity: 1,
            soldQuantity: 1,
            reservedQuantity: 1,
            availableFrom: 1,
            availableUntil: 1,
            establishmentId: 1,
            merchantId: {
              _id: '$merchantData._id',
              firstName: '$merchantData.firstName',
              lastName: '$merchantData.lastName',
              profileImage: '$merchantData.profileImage',
            },
            _ownerProfileImage: { $arrayElemAt: ['$_ownerData.profileImage', 0] },
            pickupTimeSlots: 1,
            status: 1,
            createdAt: 1,
            establishment: {
              _id: '$establishment._id',
              name: '$establishment.name',
              address: '$establishment.address',
              type: '$establishment.type',
              averageRating: '$establishment.averageRating',
              image: firstShopPhoto('$establishment.images'),
            },
            isFeaturedManual: 1,
            isFeaturedAuto: 1,
            featuredAt: 1,
            isPickupToday: 1,
            isPickupTomorrow: 1,
            listingId: 1,
          },
        },
        // Apply sorting
        { $sort: sort },
        // Pagination
        { $skip: skip },
        { $limit: safeLimit },
      ];

      const countPipeline: PipelineStage[] = [
        { $match: query },
        {
          $lookup: {
            from: 'establishments',
            localField: 'establishmentId',
            foreignField: '_id',
            as: 'establishment',
          },
        },
        { $unwind: '$establishment' },
        {
          $match: {
            ...(filters.establishmentTypes &&
              filters.establishmentTypes.length > 0 && {
                'establishment.type': { $in: filters.establishmentTypes },
              }),
            ...(filters.cuisineTypes &&
              filters.cuisineTypes.length > 0 && {
                'establishment.cuisineTypes': { $in: filters.cuisineTypes },
              }),
          },
        },
        { $count: 'total' },
      ];

      const [offers, totalCount] = await Promise.all([
        this.offerModel.aggregate<OfferLean>(pipeline).exec(),
        this.offerModel.aggregate<AggregateCountResult>(countPipeline).exec(),
      ]);

      const total = totalCount[0]?.total ?? 0;

      // ✅ NEW: Map offers to DTOs with isFavorite
      const data = await this.mapOffersToDto(offers as OfferDocument[], userId);
      return { data, total };
    }

    // ✅ ENTERPRISE: Geolocation query with pagination
    // ⚠️ CRITICAL FIX: $geoNear MUST be the first stage in aggregation pipeline
    if (filters.longitude && filters.latitude) {
      const maxDistance = filters.maxDistance ?? 5000;

      // ✅ FIX: Use $geoNear as FIRST stage (MongoDB requirement)
      // Move all offer filters into the 'query' parameter of $geoNear
      const geoNearQuery: {
        isActive: boolean;
        isDeleted: { $ne: boolean };
        type?: { $in: string[] };
        cuisineTypes?: { $in: string[] };
      } = {
        // Establishment must be active (we're querying establishments collection virtually)
        isActive: true,
        isDeleted: { $ne: true },
      };

      // ✅ NEW: Apply establishment filters in geoNear query
      if (filters.establishmentTypes && filters.establishmentTypes.length > 0) {
        geoNearQuery.type = { $in: filters.establishmentTypes };
      }
      if (filters.cuisineTypes && filters.cuisineTypes.length > 0) {
        geoNearQuery.cuisineTypes = { $in: filters.cuisineTypes };
      }

      const pipeline: PipelineStage[] = [
        {
          $geoNear: {
            near: {
              type: 'Point',
              coordinates: [filters.longitude, filters.latitude],
            },
            distanceField: 'distance',
            maxDistance,
            spherical: true,
            key: 'address.coordinates', // Geospatial field on establishments
            query: geoNearQuery,
          },
        },
        // ✅ Now lookup offers for these nearby establishments
        {
          $lookup: {
            from: 'offers',
            let: { establishmentId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$establishmentId', '$$establishmentId'] },
                  ...query, // Apply offer filters (status, isActive, dates, etc.)
                },
              },
            ],
            as: 'offers',
          },
        },
        { $unwind: '$offers' },
        // ✅ Lookup merchant data (offer creator — may be location_manager)
        {
          $lookup: {
            from: 'users',
            localField: 'offers.merchantId',
            foreignField: '_id',
            as: 'merchantData',
          },
        },
        { $unwind: { path: '$merchantData', preserveNullAndEmptyArrays: true } },
        // ✅ Lookup establishment owner (the actual merchant)
        {
          $lookup: {
            from: 'users',
            localField: 'ownerId',
            foreignField: '_id',
            pipeline: [{ $project: { profileImage: 1 } }],
            as: '_ownerData',
          },
        },
        // ✅ Restructure to have offer as root document
        {
          $replaceRoot: {
            newRoot: {
              $mergeObjects: [
                '$offers',
                {
                  establishment: {
                    _id: '$_id',
                    name: '$name',
                    address: '$address',
                    type: '$type',
                    averageRating: '$averageRating',
                    image: firstShopPhoto('$images'),
                  },
                  merchantId: {
                    _id: '$merchantData._id',
                    firstName: '$merchantData.firstName',
                    lastName: '$merchantData.lastName',
                    profileImage: '$merchantData.profileImage',
                  },
                  distance: '$distance',
                  _ownerProfileImage: { $arrayElemAt: ['$_ownerData.profileImage', 0] },
                },
              ],
            },
          },
        },
        // ✅ ENTERPRISE: Project only required fields for performance
        {
          $project: {
            title: 1,
            type: 1,
            images: 1,
            pricing: 1,
            ...PRICE_REDUCED_PROJECTION,
            totalQuantity: 1,
            soldQuantity: 1,
            reservedQuantity: 1,
            availableFrom: 1,
            availableUntil: 1,
            establishmentId: 1,
            merchantId: 1,
            pickupTimeSlots: 1,
            status: 1,
            createdAt: 1,
            distance: 1,
            establishment: 1,
            _ownerProfileImage: 1,
            isFeaturedManual: 1,
            isFeaturedAuto: 1,
            featuredAt: 1,
            isPickupToday: 1,
            isPickupTomorrow: 1,
            listingId: 1,
          },
        },
        { $sort: { distance: 1 } }, // Sort by distance (nearest first)
        { $skip: skip },
        { $limit: safeLimit },
      ];

      const countPipeline: PipelineStage[] = [
        {
          $geoNear: {
            near: {
              type: 'Point',
              coordinates: [filters.longitude, filters.latitude],
            },
            distanceField: 'distance',
            maxDistance,
            spherical: true,
            key: 'address.coordinates',
            query: geoNearQuery,
          },
        },
        {
          $lookup: {
            from: 'offers',
            let: { establishmentId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$establishmentId', '$$establishmentId'] },
                  ...query,
                },
              },
            ],
            as: 'offers',
          },
        },
        { $unwind: '$offers' },
        { $count: 'total' },
      ];

      // ⚠️ CRITICAL: Query establishments collection (not offers) since $geoNear requires 2dsphere index
      const establishmentModel = this.offerModel.db.collection('establishments');

      const [offers, totalCount] = await Promise.all([
        establishmentModel.aggregate<OfferLean>(pipeline).toArray(),
        establishmentModel.aggregate<AggregateCountResult>(countPipeline).toArray(),
      ]);

      const total = totalCount[0]?.total ?? 0;

      // ✅ NEW: Map offers to DTOs with isFavorite
      const data = await this.mapOffersToDto(offers as OfferDocument[], userId);
      return { data, total };
    }

    // ✅ PERFORMANCE: Single aggregation pipeline replaces .find().populate().populate()
    // $sort/$skip/$limit BEFORE $lookup — lookups only run on the page slice,
    // not on every matching document (25x fewer lookups on large result sets).
    const pipeline: PipelineStage[] = [
      { $match: query },
      { $sort: sort },
      { $skip: skip },
      { $limit: safeLimit },
      ...this.buildEstablishmentLookup(),
      ...this.buildMerchantLookup(),
    ];

    const [offers, total] = await Promise.all([
      this.offerModel.aggregate(pipeline).exec(),
      this.offerModel.countDocuments(query),
    ]);

    // ✅ NEW: Map offers to DTOs with isFavorite
    const data = await this.mapOffersToDto(offers as OfferDocument[], userId);
    return { data, total };
  }

  /**
   * One offer with its establishment and creator, as `viewer` may see it
   * (`GET /offers/:id`); no `viewer` is a signed-out reader, who sees what
   * any outsider sees. Internal callers read the offer as stored
   * (`loadOffer`).
   *
   * - A store that is not trading (`storeStopCode`, read from the clock like
   *   order creation: its offers are withdrawn by the scan, which may not have
   *   run yet) shows its offers only to the people who work on them. Anyone
   *   else, a signed-out reader included, gets the 404 an unknown id gets.
   * - A DRAFT exists only for those who work on it: its creator, the owner of
   *   its establishment, the location manager assigned there, administrators
   *   and moderators. Anyone else gets the same 404, so the answer does not
   *   say whether the id exists, and is not counted as a view.
   * - Every other status of a trading store was public once and stays
   *   readable: the app opens sold-out, expired, cancelled and suspended
   *   offers from favourites, notifications and deep links.
   * - The creator's personal email and phone are shown only to the creator
   *   and to staff. The establishment's business contact stays.
   * - `priceReduced` says what the cards say (`isPriceReduced`), so the offer
   *   screen shows the same "Price reduced" label.
   */
  async findById(
    id: string,
    viewer?: OfferViewer,
  ): Promise<OfferDocument & { priceReduced: boolean }> {
    const { offer: stored, store } = await this.loadOfferWithStore(id);
    const offer = Object.assign(stored, { priceReduced: isPriceReduced(stored) });
    // Looked up once, and only when a rule below needs it.
    let worksOnIt: boolean | undefined;
    const works = async (): Promise<boolean> => {
      worksOnIt ??= viewer ? await this.worksOnOffer(offer, viewer) : false;
      return worksOnIt;
    };

    if (store !== undefined && storeStopCode(store) !== null && !(await works())) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    if (offer.status === OfferStatus.DRAFT && !(await works())) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }

    const creatorId = refIdOf(offer.merchantId);
    if (!viewer || (!isStaff(viewer) && creatorId !== viewer.userId)) {
      this.withoutCreatorContact(offer);
    }
    if (!viewer) {
      return offer;
    }

    // Unique-view increment: atomic single op.
    // Filter $ne ensures the update only matches when this user hasn't viewed before.
    // If they have, filter misses → zero writes → viewCount unchanged.
    await this.offerModel.findOneAndUpdate(
      { _id: id, viewedBy: { $ne: viewer.userId } },
      { $inc: { viewCount: 1 }, $addToSet: { viewedBy: viewer.userId } },
    );

    return offer;
  }

  /** The offer as stored, with its establishment and creator: internal callers (update, status, reactivate). */
  private async loadOffer(id: string): Promise<OfferDocument> {
    const { offer } = await this.loadOfferWithStore(id);
    return offer;
  }

  /** One round trip: the offer, and its store's trading fields (never part of the answer). */
  private async loadOfferWithStore(
    id: string,
  ): Promise<{ offer: OfferDocument; store: StoreTradingInput | undefined }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    // ✅ PERFORMANCE: Single aggregation replaces findById + 2 populates (3 → 1 round-trip)
    const pipeline: PipelineStage[] = [
      { $match: { _id: new Types.ObjectId(id) } },
      { $project: { viewedBy: 0 } }, // internal tracking field — never expose to API consumers
      // Compute availableQuantity so frontend doesn't need to calculate it
      {
        $addFields: {
          id: { $toString: '$_id' }, // ✅ BUGFIX: Transform _id to id for frontend compatibility
          availableQuantity: {
            $subtract: ['$totalQuantity', { $add: ['$soldQuantity', '$reservedQuantity'] }],
          },
        },
      },
      ...this.buildEstablishmentLookup(true),
      ...this.buildMerchantLookup(true),
      // The store's trading fields, read in the same round trip and removed
      // from the answer below (a trial end is not public).
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId._id',
          foreignField: '_id',
          pipeline: [
            {
              $project: {
                status: 1,
                subscriptionStatus: 1,
                trialEndsAt: 1,
                subscriptionExpiresAt: 1,
                'tradingStop.code': 1,
              },
            },
          ],
          as: '_store',
        },
      },
    ];

    const results = await this.offerModel.aggregate(pipeline).exec();
    const found = results[0] as (OfferDocument & { _store?: StoreTradingInput[] }) | undefined;

    if (!found) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    const { _store: store, ...rest } = found;
    return { offer: rest as OfferDocument, store: store?.[0] };
  }

  /**
   * Whether the viewer is one of the people an offer belongs to: staff, the
   * owner of its establishment, or the location manager assigned there. An
   * offer belongs to its establishment, so the merchant who created it is
   * not one of them once the shop is not theirs (`merchantId` records who
   * created it, nothing more), and an offer with no establishment belongs to
   * staff alone. `listsAsInsider` applies the same rule to lists. The owner
   * is looked up only when nothing cheaper decided it, so a consumer costs
   * one indexed read at most.
   */
  private async worksOnOffer(offer: OfferRefs, viewer: OfferViewer): Promise<boolean> {
    if (isStaff(viewer)) {
      return true;
    }
    const establishmentId = refIdOf(offer.establishmentId);
    if (establishmentId === undefined) {
      return false;
    }
    if (viewer.role === UserRole.LOCATION_MANAGER) {
      // By assignment only: a manager moved to another shop leaves its offers behind.
      return viewer.assignedEstablishmentId === establishmentId;
    }
    if (viewer.role !== UserRole.MERCHANT) {
      return false;
    }
    const owns = await this.ownsEstablishment(establishmentId, viewer.userId);
    return owns;
  }

  /** Whether `userId` owns the establishment. A missing establishment is owned by no one. */
  private async ownsEstablishment(establishmentId: string, userId: string): Promise<boolean> {
    try {
      const establishment = await this.establishmentsService.findById(establishmentId);
      return establishment.ownerId.toString() === userId;
    } catch (error) {
      if (error instanceof NotFoundException) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Refuses a caller who may not change this offer, before anything is
   * written. Administrators and everyone who works on the offer (see
   * `worksOnOffer`) may; moderators read every offer but change none.
   *
   * A caller who could not even see the offer (someone else's draft) gets
   * the 404 an unknown id gets, so the answer does not reveal the id exists.
   * A caller who can see it but not change it gets 403.
   */
  private async assertMayManage(offer: OfferRefs, actor: OfferViewer): Promise<void> {
    if (actor.role === UserRole.ADMIN) {
      return;
    }
    const works = await this.worksOnOffer(offer, actor);
    if (works && actor.role !== UserRole.MODERATOR) {
      return;
    }
    if (!works && offer.status === OfferStatus.DRAFT) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    throw new ForbiddenException(appError('OFFER_NOT_YOURS'));
  }

  /**
   * `assertMayManage` for a route that must check before doing anything
   * else, such as uploading the caller's files.
   */
  async assertCanManageOffer(id: string, actor: OfferViewer): Promise<void> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }
    const offer = await this.offerModel
      .findById(id)
      .select('status merchantId establishmentId')
      .lean<OfferRefs>()
      .exec();
    if (!offer) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    await this.assertMayManage(offer, actor);
  }

  /**
   * Whether `actor` may move this offer to `target`, judged on the status the
   * offer is in as well as the one asked for:
   *
   * - Only an administrator sets a status the platform sets
   *   (MERCHANT_SETTABLE_STATUSES) or lifts a moderation suspension.
   * - The status machine (`OFFER_STATUS_RULES`) allows the move. An offer
   *   that is over (expired, or active / sold out past its window) may only
   *   be cancelled; a cancelled one may only go back on sale in the window it
   *   has. Selling either again otherwise goes through `reactivateOffer`,
   *   which sets new dates and resets the counts.
   * - No one puts on sale an offer whose window has passed: the expiry job
   *   would take it off again. `availableUntil` is the window the change
   *   leaves (an update may move a draft's window and publish it at once).
   * - No one puts on sale an offer with no bag left to sell (every bag
   *   reserved or sold): it would be on sale with nothing a customer can
   *   reserve, and a publication would count for the listing streak. The
   *   stock sync (`syncSoldOutStatus`) only ever moves the other way for
   *   such an offer, so it is refused, not written and moved back.
   *   `totalQuantity` is the total the change leaves (an update may raise
   *   it and put the offer back on sale at once).
   * - A merchant or manager does not cancel or unpublish an offer customers
   *   reserved (STATUSES_THAT_STRAND_RESERVATIONS), the rule `update()` and
   *   `remove()` apply. An administrator may, as in `update()`.
   * - Nobody pauses through a status change, an administrator included: a
   *   pause is the shop's own decision and says why (`pauseOffer`). PAUSED
   *   sent back to a paused offer with an edit is no change, and is judged
   *   like any other unchanged status.
   */
  private assertMayChangeStatus(
    offer: OfferStatusRefs,
    target: unknown,
    actor: OfferViewer,
    availableUntil: unknown = offer.availableUntil,
    totalQuantity: unknown = offer.totalQuantity,
  ): void {
    const isAdmin = actor.role === UserRole.ADMIN;
    const keepsItsPause = target === OfferStatus.PAUSED && offer.status === OfferStatus.PAUSED;
    if (target === OfferStatus.PAUSED && !keepsItsPause) {
      throw new ForbiddenException(appError('OFFER_STATUS_NOT_ALLOWED'));
    }
    if (!isAdmin && !keepsItsPause && !MERCHANT_SETTABLE_STATUSES.has(String(target))) {
      throw new ForbiddenException(appError('OFFER_STATUS_NOT_ALLOWED'));
    }
    if (!isAdmin && offer.status === OfferStatus.SUSPENDED) {
      throw new ForbiddenException(appError('OFFER_SUSPENDED'));
    }
    const rule = ruleFor(judgedStatus(offer.status, windowStillOpen(offer.availableUntil)));
    if (!rule.next.has(String(target))) {
      throw this.statusMachineRefusal(rule.refusal);
    }
    const onSale =
      target === OfferStatus.ACTIVE ? onSaleRefusal(offer, availableUntil, totalQuantity) : null;
    if (onSale !== null) {
      throw new BadRequestException(appError(onSale));
    }
    if (
      !isAdmin &&
      STATUSES_THAT_STRAND_RESERVATIONS.has(String(target)) &&
      Number(offer.reservedQuantity ?? 0) > 0
    ) {
      throw new BadRequestException(appError('OFFER_HAS_RESERVATIONS'));
    }
  }

  /**
   * What a move the status machine refuses answers: the rule's own answer,
   * or OFFER_STATUS_NOT_ALLOWED for a stored status outside the enum, the
   * only rule that refuses without naming one.
   */
  private statusMachineRefusal(refusal: OfferStatusRule['refusal']): BadRequestException {
    return new BadRequestException(appError(refusal ?? 'OFFER_STATUS_NOT_ALLOWED'));
  }

  /**
   * The window an update leaves: the dates it sends (in its timezone),
   * otherwise the stored ones. Null when it sends neither date. `moved` is
   * false when the dates sent are the stored ones, so a client that sends
   * the whole form back is not judged as moving the window.
   */
  private windowAfterUpdate(offer: OfferStatusRefs, dto: UpdateOfferDto): WindowAfterUpdate | null {
    if (!dto.availableFrom && !dto.availableUntil) {
      return null;
    }
    const timezone = dto.timezone ?? 'Africa/Tunis';
    const storedFrom = storedDate(offer.availableFrom);
    const storedUntil = storedDate(offer.availableUntil);
    const from = dto.availableFrom ? TimezoneUtil.toUTC(dto.availableFrom, timezone) : storedFrom;
    const until = dto.availableUntil
      ? TimezoneUtil.toUTC(dto.availableUntil, timezone)
      : storedUntil;
    const moved =
      from.getTime() !== storedFrom.getTime() || until.getTime() !== storedUntil.getTime();
    return { from, until, moved };
  }

  /**
   * Whether an update may move the window to `window`. Not the window of an
   * offer that is over (see `assertMayChangeStatus`): new dates for it are a
   * reactivation. The end must be in the future and after the start.
   *
   * The start may be in the past: a running offer's start is. Existing
   * orders do not depend on the window: each stored its own `expiresAt`
   * (the end it was placed against + 30 minutes) and its pickup code expires
   * with that, so moving the end never changes what a customer who reserved
   * was promised. Only an administrator moves the window while customers
   * hold reservations (`assertMayUpdate`).
   */
  private assertMayMoveWindow(offer: OfferStatusRefs, window: WindowAfterUpdate): void {
    const rule = ruleFor(judgedStatus(offer.status, windowStillOpen(offer.availableUntil)));
    if (!rule.windowMayMove) {
      throw this.statusMachineRefusal(rule.refusal);
    }
    if (!(window.until.getTime() > Date.now())) {
      throw new BadRequestException(appError('OFFER_END_IN_PAST'));
    }
    if (window.until.getTime() <= window.from.getTime()) {
      throw new BadRequestException(appError('OFFER_END_BEFORE_START'));
    }
  }

  /**
   * What `update()` refuses before it writes: a status change `actor` may
   * not make (see `assertMayChangeStatus`), sent or made by a new total
   * (see `statusMovedByTotal`), a window it may not set (see
   * `assertMayMoveWindow`), for anyone but an administrator any change while
   * customers hold reservations, and for anyone a total quantity below the
   * bags already reserved or sold. Returns the window the update leaves.
   */
  private assertMayUpdate(
    offer: OfferStatusRefs,
    dto: UpdateOfferDto,
    actor: OfferViewer,
  ): WindowAfterUpdate | null {
    const window = this.windowAfterUpdate(offer, dto);
    if (dto.status !== undefined) {
      this.assertMayChangeStatus(
        offer,
        dto.status,
        actor,
        window?.until ?? offer.availableUntil,
        dto.totalQuantity ?? offer.totalQuantity,
      );
    }
    const movedByTotal = this.statusMovedByTotal(offer, dto);
    if (movedByTotal !== null) {
      this.assertMayChangeStatus(
        offer,
        movedByTotal,
        actor,
        window?.until ?? offer.availableUntil,
        dto.totalQuantity,
      );
    }
    if (window?.moved) {
      this.assertMayMoveWindow(offer, window);
    }
    if (Number(offer.reservedQuantity ?? 0) > 0 && actor.role !== UserRole.ADMIN) {
      throw new BadRequestException(appError('OFFER_HAS_RESERVATIONS'));
    }
    if (dto.totalQuantity !== undefined) {
      assertCoversCommitted(offer, dto.totalQuantity);
    }
    return window;
  }

  /**
   * The status a new total moves the offer to through the stock sync
   * (`stockStatusTarget`), judged on the counts read; null when the update
   * sends no new total, sends the stored one, or sets the status itself
   * (that is the caller's word). The move is the platform's, but the
   * caller asked for it, so the status machine judges it like one sent: an
   * offer past its window is over, and more bags do not put it back on sale
   * nor fewer make it a sell-out.
   */
  private statusMovedByTotal(offer: OfferStatusRefs, dto: UpdateOfferDto): OfferStatus | null {
    if (!this.statusFollowsTotal(offer, dto)) {
      return null;
    }
    return stockStatusTarget(offer.status, Number(dto.totalQuantity) - committedBags(offer));
  }

  /**
   * Whether the update's status follows its new total (`syncSoldOutStatus`):
   * a total other than the stored one, and no status sent.
   */
  private statusFollowsTotal(offer: OfferStatusRefs, dto: UpdateOfferDto): boolean {
    return (
      dto.totalQuantity !== undefined &&
      dto.totalQuantity !== Number(offer.totalQuantity) &&
      dto.status === undefined
    );
  }

  /**
   * Whether `PATCH /offers/:id/reactivate` (new window, counts reset) may
   * apply: only to an offer the status machine marks reactivatable, and only
   * once no customer holds a reservation on it. Resetting the reserved count
   * under live reservations erases bags their orders still hold: when those
   * orders end (picked up, cancelled, expired) the count goes below zero and
   * the offer shows bags it does not have. They end by their own `expiresAt`
   * (the old window's end + 30 minutes) at the latest, and the merchant
   * reactivates then.
   *
   * A suspended offer is reactivatable once its window has passed (it is
   * over), but only an administrator lifts a suspension.
   *
   * The judgement is `reactivationStateOf`, the same one the shortcut lists
   * show as `repeatable`.
   */
  private assertMayReactivate(offer: OfferStatusRefs, actor: OfferViewer): void {
    const state = reactivationStateOf(offer, new Date());
    if (state === 'not_reactivatable') {
      throw new BadRequestException(appError('OFFER_CANNOT_REACTIVATE'));
    }
    if (offer.status === OfferStatus.SUSPENDED && actor.role !== UserRole.ADMIN) {
      throw new ForbiddenException(appError('OFFER_SUSPENDED'));
    }
    if (state === 'reserved') {
      throw new BadRequestException(appError('OFFER_HAS_RESERVATIONS'));
    }
  }

  /**
   * The status an offer is judged in (`judgedStatus`): an ACTIVE or SOLD_OUT
   * offer past its window is over, whether or not the expiry job has marked
   * it EXPIRED yet. Writes still guard on the stored status.
   */
  private judgedStatusOf(offer: OfferStatusRefs): unknown {
    return judgedStatus(offer.status, windowStillOpen(offer.availableUntil));
  }

  /** No one deletes an offer a customer holds a reservation on (`remove`). */
  private assertMayDelete(offer: OfferStatusRefs): void {
    if (Number(offer.reservedQuantity ?? 0) > 0) {
      throw new BadRequestException(appError('OFFER_HAS_RESERVATIONS'));
    }
  }

  /**
   * Whether `toggleOfferActive` may show (`enable`) or hide the offer: only
   * a DRAFT or ACTIVE one, judged (`judgedStatus`: an ACTIVE one past its
   * window is over, before the expiry job marks it), only when that changes
   * something, and never hide one a customer holds a reservation on.
   * Visible means `isActive: true`, what the public queries match, so a
   * document missing the field is hidden.
   */
  private assertMayToggle(offer: OfferStatusRefs, enable: boolean): void {
    if (!enable && Number(offer.reservedQuantity ?? 0) > 0) {
      throw new BadRequestException(appError('OFFER_HAS_RESERVATIONS'));
    }
    if (!TOGGLABLE_STATUSES.has(this.judgedStatusOf(offer))) {
      throw new BadRequestException(appError('OFFER_CANNOT_TOGGLE'));
    }
    if ((offer.isActive === true) === enable) {
      throw new BadRequestException(appError('OFFER_STATE_UNCHANGED'));
    }
  }

  /**
   * What a status write sets beside the status. Publishing (see `publishes`)
   * stamps `publishedAt` and makes the offer visible: an offer on sale that
   * customers cannot see or reserve is not on sale. It was hidden by
   * deletion (an administrator's restore keeps it hidden) or by the merchant
   * (`toggleOfferActive`); putting it on sale is the merchant's later word.
   * The same for every route that moves an offer, so a publication reads the
   * same whichever route made it.
   */
  private statusWriteFields(from: unknown, to: unknown): PublicationFields {
    return publishes(from, to) ? { publishedAt: new Date(), isActive: true } : {};
  }

  /**
   * What follows a status change once it is written, whichever route made it
   * (`updateStatus`, `update`, `reactivateOffer`): the featured and urgent
   * lists may change, and a publication by a merchant or location manager
   * counts for the listing streak of the merchant who owns the shop
   * (`listingOwnerId`, the establishment's `ownerId`; null when an
   * administrator publishes, which is not the shop listing).
   *
   * The lists are awaited, so the change answers once they moved to a new
   * generation (`invalidateDiscoveryCaches`); a Redis failure never rejects
   * there. The streak write is not awaited: it must not fail a change that
   * already committed, so its rejection is logged rather than left to the
   * global unhandledRejection handler, which discards it silently.
   */
  private async afterStatusChange(
    from: unknown,
    to: unknown,
    listingOwnerId: string | null,
  ): Promise<void> {
    await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    if (publishes(from, to) && listingOwnerId !== null) {
      this.streakService.recordListing(listingOwnerId).catch((err: unknown) => {
        this.logger.warn(`Streak record failed for merchant ${listingOwnerId}: ${String(err)}`);
      });
    }
  }

  /**
   * The merchant whose listing streak a publication counts for: the owner of
   * the shop, whoever published (the merchant or a location manager). The
   * streak is the shop's daily listing habit and its freezes are the
   * merchant's (`GET /sustainability/streak` shows a manager the owner's).
   * Null for an administrator, whose publication is not the shop listing,
   * and for a change that did not load the establishment (not a publication
   * by the shop).
   */
  private listingOwnerOf(establishment: EstablishmentDocument | null): string | null {
    const ownerId = establishment?.ownerId;
    return ownerId ? String(ownerId) : null;
  }

  /**
   * Explains a conditional write that matched nothing: the offer changed
   * between the check and the write (a customer reserved, the expiry job
   * ran, moderation suspended it, someone else changed it). The change is
   * judged again on the offer as it is now, so the caller gets the answer
   * that state deserves (`judgeAgain` throws it, and this rejects with
   * it); if that state would allow the change, it resolves to OFFER_CHANGED,
   * so the caller decides again on what is there now. Used as
   * `throw await this.changedOfferError(...)`.
   */
  private async changedOfferError(
    id: string,
    judgeAgain: (offer: OfferStatusRefs) => void,
  ): Promise<NotFoundException | ConflictException> {
    const offer = await this.offerModel
      .findById(id)
      .select(STATUS_REF_FIELDS)
      .lean<OfferStatusRefs>()
      .exec();
    if (!offer) {
      return new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    judgeAgain(offer);
    return new ConflictException(appError('OFFER_CHANGED'));
  }

  /**
   * Every check `update()` makes before writing, for a route that must
   * refuse before it uploads the caller's files (`PATCH /offers/:id` with
   * files, `PATCH /offers/:id/images`), so nothing is stored for a change
   * that would be refused.
   */
  async assertCanUpdateOffer(id: string, actor: OfferViewer, dto: UpdateOfferDto): Promise<void> {
    const offer = await this.readStatusRefs(id);
    await this.assertMayManage(offer, actor);
    this.assertMayUpdate(offer, dto, actor);
  }

  /**
   * The establishment an offer belongs to. Only staff work on an offer with
   * none (`worksOnOffer`), and staff skip the establishment checks, so a
   * merchant or manager never gets here with one missing; the error is the
   * domain answer should that change, where `findById('')` answered 400
   * INVALID_ID.
   */
  private establishmentIdOf(offer: OfferRefs): string {
    const establishmentId = refIdOf(offer.establishmentId);
    if (establishmentId === undefined) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    return establishmentId;
  }

  /** Drops the creator's personal email and phone from a looked-up offer. */
  private withoutCreatorContact(offer: OfferDocument): void {
    const creator: unknown = offer.merchantId;
    if (creator === null || typeof creator !== 'object' || !('_id' in creator)) {
      return;
    }
    const {
      email: _email,
      phoneNumber: _phoneNumber,
      ...publicFields
    } = creator as Record<string, unknown>;
    (offer as unknown as { merchantId: unknown }).merchantId = publicFields;
  }

  async findByEstablishment(
    establishmentId: string,
    page: number,
    limit: number,
    viewer: OfferViewer,
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const result = await this.findAll(page, limit, { establishmentId, page, limit }, viewer);
    return result;
  }

  /**
   * Whether the caller works on every offer a list query can return, and so
   * may see drafts and the other statuses a shop keeps to itself: staff, or
   * the owner or the assigned location manager of the `establishmentId`
   * named, the same people `worksOnOffer` names for one offer. Naming
   * yourself as `merchantId` does not make you one: it selects the offers
   * you created, and some may be in a shop that is not yours. A query naming
   * no establishment spans shops, so no one but staff is an insider there;
   * `GET /offers/my-offers` lists the shops a caller works on (`findMyOffers`).
   */
  private async listsAsInsider(filters: SearchOffersDto, viewer: OfferViewer): Promise<boolean> {
    if (isStaff(viewer)) {
      return true;
    }
    const establishmentId = filters.establishmentId;
    if (establishmentId === null || establishmentId === undefined) {
      return false;
    }
    if (viewer.role === UserRole.LOCATION_MANAGER) {
      return viewer.assignedEstablishmentId === establishmentId;
    }
    if (viewer.role !== UserRole.MERCHANT) {
      return false;
    }
    const owns = await this.ownsEstablishment(establishmentId, viewer.userId);
    return owns;
  }

  /**
   * The shops a caller works on, for the merchant's own lists
   * (`GET /offers/my-offers` and `/my-offers/shortcuts`): a merchant's owned
   * shops, a location manager's assigned shop, nothing for anyone else.
   * Naming an `establishmentId` narrows to it, and a shop outside that set
   * gives nothing, for a location manager as for an owner (owner decision
   * 2026-11-08; a manager naming another shop used to get their own).
   */
  private async shopsInScope(viewer: OfferViewer, establishmentId?: string): Promise<string[]> {
    let shops: string[] = [];
    if (viewer.role === UserRole.LOCATION_MANAGER) {
      shops = viewer.assignedEstablishmentId ? [viewer.assignedEstablishmentId] : [];
    } else if (viewer.role === UserRole.MERCHANT) {
      shops = await this.establishmentsService.findIdsOwnedBy(viewer.userId);
    }
    if (establishmentId === null || establishmentId === undefined) {
      return shops;
    }
    return shops.filter(id => id === establishmentId);
  }

  /**
   * `GET /offers/my-offers`: every offer of the establishments the caller
   * works on (`shopsInScope`), drafts included, whoever created them. A
   * caller who works on no shop gets an empty page: an unassigned manager
   * used to get every shop's public offers here.
   */
  async findMyOffers(
    viewer: OfferViewer,
    page: number,
    limit: number,
    filters: MyOffersFilters,
    establishmentId?: string,
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const shops = await this.shopsInScope(viewer, establishmentId);
    if (shops.length === 0) {
      return { data: [], total: 0 };
    }
    // Only these filters reach `findAll`; the shops above are the scope, so
    // nothing a caller sends can widen it. A sort order alone orders by
    // creation time, rather than being dropped by `findAll`'s default.
    const search: SearchOffersDto = {
      page,
      limit,
      ...filters,
      ...(filters.sortOrder !== undefined && filters.sortBy === undefined
        ? { sortBy: OfferSortField.CREATED_AT }
        : {}),
    };
    const result = await this.findAll(page, limit, search, viewer, shops);
    return result;
  }

  /**
   * `GET /offers/my-offers/shortcuts`: the caller's usual offers and the
   * offers that ran on the previous Tunisia day, in the shops they work on
   * (`shopsInScope`, as `my-offers`). The rules are in
   * `utils/offer-shortcuts.util.ts`.
   *
   * - usual: read narrowed by the rule's indexed parts (shop, status, last
   *   window end within 30 days, at least one comeback, no reservation),
   *   bounded by a shop's last 30 days; `pickUsual` decides and ranks.
   * - yesterday: windows overlapping the day, earliest first, one row over
   *   the cap read to know whether the list is `truncated`.
   *
   * Shop names come from one `$in` read for both lists.
   */
  async findMyOfferShortcuts(
    viewer: OfferViewer,
    establishmentId?: string,
    now: Date = new Date(),
  ): Promise<OfferShortcutsDto> {
    const shops = await this.shopsInScope(viewer, establishmentId);
    if (shops.length === 0) {
      return { usual: [], yesterday: [], truncated: false };
    }
    const shopIds = shops.map(id => new Types.ObjectId(id));
    const day = previousTunisDay(now);
    const [recent, ranYesterday] = await Promise.all([
      this.offerModel
        .find({
          establishmentId: { $in: shopIds },
          status: { $in: USUAL_STATUSES },
          availableUntil: { $gte: usualRecencyCutoff(now) },
          'comeback.seq': { $gte: 1 },
          ...NO_RESERVATIONS,
          ...MADE_BY_HAND,
        })
        .select(SHORTCUT_FIELDS)
        .slice('images', 1)
        .lean<ShortcutRow[]>()
        .exec(),
      this.offerModel
        .find({
          establishmentId: { $in: shopIds },
          status: { $in: YESTERDAY_STATUSES },
          availableFrom: { $lt: day.end },
          availableUntil: { $gt: day.start },
          ...MADE_BY_HAND,
        })
        .select(SHORTCUT_FIELDS)
        .slice('images', 1)
        .sort({ availableFrom: 1, _id: 1 })
        .limit(YESTERDAY_OFFERS_MAX + 1)
        .lean<ShortcutRow[]>()
        .exec(),
    ]);
    const usual = pickUsual(recent, now);
    const yesterday = ranYesterday.slice(0, YESTERDAY_OFFERS_MAX);
    const names = await this.establishmentsService.findNamesByIds([
      ...new Set([...usual, ...yesterday].map(row => String(row.establishmentId))),
    ]);
    const card = (row: ShortcutRow): OfferShortcutDto => toOfferShortcut(row, names, now);
    return {
      usual: usual.map(card),
      yesterday: yesterday.map(card),
      truncated: ranYesterday.length > YESTERDAY_OFFERS_MAX,
    };
  }

  async update(
    id: string,
    updateOfferDto: UpdateOfferDto,
    userId: string,
    userRole: string,
    assignedEstablishmentId?: string,
  ): Promise<OfferDocument> {
    const offer = await this.loadOffer(id);
    const actor = viewerOf(userId, userRole, assignedEstablishmentId);
    await this.assertMayManage(offer, actor);
    const window = this.assertMayUpdate(offer, updateOfferDto, actor);

    /*
     * Publishing via the generic update route.
     *
     * `UpdateOfferDto` carries an optional `status`, and the update below spreads
     * the whole DTO into `findByIdAndUpdate`. Without this check a merchant whose
     * establishment is still PENDING could activate an offer with
     * `PATCH /offers/:id  {"status":"active"}`, bypassing the approval gate that
     * `updateStatus()` enforces on `PATCH /offers/:id/status`.
     *
     * Same rule as the subscription gate: every code path that can perform the
     * action has to check, not just the obvious one.
     */
    const publishingShop =
      updateOfferDto.status === OfferStatus.ACTIVE ? await this.publishGate(offer, actor) : null;

    // Categories follow what the offer holds: the items sent, otherwise the
    // stored ones; items that name no category keep the categories sent.
    const items = updateOfferDto.items ?? offer.items;
    if (items && (updateOfferDto.items || updateOfferDto.categories)) {
      const categories = offerCategoriesOf(items, updateOfferDto.categories);
      if (categories) {
        updateOfferDto.categories = categories;
      }
    }
    if (updateOfferDto.pricing) {
      // ✅ SECURITY: Calculate discount percentage and enforce TND currency
      updateOfferDto.pricing = validatedOfferPricing(updateOfferDto.pricing);
    }
    if (updateOfferDto.pickupTimeSlots) {
      this.validatePickupTimeSlots(updateOfferDto.pickupTimeSlots);
      // Validate against updated or existing totalQuantity
      const totalQuantity = updateOfferDto.totalQuantity ?? offer.totalQuantity;
      this.validatePickupSlotsAgainstQuantity(updateOfferDto.pickupTimeSlots, totalQuantity);
    }
    // If totalQuantity changed but slots didn't, still validate
    if (updateOfferDto.totalQuantity && !updateOfferDto.pickupTimeSlots) {
      this.validatePickupSlotsAgainstQuantity(offer.pickupTimeSlots, updateOfferDto.totalQuantity);
    }
    // Stored in UTC; `assertMayUpdate` checked the window they make.
    if (window) {
      updateOfferDto.availableFrom = window.from.toISOString();
      updateOfferDto.availableUntil = window.until.toISOString();
    }

    /*
     * The checks above read the offer; a customer may reserve, or the expiry
     * job run, before this write. So the write only applies to the offer as
     * it was judged: with no reservation unless an administrator asks, and,
     * when the decision depended on the status (a status change, or moving
     * the window), in the status it was judged in; and a new total quantity
     * only while it still covers the bags reserved or sold, and putting the
     * offer on sale only while a bag is left (`bagsGuard`), which a customer
     * reserving meanwhile changes. Otherwise nothing is written and the
     * caller learns why (`changedOfferError`).
     *
     * A new total changes the bags left, so the status follows it the way an
     * order's stock move makes it follow (`syncSoldOutStatus`): a SOLD_OUT
     * offer given bags back is ACTIVE again, an ACTIVE one left with none is
     * SOLD_OUT. Unless the same request sets the status: that is the
     * caller's word. The same total sent back with an edit is no change.
     * The move it makes was judged on the status (`statusMovedByTotal`), so
     * the write holds that status too.
     */
    const newTotal = updateOfferDto.totalQuantity;
    const statusFollowsQuantity = this.statusFollowsTotal(offer, updateOfferDto);
    const judgedOnStatus =
      updateOfferDto.status !== undefined || window?.moved === true || statusFollowsQuantity;
    const now = new Date();
    // A price set by hand is the shop's word: the dynamic pricing sweep leaves
    // the offer alone from then on (`DynamicPricingService`), so a later level
    // never overwrites it. So does a moved pickup window: the fifths it judges
    // belong to the window the levels were set for. A form that sends the
    // prices it was given back unchanged stops nothing.
    const pricesChange = changesOfferPrice(offer.pricing, updateOfferDto.pricing);
    const stopsDynamicPricing =
      offer.dynamicPricing !== undefined &&
      offer.dynamicPricing.stoppedAt === undefined &&
      (pricesChange || movesOfferWindow(offer, updateOfferDto));
    // Prices sent back unchanged are not written: the write does not hold the
    // price, so an echo would undo a sweep step landing between read and write.
    const { pricing: sentPricing, ...sentFields } = updateOfferDto;
    const fields = {
      ...sentFields,
      ...(pricesChange && { pricing: sentPricing }),
      // Judged on the status the filter holds, so this is the status moved from.
      ...this.statusWriteFields(offer.status, updateOfferDto.status),
      ...(stopsDynamicPricing && { 'dynamicPricing.stoppedAt': now }),
      lastModifiedBy: new Types.ObjectId(userId),
    };
    // A status in the form putting a sold-out offer back on sale is a
    // comeback. A new total alone is stamped by the stock sync instead: then
    // the status here is unchanged, so this finds none.
    const comeback = comebackReasonOf(offer, afterWrite(offer, fields), now);
    const effects = this.statusEffectsOf(offer, updateOfferDto.status, actor, now);
    const transitions = await this.writeWithEffects(effects, async session => {
      const written = await this.writeOfferUpdate(
        {
          _id: new Types.ObjectId(id),
          ...(judgedOnStatus ? { status: offer.status } : {}),
          ...(actor.role === UserRole.ADMIN ? {} : NO_RESERVATIONS),
          ...bagsGuard(updateOfferDto.status, newTotal),
        },
        withComebackStamp(fields, comeback, now),
        statusFollowsQuantity,
        session,
      );
      return written;
    });
    if (transitions === null) {
      throw await this.changedOfferError(id, current => {
        this.assertMayUpdate(current, updateOfferDto, actor);
      });
    }
    if (updateOfferDto.status !== undefined) {
      await this.afterStatusChange(
        offer.status,
        updateOfferDto.status,
        this.listingOwnerOf(publishingShop),
      );
    } else if (transitions.length === 0) {
      // Any other edit (title, description, price, photos) changes the cards
      // the lists copy; without this they kept the old copy until the TTL.
      await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    }
    // Empty when the update set the status: it does not follow the total then.
    await this.afterStockSync(id, transitions, 'a quantity change');

    // Return populated result via aggregation (reuses findById pipeline)
    return this.loadOffer(id);
  }

  /**
   * The guarded write of `update()`: null when `filter` matched nothing (the
   * offer changed since it was judged), otherwise the stock-sync transitions
   * it made. When `statusFollowsQuantity`, the write and `syncSoldOutStatus`
   * on the offer it left run in one transaction, so the status is judged on
   * the counts written: the first write holds the document, so a reservation
   * landing meanwhile waits for the commit and is judged on the new status.
   * Otherwise it runs in `session`, the transaction that records a status
   * change (`writeWithEffects`); a status set in the form is never one
   * the total moves (`statusFollowsTotal`), so the two never meet.
   */
  private async writeOfferUpdate(
    filter: FilterQuery<OfferDocument>,
    update: UpdateQuery<OfferDocument>,
    statusFollowsQuantity: boolean,
    session: ClientSession | null = null,
  ): Promise<SoldOutTransition[] | null> {
    if (!statusFollowsQuantity) {
      const written = await this.offerModel
        .findOneAndUpdate(filter, update)
        .session(session)
        .select('_id')
        .lean()
        .exec();
      return written ? [] : null;
    }
    const written = await this.writeWithStockSync(async session => {
      const offer = await this.offerModel
        .findOneAndUpdate(filter, update, { new: true, session })
        .select(ORDERABLE_FIELDS)
        .exec();
      return offer;
    });
    return written ? written.transitions : null;
  }

  /**
   * A guarded write and what goes with it (`WriteEffects`), in one
   * transaction: none is saved without the others. A write that puts an
   * offer on sale claims the shop (`claimShopForSale`), so a shop pause or an
   * administrator's cancel at the same moment conflicts with it and one of
   * the two retries. A write with nothing going with it runs alone, as it
   * always did. Null when `write` matched nothing, and then nothing else is
   * written.
   *
   * @throws ForbiddenException SHOP_PAUSED, SHOP_PUBLISHING_STOPPED (the claim)
   */
  private async writeWithEffects<T>(
    effects: WriteEffects,
    write: (session: ClientSession | null) => Promise<T | null>,
  ): Promise<T | null> {
    const { claim = null, event = null, stop = null, release = null } = effects;
    if (claim === null && event === null && stop === null && release === null) {
      const written = await write(null);
      return written;
    }
    const session = await this.offerModel.db.startSession();
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      const result = await session.withTransaction(async () => {
        const written = await write(session);
        if (written === null) {
          return null;
        }
        if (claim !== null) {
          await this.claimShopForSale(claim, session);
        }
        if (stop !== null) {
          await this.establishmentsService.stopPublishing(stop.establishmentId, stop.stop, session);
        }
        if (release !== null) {
          await this.dayModel
            .updateOne(
              { listingId: release.listingId, date: release.date, offerId: release.offerId },
              { $unset: { offerId: '' } },
              { session },
            )
            .exec();
        }
        if (event !== null) {
          await this.listingEventModel.create([event], { session });
        }
        return written;
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Claims the shop for a write that puts one of its offers on sale, in that
   * write's transaction (`EstablishmentsService.claimForSale`). Refused, and
   * nothing written, when the shop paused, was held for its owner's account,
   * or for a publication stopped publishing, since the gate read it: the
   * reason is read in the same transaction, which saw what the claim saw.
   * Refused too when the owner's account, read in the same transaction, no
   * longer lets the shop trade (`heldForOwner`): a status written after the
   * gate, before its hold, never puts an offer on sale.
   *
   * @throws ForbiddenException SHOP_PAUSED, ESTABLISHMENT_SUSPENDED (owner hold),
   *         SHOP_PUBLISHING_STOPPED
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   */
  private async claimShopForSale(claim: SaleClaim, session: ClientSession): Promise<void> {
    const { establishmentId, publication, at } = claim;
    const claimed = await this.establishmentsService.claimForSale(
      establishmentId,
      session,
      publication,
      publishingDayOf(at),
    );
    if (claimed) {
      // The claim matched no stored hold, so only the account decides here.
      if (heldForOwner(await this.ownerStandingOf(claimed.ownerId, session), null)) {
        throw ownerHoldRefusal();
      }
      return;
    }
    const state = await this.establishmentsService.saleStateOf(establishmentId, session);
    if (state === null) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    assertShopNotPaused(state);
    assertNoOwnerHold(state);
    if (publication) {
      assertPublishingNotStopped(state, at);
    }
    // Unreachable: the claim matched no shop only when it was paused, held,
    // or stopped for a publication, on this same reading.
    throw new ConflictException(appError('OFFER_CHANGED'));
  }

  /**
   * What goes with a change of status to `to` (`writeWithEffects`): a
   * publication claims the shop; a listing's offer records the change; an
   * administrator's cancel stops the shop's publications for the day. None
   * when the write sets no status.
   */
  private statusEffectsOf(
    offer: OfferStatusRefs,
    to: OfferStatus | undefined,
    actor: OfferViewer,
    at: Date,
  ): WriteEffects {
    if (to === undefined) {
      return {};
    }
    return {
      claim: to === OfferStatus.ACTIVE ? this.saleClaimOf(offer, true, at) : null,
      event: listingEventOf(offer, offer.status, to, actor, at),
      stop: this.publishingStopOf(offer, to, actor, at),
    };
  }

  /** The claim on `offer`'s shop by a write that puts it on sale (`claimShopForSale`). */
  private saleClaimOf(offer: OfferRefs, publication: boolean, at: Date): SaleClaim {
    return {
      establishmentId: new Types.ObjectId(this.establishmentIdOf(offer)),
      publication,
      at,
    };
  }

  /**
   * An administrator's cancel of a published offer whose window is still open
   * (`PUBLISHED_STATUSES`): the shop publishes nothing more that day
   * (`Establishment.publishingStop`). Not a deletion, which removes one
   * publication only. Null for anything else: a draft, an offer already over
   * or already cancelled, or a cancel by anyone else.
   */
  private publishingStopOf(
    offer: OfferStatusRefs,
    to: OfferStatus,
    actor: OfferViewer,
    at: Date,
  ): ShopPublishingStop | null {
    if (
      actor.role !== UserRole.ADMIN ||
      to !== OfferStatus.CANCELLED ||
      !PUBLISHED_STATUSES.has(offer.status) ||
      !windowOpenAt(offer.availableUntil, at)
    ) {
      return null;
    }
    const offerId = refIdOf(offer._id);
    if (offerId === undefined) {
      return null;
    }
    return {
      establishmentId: new Types.ObjectId(this.establishmentIdOf(offer)),
      stop: {
        date: publishingDayOf(at),
        at,
        by: new Types.ObjectId(actor.userId),
        offerId: new Types.ObjectId(offerId),
      },
    };
  }

  /**
   * A write that changes the bags left, and the stock sync
   * (`syncSoldOutStatus`) on the offer it left, in one transaction, so the
   * status is judged on the counts written: the first write holds the
   * document, so another stock move landing meanwhile waits for the commit
   * and is judged on the new status. Null when `write` matched nothing;
   * otherwise the offer with the status the sync left, and the moves it made.
   */
  private async writeWithStockSync(
    write: (session: ClientSession) => Promise<OfferDocument | null>,
  ): Promise<{ offer: OfferDocument; transitions: SoldOutTransition[] } | null> {
    const session = await this.offerModel.db.startSession();
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      const result = await session.withTransaction(async () => {
        const offer = await write(session);
        if (!offer) {
          return null;
        }
        const transitions = await syncSoldOutStatus(this.offerModel, [offer], session);
        for (const { to } of transitions) {
          offer.status = to;
        }
        return { offer, transitions };
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * What follows the stock sync moving an offer (`writeWithStockSync`): the
   * featured and urgent lists hold only ACTIVE offers, so both are purged,
   * and each move is logged with its `cause`. Nothing when it moved none.
   */
  private async afterStockSync(
    id: string,
    transitions: SoldOutTransition[],
    cause: string,
  ): Promise<void> {
    if (transitions.length === 0) {
      return;
    }
    await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    for (const { to, available } of transitions) {
      this.logger.log(
        `Offer ${id} moved to ${to} by ${cause} (available=${available})`,
        'OffersService',
      );
    }
  }

  /**
   * Changes an offer's status. The caller must work on the offer (see
   * `assertMayManage`), checked before anything is written; a merchant or
   * location manager may only choose a status in MERCHANT_SETTABLE_STATUSES,
   * judged on the status the offer is in (see `assertMayChangeStatus`), and
   * publishing also passes the establishment approval and plan gate.
   */
  async updateStatus(id: string, status: OfferStatus, actor: OfferViewer): Promise<OfferDocument> {
    const offer = await this.readStatusRefs(id);
    await this.assertMayManage(offer, actor);

    // A customer may reserve, or the expiry job run, between the check above
    // and this write. So the write applies only to the offer in the status it
    // was judged in, with no reservation when the change would strand one,
    // and with a bag left when it puts the offer on sale (`bagsGuard`);
    // otherwise nothing is written and the caller learns why.
    const keepsReservationsSafe =
      actor.role !== UserRole.ADMIN && STATUSES_THAT_STRAND_RESERVATIONS.has(status);
    const updatedOffer = await this.moveStatus(
      offer,
      status,
      actor,
      async (change, at, session) => {
        // Putting a sold-out offer back on sale is a comeback (orderable.util.ts),
        // stamped in this same guarded write.
        const comeback = comebackReasonOf(offer, afterWrite(offer, change), at);
        const written = await this.offerModel
          .findOneAndUpdate(
            {
              _id: new Types.ObjectId(id),
              status: offer.status,
              ...(keepsReservationsSafe ? NO_RESERVATIONS : {}),
              ...bagsGuard(status, undefined),
            },
            withComebackStamp(change, comeback, at),
            { new: true },
          )
          .session(session)
          .select('_id status isActive publishedAt updatedAt')
          .exec();
        return written;
      },
    );

    if (!updatedOffer) {
      throw await this.changedOfferError(id, current => {
        this.assertMayChangeStatus(current, status, actor);
      });
    }
    return updatedOffer;
  }

  /**
   * Moves `offer` to `status` for `actor`, who works on it (`assertMayManage`;
   * for a new offer, `validateEstablishmentOwnerOnly`): the one sequence of a
   * status change, run by `updateStatus` and by a publication at creation
   * (`create`), so a Publish Now is the same whichever made it.
   *
   * 1. The checks, before anything is written: the status machine
   *    (`assertMayChangeStatus`) and, to put it on sale, the publish gate.
   * 2. `write`, given what a status write sets (`statusWriteFields`, judged
   *    on the status `offer` is in, so the status moved from), in one
   *    transaction with what goes with the change (`statusEffectsOf`: the
   *    sale claim of a publication, a listing's record, an administrator's
   *    stop).
   * 3. Once written, what follows (`afterStatusChange`: the discovery lists,
   *    the listing streak of a publication).
   *
   * Null, with nothing after, when `write` matched nothing (the offer changed
   * since it was judged): the caller says why.
   */
  private async moveStatus<T>(
    offer: OfferStatusRefs,
    status: OfferStatus,
    actor: OfferViewer,
    write: (change: StatusUpdateData, at: Date, session: ClientSession | null) => Promise<T | null>,
  ): Promise<T | null> {
    this.assertMayChangeStatus(offer, status, actor);
    const publishingShop =
      status === OfferStatus.ACTIVE ? await this.publishGate(offer, actor) : null;

    const change: StatusUpdateData = { status, ...this.statusWriteFields(offer.status, status) };
    const at = new Date();
    const effects = this.statusEffectsOf(offer, status, actor, at);
    const written = await this.writeWithEffects(effects, async session => {
      const result = await write(change, at, session);
      return result;
    });
    if (written !== null) {
      await this.afterStatusChange(offer.status, status, this.listingOwnerOf(publishingShop));
    }
    return written;
  }

  /**
   * Takes an offer off sale for now (`PATCH /offers/:id/pause`): customers
   * cannot reserve it, while every reservation already made stays and its
   * orders run their course (no stock write after order creation reads the
   * offer's status, `offer-inventory.util.ts`). The window keeps running: the
   * expiry job ends a paused offer (`updateExpiredOffers`).
   *
   * The shop's decision only (`assertShopStaff`): an administrator suspends
   * instead. Only an offer on sale in its window is paused (`assertMayPause`).
   * The write holds the status and the window it was judged on, so a change
   * landing meanwhile is judged again (`changedOfferError`).
   */
  async pauseOffer(id: string, actor: OfferViewer): Promise<OfferPauseState> {
    assertShopStaff(actor);
    const offer = await this.readStatusRefs(id);
    await this.assertMayManage(offer, actor);
    this.assertMayPause(offer);

    const now = new Date();
    const paused = await this.offerModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), status: offer.status, availableUntil: { $gt: now } },
        {
          $set: {
            status: OfferStatus.PAUSED,
            pause: { scope: 'offer', at: now, by: new Types.ObjectId(actor.userId) },
          },
        },
        { new: true },
      )
      .select(PAUSE_STATE_FIELDS)
      .lean<OfferPauseState>()
      .exec();
    if (!paused) {
      throw await this.changedOfferError(id, current => {
        this.assertMayPause(current);
      });
    }
    await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    return paused;
  }

  /**
   * Puts a paused offer back on sale (`PATCH /offers/:id/resume`), as its
   * stock says: ACTIVE with a bag left, SOLD_OUT without. Not a publication
   * (`publishes`): its publication date, the listing streak and its
   * visibility (`isActive`) stay as they were, and it is not a comeback.
   *
   * The shop's decision only (`assertShopStaff`), on an offer still in its
   * window (`assertMayResume`), in a shop allowed a live offer now
   * (`assertCanPublish`: approved and trading, read from the clock). The
   * write claims the shop (`claimShopForSale`), so a shop pause landing
   * since that check refuses it. A publishing stop does not: what was on
   * sale before comes back.
   */
  async resumeOffer(id: string, actor: OfferViewer): Promise<OfferPauseState> {
    assertShopStaff(actor);
    const offer = await this.readStatusRefs(id);
    await this.assertMayManage(offer, actor);
    this.assertMayResume(offer);
    assertCanPublish(await this.storeForSale(this.establishmentIdOf(offer)));

    const now = new Date();
    const claim = this.saleClaimOf(offer, false, now);
    const resumed = await this.writeWithEffects({ claim }, async session => {
      const written = await this.offerModel
        .findOneAndUpdate(
          {
            _id: new Types.ObjectId(id),
            status: OfferStatus.PAUSED,
            availableUntil: { $gt: now },
          },
          [
            {
              $set: {
                status: {
                  $cond: [
                    { $gt: ['$totalQuantity', COMMITTED_BAGS] },
                    OfferStatus.ACTIVE,
                    OfferStatus.SOLD_OUT,
                  ],
                },
              },
            },
          ],
          { new: true },
        )
        .session(session)
        .select(PAUSE_STATE_FIELDS)
        .lean<OfferPauseState>()
        .exec();
      return written;
    });
    if (!resumed) {
      throw await this.changedOfferError(id, current => {
        this.assertMayResume(current);
      });
    }
    await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
    return resumed;
  }

  /**
   * Whether `pauseOffer` may pause it (`pauseRefusal`, the rule today's bags
   * list Pause sale by): an offer on sale (ACTIVE or SOLD_OUT, judged, so one
   * past its window is over), not under moderation, and not already paused.
   *
   * @throws ForbiddenException OFFER_SUSPENDED
   * @throws BadRequestException OFFER_WINDOW_PASSED, OFFER_STATE_UNCHANGED, OFFER_PAUSE_NOT_ALLOWED
   */
  private assertMayPause(offer: OfferStatusRefs): void {
    const refusal = pauseRefusal(offer);
    if (refusal === 'OFFER_SUSPENDED') {
      throw new ForbiddenException(appError(refusal));
    }
    if (refusal !== null) {
      throw new BadRequestException(appError(refusal));
    }
  }

  /**
   * Whether `resumeOffer` may resume it (`resumeRefusal`, the rule today's
   * bags list Resume sale by): paused, and its window not over.
   *
   * @throws BadRequestException OFFER_NOT_PAUSED, OFFER_WINDOW_PASSED
   */
  private assertMayResume(offer: OfferStatusRefs): void {
    const refusal = resumeRefusal(offer);
    if (refusal !== null) {
      throw new BadRequestException(appError(refusal));
    }
  }

  /**
   * Takes a shop's offers off sale with the shop (`ShopPauseService.pause`,
   * inside its transaction): every offer on sale in its window (ACTIVE or
   * SOLD_OUT) becomes PAUSED with scope `shop`. Reservations and the window
   * stay as they are, as for one offer (`pauseOffer`). An offer already
   * paused by itself keeps its own pause, so the shop's resume leaves it
   * paused; one past its window is left to the expiry job.
   *
   * Purges nothing: the caller purges the discovery lists once the
   * transaction commits (`forgetDiscoveryLists`), or a read in between
   * would cache the offers as they were.
   *
   * The owner hold (`OwnerHoldService`) pauses the same way with scope
   * `owner` and no `by`, so neither one's return puts back what the other took.
   *
   * @returns how many offers it paused
   */
  async pauseShopOffers(
    establishmentId: Types.ObjectId,
    by: Types.ObjectId | null,
    at: Date,
    session: ClientSession,
    scope: Extract<OfferPauseScope, 'shop' | 'owner'> = 'shop',
  ): Promise<number> {
    const result = await this.offerModel.updateMany(
      {
        establishmentId,
        status: { $in: [OfferStatus.ACTIVE, OfferStatus.SOLD_OUT] },
        availableUntil: { $gt: at },
      },
      {
        $set: {
          status: OfferStatus.PAUSED,
          pause: by === null ? { scope, at } : { scope, at, by },
        },
      },
      { session },
    );
    return result.modifiedCount;
  }

  /**
   * Puts back on sale what the shop's pause took off sale
   * (`ShopPauseService.resume`, inside its transaction): every offer paused
   * with scope `shop` and still in its window, ACTIVE with a bag left,
   * SOLD_OUT without, as `resumeOffer` does for one. Not a publication.
   * Offers paused by themselves stay paused; one past its window stays
   * PAUSED for the expiry job, which ends it (`updateExpiredOffers`).
   * Purges nothing (`pauseShopOffers`). With scope `owner`, what the owner
   * hold took (`OwnerHoldService`).
   *
   * @returns how many offers it put back on sale
   */
  async resumeShopOffers(
    establishmentId: Types.ObjectId,
    at: Date,
    session: ClientSession,
    scope: Extract<OfferPauseScope, 'shop' | 'owner'> = 'shop',
  ): Promise<number> {
    const result = await this.offerModel.updateMany(
      {
        establishmentId,
        status: OfferStatus.PAUSED,
        'pause.scope': scope,
        availableUntil: { $gt: at },
      },
      [
        {
          $set: {
            status: {
              $cond: [
                { $gt: ['$totalQuantity', COMMITTED_BAGS] },
                OfferStatus.ACTIVE,
                OfferStatus.SOLD_OUT,
              ],
            },
          },
        },
      ],
      { session },
    );
    return result.modifiedCount;
  }

  /**
   * Hands what the owner hold took to the shop's own pause scope
   * (`releaseOwnerHold`, inside its transaction): each offer the hold paused
   * stays PAUSED, now with scope `shop`, so the shop's Resume puts it back as
   * if its own pause had taken it, or its staff resume it one by one. `by`
   * is the author of the shop's pause the offers join; none when there is
   * no such pause (a store the platform keeps from trading): `by` names a
   * person, and nobody paused them. Purges nothing: nothing goes on sale.
   *
   * @returns how many offers it handed over
   */
  async handOwnerPausesToShop(
    establishmentId: Types.ObjectId,
    at: Date,
    session: ClientSession,
    by?: Types.ObjectId,
  ): Promise<number> {
    const result = await this.offerModel.updateMany(
      { establishmentId, status: OfferStatus.PAUSED, 'pause.scope': 'owner' },
      { $set: { pause: by ? { scope: 'shop', at, by } : { scope: 'shop', at } } },
      { session },
    );
    return result.modifiedCount;
  }

  // ── The owner hold (`.claude/work/owner-status-stops-shop.md`) ────────────

  /**
   * Brings one shop in line with its owner's account
   * (`ownerLetsShopTrade`), in one transaction that reads the owner and
   * always writes the shop (`saleRevision`): two syncs of one shop at once
   * conflict and one retries, reading the owner again, so the later status
   * wins; a publication at the same moment conflicts too (`claimForSale`).
   * Not ACTIVE: the shop is held and its offers on sale paused with scope
   * `owner` (`holdForOwner`). ACTIVE: a hold is lifted (`releaseOwnerHold`).
   * The discovery lists and the shop's cached read are purged after the
   * commit, never before. Null when the shop is gone.
   *
   * The one sync, run by the owner hold's listener and catch-up
   * (`OwnerHoldService`) and by every path that puts an offer on sale when
   * the stored hold disagrees with the owner read now (`settleOwnerHold`).
   */
  async syncOwnerHold(id: Types.ObjectId): Promise<ShopHoldSync | null> {
    const session = await this.offerModel.db.startSession();
    let synced: ShopHoldSync | null;
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      synced = await session.withTransaction(async () => {
        const at = new Date();
        const shop = await this.establishmentsService.establishmentModel
          .findById(id)
          .select(OWNER_HOLD_SHOP_FIELDS)
          .session(session)
          .lean<OwnerHoldShop>()
          .exec();
        if (!shop) {
          return null;
        }
        const owner = await this.ownerStandingOf(shop.ownerId, session);
        if (!ownerLetsShopTrade(owner)) {
          const held = await this.holdForOwner(shop, owner, at, session);
          return held;
        }
        const released = await this.releaseOwnerHold(shop, at, session);
        return released;
      });
    } finally {
      await session.endSession();
    }
    if (synced !== null && (synced.action !== 'none' || synced.offersChanged > 0)) {
      await this.forgetDiscoveryLists();
      await this.establishmentsService.forgetEstablishmentDetail(id.toHexString());
    }
    return synced;
  }

  /**
   * Brings the stored hold of `store` in line with its owner read now
   * (`heldForOwner`) before a path that puts an offer on sale judges the
   * shop: a hold not written yet is written (`syncOwnerHold`), so that path
   * refuses; a hold left behind by an owner ACTIVE again is lifted, so a
   * healthy shop is never refused for it. True when it synced the shop, and
   * the caller reads it again.
   */
  async settleOwnerHold(store: {
    _id: Types.ObjectId;
    ownerId: Types.ObjectId;
    ownerHold?: unknown;
  }): Promise<boolean> {
    const stored = Boolean(store.ownerHold);
    const owner = await this.ownerStandingOf(store.ownerId);
    if (heldForOwner(owner, store.ownerHold) === stored) {
      return false;
    }
    await this.syncOwnerHold(store._id);
    return true;
  }

  /**
   * `settleOwnerHold` for the shop `establishmentId`, read first: for a path
   * that judges the shop inside its own transaction (a Surprise Bag day's
   * publication, the shop's Resume), settled before that transaction opens,
   * since its snapshot would not see a hold lifted after it began. Nothing
   * for a shop that is gone.
   */
  async settleShopOwnerHold(establishmentId: Types.ObjectId): Promise<void> {
    const shop = await this.establishmentsService.establishmentModel
      .findById(establishmentId)
      .select('ownerId ownerHold')
      .lean<{ _id: Types.ObjectId; ownerId: Types.ObjectId; ownerHold?: OwnerHold }>()
      .exec();
    if (shop) {
      await this.settleOwnerHold(shop);
    }
  }

  /**
   * Whether the shop is held for its owner now (`heldForOwner`): what
   * today's Surprise Bags read to hide Publish while nothing can go on sale
   * (`DailyBagsService`). False for a shop that is gone.
   */
  async isHeldForOwner(establishmentId: Types.ObjectId): Promise<boolean> {
    const shop = await this.establishmentsService.establishmentModel
      .findById(establishmentId)
      .select('ownerId ownerHold')
      .lean<{ ownerId: Types.ObjectId; ownerHold?: OwnerHold }>()
      .exec();
    if (!shop) {
      return false;
    }
    const owner = await this.ownerStandingOf(shop.ownerId);
    return heldForOwner(owner, shop.ownerHold);
  }

  /**
   * Holds the shop: the hold written, or kept as first written with the
   * owner's newest status, and every offer on sale in its window paused with
   * scope `owner`, no `by` (no person paused it), reservations kept.
   */
  private async holdForOwner(
    shop: OwnerHoldShop,
    owner: OwnerStanding | null,
    at: Date,
    session: ClientSession,
  ): Promise<ShopHoldSync> {
    const ownerHold: OwnerHold = { at: shop.ownerHold?.at ?? at, status: heldStatusOf(owner) };
    await this.establishmentsService.establishmentModel
      .updateOne(
        { _id: shop._id },
        { $set: { ownerHold }, $inc: { saleRevision: 1 } },
        { session, timestamps: false },
      )
      .exec();
    const paused = await this.pauseShopOffers(shop._id, null, at, session, 'owner');
    return { _id: shop._id, action: shop.ownerHold ? 'kept' : 'held', offersChanged: paused };
  }

  /**
   * Lifts the hold (the owner trades again). What it took and is still in
   * its window goes back on sale as its stock says, unless the shop paused
   * itself meanwhile (they join its pause, under its author) or the
   * platform keeps the store from trading (handed to scope `shop`, for the
   * shop's staff to resume once it trades: left with scope `owner` they
   * would come back on sale at a later hold's release). The shop is written
   * even with no hold, so a hold being written by a sync that read the owner
   * before it became ACTIVE conflicts with this one.
   */
  private async releaseOwnerHold(
    shop: OwnerHoldShop,
    at: Date,
    session: ClientSession,
  ): Promise<ShopHoldSync> {
    await this.establishmentsService.establishmentModel
      .updateOne(
        { _id: shop._id },
        { $unset: { ownerHold: '' }, $inc: { saleRevision: 1 } },
        { session, timestamps: false },
      )
      .exec();
    if (!shop.ownerHold) {
      return { _id: shop._id, action: 'none', offersChanged: 0 };
    }
    if (shop.ordersPause) {
      const joined = await this.handOwnerPausesToShop(shop._id, at, session, shop.ordersPause.by);
      return { _id: shop._id, action: 'released', offersChanged: joined };
    }
    if (tradingRefusal({ ...shop, ownerHold: null }, at) !== null) {
      const handed = await this.handOwnerPausesToShop(shop._id, at, session);
      return { _id: shop._id, action: 'released', offersChanged: handed };
    }
    const resumed = await this.resumeShopOffers(shop._id, at, session, 'owner');
    return { _id: shop._id, action: 'released', offersChanged: resumed };
  }

  /**
   * The owner's account as `ownerLetsShopTrade` reads it, from the users
   * collection on this connection (the user model belongs to another
   * module); null when there is none.
   */
  private async ownerStandingOf(
    ownerId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<OwnerStanding | null> {
    const owner = await this.offerModel.db
      .collection<OwnerStanding & { _id: Types.ObjectId }>('users')
      .findOne(
        { _id: ownerId },
        { projection: OWNER_STANDING_PROJECTION, ...(session ? { session } : {}) },
      );
    return owner;
  }

  /**
   * The shop `establishmentId` as a path that puts an offer on sale judges
   * it: its stored hold first brought in line with its owner read now
   * (`settleOwnerHold`), then read again if that wrote it.
   *
   * @throws NotFoundException ESTABLISHMENT_NOT_FOUND
   */
  private async storeForSale(establishmentId: string): Promise<EstablishmentDocument> {
    const store = await this.establishmentsService.findById(establishmentId);
    if (!(await this.settleOwnerHold(store))) {
      return store;
    }
    const settled = await this.establishmentsService.findById(establishmentId);
    return settled;
  }

  /** Purges every cached discovery list, after a write that changed which offers are on sale. */
  async forgetDiscoveryLists(): Promise<void> {
    await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);
  }

  /**
   * An administrator's reservation (`PATCH /offers/:id/reserve`): the bags
   * leave the stock as an order's do, so the status follows them by the
   * same rule (`writeWithStockSync`): the last bags sell the offer out.
   */
  async reserveQuantity(
    id: string,
    quantity: number,
  ): Promise<{ offer: OfferDocument; reservedQuantity: number; soldQuantity: number }> {
    if (quantity <= 0) {
      throw new BadRequestException(appError('QUANTITY_ABOVE_ZERO'));
    }

    const now = new Date();

    // Atomic update: ensure enough quantity + offer still active + not expired
    const written = await this.writeWithStockSync(async session => {
      const offer = await this.offerModel
        .findOneAndUpdate(
          {
            _id: new Types.ObjectId(id),
            status: OfferStatus.ACTIVE,
            isActive: true,
            availableUntil: { $gt: now }, // 🔹 expiry check
            $expr: {
              $gte: [
                {
                  $subtract: ['$totalQuantity', { $add: ['$reservedQuantity', '$soldQuantity'] }],
                },
                quantity,
              ],
            },
          },
          { $inc: { reservedQuantity: quantity } },
          { new: true, runValidators: true, session },
        )
        .exec();
      return offer;
    });

    // Handle cases
    if (!written) {
      const offer = await this.offerModel.findById(id).exec();

      if (!offer) {
        throw new NotFoundException(appError('OFFER_NOT_FOUND'));
      }

      if (offer.status !== OfferStatus.ACTIVE || !offer.isActive) {
        throw new BadRequestException(appError('OFFER_NOT_ACTIVE'));
      }

      if (offer.availableUntil <= now) {
        throw new BadRequestException(appError('OFFER_EXPIRED'));
      }

      throw new BadRequestException(appError('OFFER_QUANTITY_UNAVAILABLE'));
    }
    const { offer: updatedOffer, transitions } = written;
    await this.afterStockSync(id, transitions, 'a reservation');

    return {
      offer: updatedOffer.toObject({ virtuals: true }) as OfferDocument,
      reservedQuantity: updatedOffer.reservedQuantity,
      soldQuantity: updatedOffer.soldQuantity,
    };
  }

  async confirmSale(
    id: string,
    quantity: number,
  ): Promise<{ offer: OfferDocument; reservedQuantity: number; soldQuantity: number }> {
    if (quantity <= 0) {
      throw new BadRequestException(appError('QUANTITY_ABOVE_ZERO'));
    }

    // Whatever the offer became since the bags were reserved (sold out by
    // them, paused, suspended with its orders kept, ended in their grace
    // period, hidden), they are still held and may be sold.
    const updatedOffer = await this.offerModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(id),
          reservedQuantity: { $gte: quantity },
          status: { $in: HOLDS_RESERVATIONS },
        },
        {
          $inc: {
            reservedQuantity: -quantity,
            soldQuantity: quantity,
          },
        },
        { new: true, runValidators: true },
      )
      .exec();

    if (!updatedOffer) {
      const exists = await this.offerModel.exists({ _id: id });
      if (!exists) {
        throw new NotFoundException(appError('OFFER_NOT_FOUND'));
      }
      throw new BadRequestException(appError('STOCK_RESERVATION_INVALID'));
    }

    return {
      offer: updatedOffer.toObject({ virtuals: true }) as OfferDocument,
      reservedQuantity: updatedOffer.reservedQuantity,
      soldQuantity: updatedOffer.soldQuantity,
    };
  }
  /**
   * Ends an administrator's reservation (`PATCH /offers/:id/cancel-reservation`):
   * the bags come back, so the status follows them (`writeWithStockSync`):
   * an offer the reservation sold out is on sale again.
   *
   * `reservedQuantity` also counts the bags customers' open orders hold, so
   * only what is left above them is the administrator's to release: releasing
   * an order's bags would sell them twice. The orders are read in the same
   * transaction as the write, and an order placed or ended meanwhile writes
   * the same offer, so one of the two transactions retries on the other's
   * result. Never more bags than are reserved, so the count never goes below
   * zero. QUANTITY_ABOVE_ZERO for a quantity of 0 or less (a negative one
   * would add reservations), RESERVATION_HELD_BY_ORDERS when orders hold the
   * bags asked for, STOCK_RESERVATION_INVALID when fewer are reserved.
   */
  async cancelReservation(id: string, quantity: number): Promise<OfferDocument> {
    if (quantity <= 0) {
      throw new BadRequestException(appError('QUANTITY_ABOVE_ZERO'));
    }
    let heldByOrders = 0;
    const written = await this.writeWithStockSync(async session => {
      heldByOrders = await this.bagsHeldByOpenOrders(id, session);
      const offer = await this.offerModel
        .findOneAndUpdate(
          { _id: new Types.ObjectId(id), reservedQuantity: { $gte: quantity + heldByOrders } },
          { $inc: { reservedQuantity: -quantity } },
          { new: true, session },
        )
        .exec();
      return offer;
    });

    if (!written) {
      const offer = await this.offerModel.findById(id).select('reservedQuantity').lean().exec();
      if (!offer) {
        throw new NotFoundException(appError('OFFER_NOT_FOUND'));
      }
      const reserved = offer.reservedQuantity ?? 0;
      throw new BadRequestException(
        heldByOrders > 0 && quantity <= reserved
          ? appError('RESERVATION_HELD_BY_ORDERS', {
              releasable: Math.max(reserved - heldByOrders, 0),
            })
          : appError('STOCK_RESERVATION_INVALID'),
      );
    }
    await this.afterStockSync(id, written.transitions, 'a cancelled reservation');

    return written.offer;
  }

  /**
   * The bags of this offer that customers' open orders hold
   * (`OPEN_ORDER_STATUSES`: placed and not yet fulfilled or ended), all of
   * them inside `reservedQuantity`. Read through the shop's orders
   * (`establishmentId, status` index), as `paidPriceStages` does.
   */
  private async bagsHeldByOpenOrders(id: string, session: ClientSession): Promise<number> {
    const [row] = await this.offerModel
      .aggregate<{ held: number }>([
        { $match: { _id: new Types.ObjectId(id) } },
        {
          $lookup: {
            from: 'orders',
            localField: 'establishmentId',
            foreignField: 'establishmentId',
            let: { offerId: '$_id' },
            pipeline: [
              { $match: { status: { $in: OPEN_ORDER_STATUSES } } },
              { $unwind: '$items' },
              { $match: { $expr: { $eq: ['$items.offerId', '$$offerId'] } } },
              { $group: { _id: null, held: { $sum: '$items.quantity' } } },
            ],
            as: 'open',
          },
        },
        { $project: { _id: 0, held: { $ifNull: [{ $first: '$open.held' }, 0] } } },
      ])
      .session(session)
      .exec();
    return row?.held ?? 0;
  }

  /**
   * Soft delete an offer (admin or merchant only). Never one a customer holds
   * a reservation on, an administrator included: the order would point at an
   * offer that no longer exists; nor, by the shop, today's Surprise Bag
   * before its pickup ends (`assertMayDelete`). Deleting a listing's offer
   * still in its window records the cancel (`listingEventOf`).
   */
  async remove(
    id: string,
    userId: string,
    userRole: string,
    deletionReason?: string,
    assignedEstablishmentId?: string,
  ): Promise<void> {
    const actor = viewerOf(userId, userRole, assignedEstablishmentId);
    await this.softDeleteOne(id, actor, deletionReason);
    // Purge from any cached lists — deleted offer must not reappear
    await this.purgeDiscoveryListsAfter('delete');
  }

  /**
   * `remove` without the cache purge, which the caller does (once, for the
   * admin bulk action). Soft delete: marked deleted, never removed from the
   * database. A customer may reserve between the check and this write, so
   * the write carries the check (the soft-delete query middleware adds "not
   * already deleted"); otherwise nothing is written and the caller learns
   * why. A listing's offer lets go of its day in the same transaction, so the
   * day reads as not on sale and the shop may publish it again
   * (`offers_listing_day` holds live offers only); the deletion is recorded.
   */
  private async softDeleteOne(
    id: string,
    actor: OfferViewer,
    deletionReason: string | undefined,
  ): Promise<void> {
    const offer = await this.readStatusRefs(id);
    await this.assertMayManage(offer, actor);
    this.assertMayDelete(offer);

    const now = new Date();
    const day = listingDayOf(offer);
    const effects: WriteEffects =
      day === null
        ? {}
        : {
            release: day,
            event: {
              ...day,
              type: 'deleted',
              from: String(offer.status),
              ...madeBy(actor),
              at: now,
            },
          };
    const deleted = await this.writeWithEffects(effects, async session => {
      const written = await this.offerModel
        .findOneAndUpdate(
          { _id: new Types.ObjectId(id), ...NO_RESERVATIONS },
          {
            isDeleted: true,
            deletedAt: now,
            deletedBy: actor.userId,
            deletionReason:
              deletionReason ??
              (actor.role === UserRole.ADMIN ? 'Admin deletion' : 'Merchant deletion'),
            status: OfferStatus.CANCELLED, // Mark as cancelled
            isActive: false,
          },
        )
        .session(session)
        .select('_id')
        .lean()
        .exec();
      return written;
    });
    if (!deleted) {
      throw await this.changedOfferError(id, current => {
        this.assertMayDelete(current);
      });
    }

    this.logger.log(`Offer ${id} soft deleted by user ${actor.userId} (${actor.role})`);
  }

  /**
   * The fields an offer's checks are judged on (`STATUS_REF_FIELDS`), one
   * lean read; OFFER_NOT_FOUND for an id no live offer has (the soft-delete
   * query middleware hides a deleted one).
   */
  private async readStatusRefs(id: string): Promise<OfferStatusRefs> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }
    const offer = await this.offerModel
      .findById(id)
      .select(STATUS_REF_FIELDS)
      .lean<OfferStatusRefs>()
      .exec();
    if (!offer) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }
    return offer;
  }

  /**
   * One admin action on one offer, exactly what its single route runs
   * (`toggleOfferActive`, `setManualFeatured`, `remove`), refused with the
   * same error. The cache purge is left to the caller, which purges once
   * after all its offers (`purgeDiscoveryListsAfter`): the admin bulk action.
   */
  async applyAdminOfferAction(
    offerId: string,
    action: AdminOfferAction,
    adminId: string,
    reason?: string,
  ): Promise<void> {
    const admin: OfferViewer = { userId: adminId, role: UserRole.ADMIN };
    switch (action) {
      case 'enable':
      case 'disable':
        await this.writeVisibility(offerId, action === 'enable', admin);
        return;
      case 'feature':
      case 'unfeature':
        await this.writeManualFeatured(offerId, action === 'feature', adminId, '_id');
        return;
      case 'delete':
        await this.softDeleteOne(offerId, admin, reason);
        return;
      default:
        throw new BadRequestException(
          appError('UNKNOWN_BULK_ACTION', { action: String(action as string) }),
        );
    }
  }

  /** Purges the cached discovery lists `action` changes (`DISCOVERY_LISTS_CHANGED_BY`). */
  async purgeDiscoveryListsAfter(action: AdminOfferAction): Promise<void> {
    const lists = DISCOVERY_LISTS_CHANGED_BY[action];
    if (lists.length > 0) {
      await this.invalidateDiscoveryCaches(...lists);
    }
  }
  /**
   * Get offers available for pickup TODAY
   *
   * Returns offers where the pickup window overlaps with today (00:00 - 23:59 in Africa/Tunis timezone)
   *
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (max 100)
   * @param userId - User ID for isFavorite computation (optional)
   * @param userLocation - User coordinates for distance calculation (optional)
   * @returns Paginated offers available for pickup today
   */
  async getPickupTodayOffers(
    page: number = 1,
    limit: number = 20,
    userId?: string,
    userLocation?: { latitude: number; longitude: number },
    maxDistanceMeters?: number,
    establishmentTypes?: readonly string[] | string,
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    // Normalised through the same helper the cached urgent endpoint uses, so
    // the two endpoints cannot disagree about what a filter means.
    const { types: typeFilter } = resolveEstablishmentTypeFilter(establishmentTypes);
    const typeMatch: PipelineStage[] =
      typeFilter && typeFilter.length > 0
        ? [{ $match: { 'establishmentId.type': { $in: [...typeFilter] } } }]
        : [];

    const now = new Date();
    const todayStart = TimezoneUtil.getStartOfDay(now);
    const todayEnd = TimezoneUtil.getEndOfDay(now);

    const offerQuery = {
      status: OfferStatus.ACTIVE,
      isActive: true,
      availableFrom: { $lte: todayEnd },
      availableUntil: { $gte: todayStart },
    };

    // ✅ PERFORMANCE: Single aggregation replaces find + 2 populates (3 → 1 round-trip)
    /*
     * The type lives on the looked-up establishment, so the match runs after
     * the lookup and before $skip/$limit — filtering after the page is cut
     * would return fewer than `limit` rows and shorten the carousel.
     *
     * `aggregatePage` keeps the unfiltered path on the cheap index-backed
     * `countDocuments` and collapses the filtered path into a single `$facet`
     * pass rather than repeating the join for the total.
     */
    const { offers, total } = await this.aggregatePage<OfferLean>(
      [{ $match: offerQuery }, ...this.buildEstablishmentLookup(), ...typeMatch],
      [
        ...(this.buildMerchantLookup() as PipelineStage.FacetPipelineStage[]),
        { $sort: { availableUntil: 1 as const, createdAt: -1 as const } },
        { $skip: skip },
        { $limit: safeLimit },
      ],
      () => this.offerModel.countDocuments(offerQuery),
      typeMatch.length > 0,
    );

    // Enrich with distance before DTO mapping; filter by maxDistanceMeters if provided
    if (userLocation) {
      for (const offer of offers) {
        const est = (offer as OfferLean).establishmentId as PopulatedEstRef | undefined;
        const coords = est?.address?.coordinates?.coordinates;
        if (coords && Array.isArray(coords) && coords.length === 2) {
          const [longitude, latitude] = coords;
          if (typeof longitude !== 'number' || typeof latitude !== 'number') {
            continue;
          }
          (offer as OfferLean).distance = Math.round(
            this.calculateDistance(
              userLocation.latitude,
              userLocation.longitude,
              latitude,
              longitude,
            ),
          );
        }
      }
    }

    const filteredOffers =
      userLocation && maxDistanceMeters !== undefined
        ? offers.filter(o => {
            // An offer with no coordinates has no distance and stays in the list.
            const { distance } = o as OfferLean;
            return distance === undefined || distance <= maxDistanceMeters;
          })
        : offers;

    const data = await this.mapOffersToDto(filteredOffers as OfferDocument[], userId);
    return { data, total };
  }

  /**
   * Get offers available for pickup TOMORROW
   *
   * Returns offers where the pickup window overlaps with tomorrow (00:00 - 23:59 in Africa/Tunis timezone)
   *
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (max 100)
   * @param userId - User ID for isFavorite computation (optional)
   * @param userLocation - User coordinates for distance calculation (optional)
   * @returns Paginated offers available for pickup tomorrow
   */
  async getPickupTomorrowOffers(
    page: number = 1,
    limit: number = 20,
    userId?: string,
    userLocation?: { latitude: number; longitude: number },
    maxDistanceMeters?: number,
    establishmentTypes?: readonly string[] | string,
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    // Normalised through the same helper the cached urgent endpoint uses, so
    // the two endpoints cannot disagree about what a filter means.
    const { types: typeFilter } = resolveEstablishmentTypeFilter(establishmentTypes);
    const typeMatch: PipelineStage[] =
      typeFilter && typeFilter.length > 0
        ? [{ $match: { 'establishmentId.type': { $in: [...typeFilter] } } }]
        : [];

    const now = new Date();
    const todayEnd = TimezoneUtil.getEndOfDay(now);
    const tomorrow = new Date(Date.now() + 86_400_000);
    const tomorrowStart = TimezoneUtil.getStartOfDay(tomorrow);
    const tomorrowEnd = TimezoneUtil.getEndOfDay(tomorrow);

    const offerQuery = {
      status: OfferStatus.ACTIVE,
      isActive: true,
      availableFrom: { $gt: todayEnd, $lte: tomorrowEnd },
      availableUntil: { $gte: tomorrowStart },
    };

    // ✅ PERFORMANCE: Single aggregation replaces find + 2 populates (3 → 1 round-trip)
    /*
     * The type lives on the looked-up establishment, so the match runs after
     * the lookup and before $skip/$limit — filtering after the page is cut
     * would return fewer than `limit` rows and shorten the carousel.
     *
     * `aggregatePage` keeps the unfiltered path on the cheap index-backed
     * `countDocuments` and collapses the filtered path into a single `$facet`
     * pass rather than repeating the join for the total.
     */
    const { offers, total } = await this.aggregatePage<OfferLean>(
      [{ $match: offerQuery }, ...this.buildEstablishmentLookup(), ...typeMatch],
      [
        ...(this.buildMerchantLookup() as PipelineStage.FacetPipelineStage[]),
        { $sort: { availableUntil: 1 as const, createdAt: -1 as const } },
        { $skip: skip },
        { $limit: safeLimit },
      ],
      () => this.offerModel.countDocuments(offerQuery),
      typeMatch.length > 0,
    );

    // Enrich with distance before DTO mapping; filter by maxDistanceMeters if provided
    if (userLocation) {
      for (const offer of offers) {
        const est = (offer as OfferLean).establishmentId as PopulatedEstRef | undefined;
        const coords = est?.address?.coordinates?.coordinates;
        if (coords && Array.isArray(coords) && coords.length === 2) {
          const [longitude, latitude] = coords;
          if (typeof longitude !== 'number' || typeof latitude !== 'number') {
            continue;
          }
          (offer as OfferLean).distance = Math.round(
            this.calculateDistance(
              userLocation.latitude,
              userLocation.longitude,
              latitude,
              longitude,
            ),
          );
        }
      }
    }

    const filteredOffers =
      userLocation && maxDistanceMeters !== undefined
        ? offers.filter(o => {
            // An offer with no coordinates has no distance and stays in the list.
            const { distance } = o as OfferLean;
            return distance === undefined || distance <= maxDistanceMeters;
          })
        : offers;

    const data = await this.mapOffersToDto(filteredOffers as OfferDocument[], userId);
    return { data, total };
  }

  /**
   * Get featured offers with enterprise-grade pagination
   * ⚠️ CRITICAL FIX: Added pagination to replace hardcoded limit
   *
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (max 100)
   * @returns Paginated featured offers with total count
   */
  async getFeaturedOffers(
    page: number = 1,
    limit: number = 10,
    userId?: string, // For isFavorite computation — applied after the cache, not inside it
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const safeLimit = Math.min(limit, 100);

    /*
     * Key carries no userId: the featured list is identical for everyone, so
     * one entry serves all of them. See `CachedOfferPage` for what putting the
     * userId here used to cost.
     *
     * Cached in the list's namespace, which `invalidateDiscoveryCaches`
     * invalidates after the offer writes it lists (see `getOrSetInNamespace`).
     */
    const cached = await this.cacheService.getOrSetInNamespace<CachedOfferPage>(
      FEATURED_LIST,
      `${page}:${safeLimit}`,
      async () => {
        const shared = await this.fetchFeaturedOffers(page, safeLimit);
        return shared;
      },
      OffersService.TTL_FEATURED,
    );

    const personalized = await this.personalizeOfferPage(cached, userId);
    return personalized;
  }

  private async fetchFeaturedOffers(page: number, limit: number): Promise<CachedOfferPage> {
    // ✅ ENTERPRISE: DOS protection - limit max page size
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    const now = new Date();

    // ✅ FIX: Query actual database fields, not virtual field
    // isFeatured is virtual (isFeaturedManual || isFeaturedAuto)
    // Must use $or to query the actual stored fields
    const query = {
      status: OfferStatus.ACTIVE,
      isActive: true,
      availableFrom: { $lte: now },
      availableUntil: { $gte: now },
      $or: [{ isFeaturedManual: true }, { isFeaturedAuto: true }],
    };

    // ✅ PERFORMANCE: Single aggregation replaces find + 2 populates (3 → 1 round-trip)
    const pipeline: PipelineStage[] = [
      { $match: query },
      ...this.buildEstablishmentLookup(),
      ...this.buildMerchantLookup(),
      { $sort: { createdAt: -1 as const } },
      { $skip: skip },
      { $limit: safeLimit },
    ];

    const [offers, total] = await Promise.all([
      this.offerModel.aggregate(pipeline).exec(),
      this.offerModel.countDocuments(query),
    ]);

    // Mapped without a userId: this result is shared, so `isFavorite` is left
    // unset here and applied per request by `personalizeOfferPage`.
    const data = await this.mapOffersToDto(offers as OfferDocument[]);

    return { data, total, coordinates: this.extractOfferCoordinates(offers as OfferDocument[]) };
  }
  /**
   * Get nearby offers with enterprise-grade pagination and geolocation
   * ⚠️ CRITICAL FIX: Added pagination and proper geolocation query
   *
   * @param longitude - Longitude coordinate
   * @param latitude - Latitude coordinate
   * @param maxDistance - Maximum distance in meters (default: 5000)
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (max 100)
   * @returns Paginated nearby offers with total count
   */
  async getNearbyOffers(
    longitude: number,
    latitude: number,
    maxDistance: number = 5000,
    page: number = 1,
    limit: number = 20,
    userId?: string, // NEW: For isFavorite computation
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    // ✅ ENTERPRISE: DOS protection - limit max page size
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;
    const now = new Date();

    // ✅ CRITICAL FIX: $geoNear MUST be the FIRST stage in aggregation pipeline
    // MongoDB requirement: https://docs.mongodb.com/manual/reference/operator/aggregation/geoNear/

    // Strategy: Query establishments collection first (has 2dsphere index), then lookup offers
    const basePipeline: PipelineStage[] = [
      {
        $geoNear: {
          near: {
            type: 'Point',
            coordinates: [longitude, latitude],
          },
          distanceField: 'distance',
          maxDistance,
          spherical: true,
          key: 'address.coordinates', // Geospatial index on establishments collection
          // ✅ Filter establishments
          query: {
            isActive: true,
            isDeleted: { $ne: true },
          },
        },
      },
      // ✅ Lookup active offers for these nearby establishments
      {
        $lookup: {
          from: 'offers',
          let: { establishmentId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$establishmentId', '$$establishmentId'] },
                status: OfferStatus.ACTIVE,
                isActive: true,
                availableFrom: { $lte: now },
                availableUntil: { $gte: now },
                isDeleted: { $ne: true },
              },
            },
          ],
          as: 'offers',
        },
      },
      // ✅ Unwind offers array (one document per offer)
      { $unwind: '$offers' },
      // ✅ Lookup merchant details (offer creator — may be location_manager)
      {
        $lookup: {
          from: 'users',
          localField: 'offers.merchantId',
          foreignField: '_id',
          as: 'merchant',
        },
      },
      // ✅ Lookup establishment owner (the actual merchant)
      {
        $lookup: {
          from: 'users',
          localField: 'ownerId',
          foreignField: '_id',
          pipeline: [{ $project: { profileImage: 1 } }],
          as: '_ownerData',
        },
      },
      // ✅ Restructure to have offer as root document (with establishment and distance)
      {
        $replaceRoot: {
          newRoot: {
            $mergeObjects: [
              '$offers',
              {
                establishment: {
                  _id: '$_id',
                  name: '$name',
                  address: '$address',
                  type: '$type',
                  averageRating: '$averageRating',
                  image: firstShopPhoto('$images'),
                },
                distance: '$distance',
                merchant: { $arrayElemAt: ['$merchant', 0] },
                _ownerProfileImage: { $arrayElemAt: ['$_ownerData.profileImage', 0] },
              },
            ],
          },
        },
      },
      // ✅ ENTERPRISE: Project only required fields for performance
      {
        $project: {
          title: 1,
          type: 1,
          images: 1,
          pricing: 1,
          ...PRICE_REDUCED_PROJECTION,
          totalQuantity: 1,
          soldQuantity: 1,
          reservedQuantity: 1,
          availableFrom: 1,
          availableUntil: 1,
          establishmentId: 1,
          status: 1,
          distance: 1,
          'establishment.name': 1,
          'establishment.address': 1,
          'establishment.type': 1,
          'establishment.averageRating': 1,
          'establishment.image': 1,
          'merchant.firstName': 1,
          'merchant.lastName': 1,
          'merchant.profileImage': 1,
          _ownerProfileImage: 1,
          createdAt: 1,
        },
      },
    ];

    // ⚠️ CRITICAL: Query establishments collection (not offers) since $geoNear requires 2dsphere index
    const establishmentModel = this.offerModel.db.collection('establishments');

    const [offers, totalCount] = await Promise.all([
      establishmentModel
        .aggregate<OfferLean>([
          ...basePipeline,
          { $sort: { distance: 1 } }, // Sort by distance (nearest first)
          { $skip: skip },
          { $limit: safeLimit },
        ])
        .toArray(),
      establishmentModel
        .aggregate<AggregateCountResult>([...basePipeline, { $count: 'total' }])
        .toArray(),
    ]);

    const total = totalCount[0]?.total ?? 0;

    // ✅ Map to DTOs with isFavorite field
    const data = await this.mapOffersToDto(offers as OfferDocument[], userId);

    return { data, total };
  }
  /**
   * Get expiring offers with enterprise-grade pagination
   * ⚠️ CRITICAL FIX: Added pagination to prevent loading 1000s of expiring offers
   *
   * @param hoursUntilExpiry - Hours until expiry threshold (default: 24)
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (max 100)
   * @returns Paginated expiring offers with total count
   */
  async getExpiringOffers(
    hoursUntilExpiry: number = 24,
    page: number = 1,
    limit: number = 20,
    userId?: string,
    userLocation?: { latitude: number; longitude: number },
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    const shared = await this.fetchExpiringOffers(hoursUntilExpiry, page, limit);

    const personalized = await this.personalizeOfferPage(shared, userId, userLocation);
    return personalized;
  }

  /**
   * The shared half of the expiring list — everything that does not depend on
   * who is asking or where they are.
   *
   * Location genuinely does not belong here: the pipeline selects on
   * `availableUntil` and sorts by it, so a viewer's coordinates change neither
   * which offers come back nor their order. Distance was only ever a field
   * decorated onto the results afterwards, which is why it can move out to
   * `personalizeOfferPage` and let every location share one cache entry.
   */

  /**
   * Run a paged aggregation and its total in the fewest round trips.
   *
   * **Unfiltered** keeps the original two cheap calls: the rows pipeline plus
   * `countDocuments`, which answers from an index without touching the
   * `$lookup`. That path is unchanged, so it carries no regression risk.
   *
   * **Filtered** cannot use `countDocuments`: the predicate is
   * `establishmentId.type`, which only exists after the establishment
   * `$lookup`, so a count would have to repeat the whole join. `$facet` runs
   * the shared prefix once and branches, turning two passes into one.
   *
   * @param prefix  $match + lookups + the type filter — shared by both branches
   * @param rowsTail  remaining stages that produce the page (sort/skip/limit)
   * @param countUnfiltered  the cheap index-backed count, used only when the
   *                         type filter is absent
   */
  private async aggregatePage<T>(
    prefix: PipelineStage[],
    rowsTail: PipelineStage.FacetPipelineStage[],
    countUnfiltered: () => Promise<number>,
    isFiltered: boolean,
  ): Promise<{ offers: T[]; total: number }> {
    if (!isFiltered) {
      const [offers, total] = await Promise.all([
        this.offerModel.aggregate([...prefix, ...rowsTail]).exec(),
        countUnfiltered(),
      ]);
      return { offers: offers as T[], total };
    }

    const [faceted] = await this.offerModel
      .aggregate<{
        rows: T[];
        total: { n: number }[];
      }>([...prefix, { $facet: { rows: rowsTail, total: [{ $count: 'n' }] } }])
      .exec();

    return { offers: faceted?.rows ?? [], total: faceted?.total[0]?.n ?? 0 };
  }

  private async fetchExpiringOffers(
    hoursUntilExpiry: number,
    page: number,
    limit: number,
    establishmentTypes?: readonly EstablishmentType[],
  ): Promise<CachedOfferPage> {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    const now = new Date();
    const expiryTime = new Date(now.getTime() + hoursUntilExpiry * 60 * 60 * 1000);

    // Visible offers only, like the featured list: a hidden one is not on
    // show, and hiding or showing one purges both (DISCOVERY_LISTS_CHANGED_BY).
    const query = {
      status: OfferStatus.ACTIVE,
      isActive: true,
      availableUntil: { $lte: expiryTime, $gte: now },
    };

    /*
     * The establishment type lives on the looked-up document, so the filter has
     * to run AFTER buildEstablishmentLookup and BEFORE $skip/$limit —
     * filtering after the page is cut would return fewer than `limit` rows and
     * silently shorten the carousel.
     */
    const typeMatch: PipelineStage[] =
      establishmentTypes && establishmentTypes.length > 0
        ? [{ $match: { 'establishmentId.type': { $in: [...establishmentTypes] } } }]
        : [];

    const { offers, total } = await this.aggregatePage<OfferDocument>(
      [{ $match: query }, ...this.buildEstablishmentLookup(), ...typeMatch],
      [
        ...(this.buildMerchantLookup(true) as PipelineStage.FacetPipelineStage[]),
        { $sort: { availableUntil: 1 as const } },
        { $skip: skip },
        { $limit: safeLimit },
      ],
      () => this.offerModel.countDocuments(query),
      typeMatch.length > 0,
    );

    const data = await this.mapOffersToDto(offers as OfferDocument[]);

    return { data, total, coordinates: this.extractOfferCoordinates(offers as OfferDocument[]) };
  }

  /**
   * Get urgent offers (public-facing wrapper for expiring offers)
   *
   * @description Returns active offers expiring within a specified time window.
   * Designed for "Urgent Deals" sections that need to show offers based on
   * actual time remaining, not manual/auto featuring flags.
   *
   * Differences from getExpiringOffers:
   * - Public endpoint (no auth required)
   * - Default: 1 hour (vs 24 hours for admin expiring endpoint)
   * - Includes merchant profileImage for card display
   *
   * @param hoursUntilExpiry - Hours until expiry threshold (default: 1, kept within 1-24)
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (kept within 1-100)
   * @returns Paginated urgent offers with total count, sorted by soonest expiring first
   */
  async getUrgentOffers(
    hoursUntilExpiry: number = 1,
    page: number = 1,
    limit: number = 10,
    userId?: string,
    userLocation?: { latitude: number; longitude: number },
    establishmentTypes?: readonly string[] | string,
  ): Promise<{ data: OfferCardDto[]; total: number }> {
    // Bounded before either reaches the key: see `urgent-window.util.ts`.
    const window = urgentWindowOf(hoursUntilExpiry, limit);

    /*
     * Normalised once, used for BOTH the key and the query. Deriving them
     * separately is how a request for bakeries ends up served from the cafe
     * page — see `establishment-type-filter.util.ts`.
     */
    const { types: typeFilter, cacheSegment } = resolveEstablishmentTypeFilter(establishmentTypes);

    /*
     * Every caller now shares this entry, including the location-aware ones.
     *
     * The previous version returned early whenever `userLocation` was set,
     * "because location-based results vary per user" — but they do not: the
     * pipeline neither filters nor sorts on location (see
     * `fetchExpiringOffers`), so only the decorated `distance` differed. Since
     * that is the main path the mobile app takes, the hottest discovery query
     * in the product was running uncached on every request.
     *
     * Cached in the list's namespace, which `invalidateDiscoveryCaches`
     * invalidates after the offer writes it lists, filtered pages included.
     */
    const cached = await this.cacheService.getOrSetInNamespace<CachedOfferPage>(
      URGENT_LIST,
      `${window.hoursUntilExpiry}:${page}:${window.limit}${cacheSegment}`,
      async () => {
        const shared = await this.fetchExpiringOffers(
          window.hoursUntilExpiry,
          page,
          window.limit,
          typeFilter,
        );
        return shared;
      },
      OffersService.TTL_URGENT,
    );

    const personalized = await this.personalizeOfferPage(cached, userId, userLocation);
    return personalized;
  }

  /**
   * Get personalized recommended offers for user (MVP)
   *
   * Business Logic:
   * 1. Priority 1: Offers from user's favorited establishments
   * 2. Priority 2: Offers in user's favorited categories
   * 3. Fallback: Featured offers (if no favorites exist)
   *
   * Hard Filters (CRITICAL):
   * - availableQuantity > 0 (not sold out)
   * - availableUntil >= now (not expired, pickup window valid)
   * - isActive = true, status = ACTIVE
   *
   * Ranking (Better than simple discount):
   * - Priority: favorited establishment (1) > favorited category (2)
   * - Discount percentage DESC (highest first)
   * - Expiry ASC (urgent offers first - expiring soon show up)
   * - CreatedAt DESC (tie-breaker)
   *
   * Security:
   * - Uses stable categoryId/slug matching (not itemName - prevents drift/casing issues)
   * - De-duplicates offers matching both establishment + category
   *
   * @param userId - User ID for personalization
   * @param limit - Maximum offers to return (default: 20, max: 100)
   * @returns Recommended offers array
   */
  async getRecommendedOffers(userId: string, limit: number = 20): Promise<OfferCardDto[]> {
    // ✅ ENTERPRISE: DOS protection - limit max page size
    const safeLimit = Math.min(limit, 100);

    // Step 1: Fetch establishment/category signals AND offer IDs in parallel (single round-trip).
    // Both query the favorites collection — running them concurrently halves the DB wait time.
    const [favoriteSignals, favoriteOfferIds] = await Promise.all([
      this.getUserFavoriteSignals(userId),
      this.getUserFavoriteOfferIds(userId),
    ]);
    const favoritedEstablishments = favoriteSignals.establishmentIds;
    const favoritedCategories = favoriteSignals.categories;
    const prefetchedFavoriteSet = new Set(favoriteOfferIds);

    // Step 2: Fallback - If no favorites, return featured offers
    if (favoritedEstablishments.length === 0 && favoritedCategories.length === 0) {
      this.logger.log(
        `User ${userId} has no favorites, returning featured offers`,
        'OffersService',
      );
      const result = await this.getFeaturedOffers(1, safeLimit, userId);
      return result.data;
    }

    const now = new Date();

    // Step 3: Build aggregation pipeline with hard filters and smart ranking
    const pipeline: PipelineStage[] = [
      // ✅ HARD FILTERS (CRITICAL)
      {
        $match: {
          status: OfferStatus.ACTIVE,
          isActive: true,
          availableUntil: { $gte: now }, // Not expired, pickup window valid
          availableFrom: { $lte: now }, // Already started
          $or: [
            { establishmentId: { $in: favoritedEstablishments } }, // From fav establishments
            { categories: { $in: favoritedCategories } }, // From fav categories
          ],
        },
      },
      // ✅ Calculate available quantity and filter sold out
      {
        $addFields: {
          availableQuantity: {
            $subtract: ['$totalQuantity', { $add: ['$reservedQuantity', '$soldQuantity'] }],
          },
        },
      },
      {
        $match: {
          availableQuantity: { $gt: 0 }, // ✅ HARD FILTER: Not sold out
        },
      },
      // ✅ Add priority field for ranking
      {
        $addFields: {
          priority: {
            $cond: {
              if: { $in: ['$establishmentId', favoritedEstablishments] },
              then: 1, // Priority 1: Favorited establishment
              else: 2, // Priority 2: Favorited category only
            },
          },
          // Calculate urgency (ms until expiry) for sorting
          urgencyScore: {
            $subtract: ['$availableUntil', now],
          },
        },
      },
      // ✅ BETTER RANKING: Priority → Discount → Urgency → CreatedAt
      {
        $sort: {
          priority: 1, // Favorited establishments first
          'pricing.discountPercentage': -1, // Highest discount
          urgencyScore: 1, // Expiring soon (ASC - smaller values = more urgent)
          createdAt: -1, // Newest (tie-breaker)
        },
      },
      // ✅ Populate establishment details
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'establishment',
        },
      },
      { $unwind: { path: '$establishment', preserveNullAndEmptyArrays: true } },
      // ✅ Populate merchant details (offer creator — may be location_manager)
      {
        $lookup: {
          from: 'users',
          localField: 'merchantId',
          foreignField: '_id',
          as: 'merchant',
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      // ✅ Lookup establishment owner (the actual merchant)
      {
        $lookup: {
          from: 'users',
          localField: 'establishment.ownerId',
          foreignField: '_id',
          pipeline: [{ $project: { profileImage: 1 } }],
          as: '_ownerData',
        },
      },
      // ✅ ENTERPRISE: Project only required fields for performance
      {
        $project: {
          title: 1,
          description: 1,
          type: 1,
          images: 1,
          pricing: 1,
          ...PRICE_REDUCED_PROJECTION,
          totalQuantity: 1,
          soldQuantity: 1,
          reservedQuantity: 1,
          availableQuantity: 1,
          availableFrom: 1,
          availableUntil: 1,
          establishmentId: 1,
          merchantId: 1,
          categories: 1,
          tags: 1,
          status: 1,
          pickupTimeSlots: 1,
          viewCount: 1,
          favoriteCount: 1,
          isFeaturedManual: 1,
          isFeaturedAuto: 1,
          createdAt: 1,
          // Establishment details
          'establishment.name': 1,
          'establishment.address': 1,
          'establishment.type': 1,
          'establishment.averageRating': 1,
          'establishment.image': firstShopPhoto('$establishment.images'),
          // Owner (actual merchant) profile image
          _ownerProfileImage: { $arrayElemAt: ['$_ownerData.profileImage', 0] },
          // Merchant details (offer creator)
          'merchant.profileImage': 1,
          // Internal fields for debugging (optional)
          priority: 1,
          urgencyScore: 1,
        },
      },
      { $limit: safeLimit },
    ];

    const offers = await this.offerModel.aggregate(pipeline).exec();

    this.logger.log(
      `Recommended ${offers.length} offers for user ${userId} ` +
        `(${favoritedEstablishments.length} fav establishments, ${favoritedCategories.length} fav categories)`,
      'OffersService',
    );

    // ✅ Map to DTOs — pass pre-fetched favorite set to skip a second DB hit
    return this.mapOffersToDto(offers as OfferDocument[], userId, prefetchedFavoriteSet);
  }

  // =========================================================================
  // REUSABLE $lookup PIPELINE BUILDERS (replaces .populate() — 1 round-trip)
  // =========================================================================

  /**
   * Build $lookup stages for establishment population.
   * Overwrites the `establishmentId` ObjectId with the populated object
   * (identical shape to Mongoose `.populate()`).
   *
   * @param includeContact - Include phoneNumber and email in projection
   * @returns PipelineStage[] to spread into an aggregation pipeline
   */
  private buildEstablishmentLookup(includeContact = false): PipelineStage[] {
    const fields: Record<string, 1> = {
      _id: 1,
      name: 1,
      address: 1,
      type: 1,
      averageRating: 1,
      profileImage: 1,
      image: 1,
    };
    if (includeContact) {
      fields['phoneNumber'] = 1;
      fields['email'] = 1;
    }

    return [
      {
        $lookup: {
          from: 'establishments',
          let: { refId: '$establishmentId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
            {
              $lookup: {
                from: 'users',
                localField: 'ownerId',
                foreignField: '_id',
                pipeline: [{ $project: { profileImage: 1 } }],
                as: '_ownerData',
              },
            },
            {
              $addFields: {
                profileImage: { $arrayElemAt: ['$images', 0] },
                // The shop's own photo for the card and the offer page (DESIGN.md §13.18).
                image: firstShopPhoto('$images'),
                _ownerProfileImage: { $arrayElemAt: ['$_ownerData.profileImage', 0] },
              },
            },
            { $project: { ...fields, _ownerProfileImage: 1 } },
          ],
          as: '_establishmentDoc',
        },
      },
      { $unwind: { path: '$_establishmentDoc', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          establishmentId: '$_establishmentDoc',
          _ownerProfileImage: '$_establishmentDoc._ownerProfileImage',
        },
      },
      { $project: { _establishmentDoc: 0 } },
    ];
  }

  /**
   * Build $lookup stages for merchant (user) population.
   * Overwrites the `merchantId` ObjectId with the populated object
   * (identical shape to Mongoose `.populate()`).
   *
   * @param includeContact - Include email and phoneNumber in projection
   * @returns PipelineStage[] to spread into an aggregation pipeline
   */
  private buildMerchantLookup(includeContact = false): PipelineStage[] {
    const fields: Record<string, 1> = {
      _id: 1,
      firstName: 1,
      lastName: 1,
      profileImage: 1,
    };
    if (includeContact) {
      fields['email'] = 1;
      fields['phoneNumber'] = 1;
    }

    return [
      {
        $lookup: {
          from: 'users',
          let: { refId: '$merchantId' },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$refId'] } } }, { $project: fields }],
          as: '_merchantDoc',
        },
      },
      { $unwind: { path: '$_merchantDoc', preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          merchantId: '$_merchantDoc',
          _merchantProfileImage: '$_merchantDoc.profileImage',
        },
      },
      { $project: { _merchantDoc: 0 } },
    ];
  }

  /**
   * The gate of every route that puts an existing offer on sale (`update`
   * with a status, `updateStatus`, `reactivateOffer`), so the three cannot
   * drift. A merchant or location manager needs the store to be theirs,
   * approved and trading (`validateEstablishmentOwnership`). An administrator
   * bypasses ownership and approval, but not a stopped store
   * (`assertStoreTrading`) nor a shop held for its owner's account, read now
   * (`storeForSale`, `assertNoOwnerHold`): an admin cannot put a suspended or lapsed store's
   * offer back on sale either, nor one in a shop that paused its orders
   * (`assertShopNotPaused`). Nobody publishes in a shop whose publishing an
   * administrator stopped today (`assertPublishingNotStopped`), an
   * administrator included: lifting the stop is explicit.
   *
   * @returns the store, for the listing owner's streak; null for an
   *          administrator, whose publication is not the merchant's
   */
  private async publishGate(
    offer: OfferRefs,
    actor: OfferViewer,
  ): Promise<EstablishmentDocument | null> {
    const establishmentId = this.establishmentIdOf(offer);
    if (actor.role === UserRole.ADMIN) {
      const store = await this.storeForSale(establishmentId);
      assertStoreTrading(store);
      assertNoOwnerHold(store);
      assertShopNotPaused(store);
      assertPublishingNotStopped(store);
      return null;
    }
    const establishment = await this.validateEstablishmentOwnership(
      establishmentId,
      actor.userId,
      actor.role,
      actor.assignedEstablishmentId,
    );
    assertPublishingNotStopped(establishment);
    return establishment;
  }

  /**
   * Validates that the merchant owns the establishment AND that it is approved.
   * Used when the merchant activates an existing offer.
   *
   * @throws NotFoundException  - establishment does not exist
   * @throws ForbiddenException - merchant does not own it, or it is not ACTIVE
   */
  private async validateEstablishmentOwnership(
    establishmentId: string,
    merchantId: string,
    userRole?: string,
    assignedEstablishmentId?: string,
  ): Promise<EstablishmentDocument> {
    const found = await this.establishmentsService.findById(establishmentId);

    if (userRole === UserRole.LOCATION_MANAGER) {
      if (!assignedEstablishmentId || found._id.toString() !== assignedEstablishmentId) {
        throw new ForbiddenException(appError('OFFER_NOT_YOURS'));
      }
    } else if (found.ownerId.toString() !== merchantId) {
      throw new ForbiddenException(appError('OFFER_NOT_YOURS'));
    }

    // Its owner hold as the owner's account says now (`settleOwnerHold`),
    // once the caller is known to be the shop's.
    const establishment = (await this.settleOwnerHold(found))
      ? await this.establishmentsService.findById(establishmentId)
      : found;

    // Shared with `update()`'s publish branch - see publish-gate.util.ts for
    // why the decision lives outside this method.
    assertCanPublish(establishment);

    return establishment;
  }

  /**
   * Validates ownership only — does NOT check establishment approval status.
   * Used when creating a draft offer so unapproved merchants can still prepare offers.
   *
   * @throws NotFoundException  - establishment does not exist
   * @throws ForbiddenException - merchant does not own the establishment
   */
  private async validateEstablishmentOwnerOnly(
    establishmentId: string,
    merchantId: string,
    userRole?: string,
    assignedEstablishmentId?: string,
  ): Promise<EstablishmentDocument> {
    const establishment = await this.establishmentsService.findById(establishmentId);

    if (userRole === UserRole.LOCATION_MANAGER) {
      if (!assignedEstablishmentId || establishment._id.toString() !== assignedEstablishmentId) {
        throw new ForbiddenException(appError('OFFER_NOT_YOURS'));
      }
    } else if (establishment.ownerId.toString() !== merchantId) {
      throw new ForbiddenException(appError('OFFER_NOT_YOURS'));
    }

    // A stopped store prepares nothing: an admin-suspended store's drafts
    // could not be published, and backend rule 13 gates every path. After a
    // trial or paid period ends the merchant still logs in and manages
    // existing offers, but creates none until the subscription runs again;
    // read from the clock, as the scan may not have flipped the status yet.
    // PENDING stays allowed (a merchant waiting on approval prepares
    // listings), and so does a shop held for its owner's account
    // (`Establishment.ownerHold`): only selling stops, and a draft goes on
    // sale through the publish gate, which refuses it while the hold lasts.
    assertStoreTrading(establishment);

    return establishment;
  }

  /**
   * Calculates discount percentage from prices and enforces business rules
   * ✅ SECURITY: Backend-calculated, user has no control over discount percentage
   * ✅ BUSINESS: Enforces 40-90% discount range for food waste reduction legitimacy
   * ✅ SECURITY: System-enforces TND currency
   */
  private validatePickupTimeSlots(slots: OfferPickupTimeSlot[]): void {
    if (slots?.length === 0) {
      throw new BadRequestException(appError('OFFER_SLOT_REQUIRED'));
    }

    for (const slot of slots) {
      const { start, end } = pickupMinutes(slot.startTime, slot.endTime);
      if (start >= end) {
        throw new BadRequestException(appError('OFFER_SLOT_ORDER'));
      }

      if (slot.maxOrders !== null && slot.maxOrders !== undefined && slot.maxOrders < 1) {
        throw new BadRequestException(appError('OFFER_SLOT_CAPACITY'));
      }
    }
  }

  /**
   * Validates that total pickup slot capacity doesn't exceed available quantity
   * Prevents overbooking scenarios where sum(maxOrders) > totalQuantity
   */
  private validatePickupSlotsAgainstQuantity(
    slots: OfferPickupTimeSlot[],
    totalQuantity: number,
  ): void {
    // Only validate when at least one slot has a limit set
    const slotsWithLimits = slots.filter(
      slot => slot.maxOrders !== null && slot.maxOrders !== undefined,
    );
    if (slotsWithLimits.length === 0) {
      return;
    }

    const totalSlotCapacity = slotsWithLimits.reduce((sum, slot) => sum + (slot.maxOrders ?? 0), 0);

    if (totalSlotCapacity > totalQuantity) {
      throw new BadRequestException(
        appError('OFFER_SLOT_CAPACITY_EXCEEDED', {
          capacity: totalSlotCapacity,
          quantity: totalQuantity,
        }),
      );
    }
  }

  // =========================================================================
  // OFFER LIFECYCLE: Reactivate & Toggle
  // =========================================================================

  /**
   * Reactivate an expired/cancelled/sold_out offer with new dates
   * Resets quantities, sets new availability window, and transitions to ACTIVE
   *
   * Business Rules:
   * - Only the owning merchant (or admin) can reactivate
   * - Offer must be in EXPIRED, CANCELLED, or SOLD_OUT status, with no
   *   reservation left (see `assertMayReactivate`)
   * - New dates must be valid (future, from < until)
   * - Pickup time slots are re-validated
   * - Quantities reset: reservedQuantity=0, soldQuantity=0
   * - Written only to the offer as it was judged (same status, still no
   *   reservation); otherwise nothing is written and the caller learns why
   *
   * @param offerId - Offer ID to reactivate
   * @param dto - New dates, pickup slots, and optional quantity
   * @param userId - Requesting user ID
   * @param userRole - Requesting user role
   * @returns Reactivated offer document
   */
  async reactivateOffer(
    offerId: string,
    dto: ReactivateOfferDto,
    userId: string,
    userRole: string,
    assignedEstablishmentId?: string,
  ): Promise<OfferDocument> {
    const offer = await this.loadOffer(offerId);
    const actor = viewerOf(userId, userRole, assignedEstablishmentId);
    await this.assertMayManage(offer, actor);
    // A new window would keep the day its listing made it for; the listing
    // puts the next day on sale. Nothing writes `listingId` after creation.
    if (offer.listingId) {
      throw new BadRequestException(appError('OFFER_FROM_DAILY_BAG'));
    }

    // Establishment guard: merchants and location managers need an approved
    // store of theirs; everyone, an administrator included, a trading one.
    const publishingShop = await this.publishGate(offer, actor);

    // Status guard: only an offer the status machine marks reactivatable
    // (expired, cancelled, sold out, or active past its window: judged, so
    // not refused until the expiry job runs), with no reservation left.
    this.assertMayReactivate(offer, actor);
    // The status it is reactivated from, for the publication: an ACTIVE offer
    // past its window is over, so a new window is a new publication.
    const from = this.judgedStatusOf(offer);

    // Validate new dates
    const timezone = dto.timezone ?? 'Africa/Tunis';
    const availableFrom = TimezoneUtil.toUTC(dto.availableFrom, timezone);
    const availableUntil = TimezoneUtil.toUTC(dto.availableUntil, timezone);

    // 2-minute grace period — consistent with create() for "Right Now" reactivations.
    if (availableFrom < new Date(Date.now() - 2 * 60 * 1000)) {
      throw new BadRequestException(appError('OFFER_START_IN_PAST'));
    }
    if (availableUntil <= availableFrom) {
      throw new BadRequestException(appError('OFFER_END_BEFORE_START'));
    }

    // Validate pickup time slots
    this.validatePickupTimeSlots(dto.pickupTimeSlots);
    const totalQuantity = dto.totalQuantity ?? offer.totalQuantity;
    this.validatePickupSlotsAgainstQuantity(dto.pickupTimeSlots, totalQuantity);

    // Reset pickup slot counters
    const cleanSlots = dto.pickupTimeSlots.map(slot => ({
      startTime: slot.startTime,
      endTime: slot.endTime,
      maxOrders: slot.maxOrders,
      currentOrders: 0,
    }));

    const pricing = dto.pricing ? validatedOfferPricing(dto.pricing) : undefined;

    // Reset the counts and set the new window, only on the offer as it was
    // judged: a customer reserving, or a concurrent reactivation putting it
    // back on sale (and a customer reserving that), would otherwise be wiped.
    const reactivated = {
      status: OfferStatus.ACTIVE,
      availableFrom,
      availableUntil,
      pickupTimeSlots: cleanSlots,
      totalQuantity,
      reservedQuantity: 0,
      soldQuantity: 0,
      // Publishing: `publishedAt`, and visible (`isActive`).
      ...this.statusWriteFields(from, OfferStatus.ACTIVE),
      lastModifiedBy: new Types.ObjectId(userId),
      isPickupToday: dto.isPickupToday ?? false,
      isPickupTomorrow: dto.isPickupTomorrow ?? false,
      // Clear expiration metadata
      expiredAt: null,
      // Clear auto-featuring (will be re-evaluated by cron)
      isFeaturedAuto: false,
      ...(pricing && { pricing }),
    };
    // A reactivation of an offer that ended by time or stock is a comeback,
    // stamped in this same guarded write.
    const now = new Date();
    const comeback = comebackReasonOf(offer, afterWrite(offer, reactivated), now);
    // Guarded on the stored status: the expiry job marking it meanwhile is a
    // change, answered as one. A publication, so it claims the shop: a pause
    // or an administrator's cancel landing since the gate refuses it.
    const claim = this.saleClaimOf(offer, true, now);
    const updated = await this.writeWithEffects({ claim }, async session => {
      const written = await this.offerModel
        .findOneAndUpdate(
          { _id: new Types.ObjectId(offerId), status: offer.status, ...NO_RESERVATIONS },
          withComebackStamp(reactivated, comeback, now),
          { new: true },
        )
        .session(session)
        .select('_id')
        .lean()
        .exec();
      return written;
    });

    if (!updated) {
      throw await this.changedOfferError(offerId, current => {
        this.assertMayReactivate(current, actor);
      });
    }

    this.logger.log(
      `Offer ${offerId} reactivated by ${userRole} ${userId} ` +
        `(${availableFrom.toISOString()} → ${availableUntil.toISOString()}, qty: ${totalQuantity})`,
      'OffersService',
    );

    await this.afterStatusChange(from, OfferStatus.ACTIVE, this.listingOwnerOf(publishingShop));

    return this.loadOffer(offerId);
  }

  /**
   * Toggle offer visibility (enable/disable)
   * Merchants can temporarily hide their offer without changing its status
   *
   * Business Rules:
   * - Only the owning merchant (or admin) can toggle
   * - Offer must be in ACTIVE or DRAFT status to disable
   * - Disabling sets isActive=false (hidden from public queries)
   * - Enabling sets isActive=true (visible again)
   * - Does NOT affect status field (remains ACTIVE/DRAFT)
   * - Offers with active reservations cannot be disabled
   * - Written only to the offer as it was judged (same status, same
   *   visibility, and no reservation when hiding); otherwise nothing is
   *   written and the caller learns why
   *
   * @param offerId - Offer ID to toggle
   * @param enable - true to enable, false to disable
   * @param userId - Requesting user ID
   * @param userRole - Requesting user role
   * @returns Updated offer document
   */
  async toggleOfferActive(
    offerId: string,
    enable: boolean,
    userId: string,
    userRole: string,
    assignedEstablishmentId?: string,
  ): Promise<OfferDocument> {
    await this.writeVisibility(
      offerId,
      enable,
      viewerOf(userId, userRole, assignedEstablishmentId),
    );
    await this.purgeDiscoveryListsAfter(enable ? 'enable' : 'disable');
    return this.loadOffer(offerId);
  }

  /**
   * `toggleOfferActive` without reading the offer back or the cache purge,
   * for the admin bulk action too (it purges once per call).
   */
  private async writeVisibility(
    offerId: string,
    enable: boolean,
    actor: OfferViewer,
  ): Promise<void> {
    const offer = await this.readStatusRefs(offerId);
    await this.assertMayManage(offer, actor);
    this.assertMayToggle(offer, enable);

    // A customer may reserve, or the offer change, between the check and the
    // write, so the write carries the check.
    const updated = await this.offerModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(offerId),
          status: offer.status,
          isActive: enable ? { $ne: true } : true,
          ...(enable ? {} : NO_RESERVATIONS),
        },
        {
          $set: {
            isActive: enable,
            lastModifiedBy: new Types.ObjectId(actor.userId),
            // When disabling, remove from auto-featuring
            ...(!enable && { isFeaturedAuto: false }),
          },
        },
      )
      .select('_id')
      .lean()
      .exec();

    if (!updated) {
      throw await this.changedOfferError(offerId, current => {
        this.assertMayToggle(current, enable);
      });
    }

    this.logger.log(
      `Offer ${offerId} ${enable ? 'enabled' : 'disabled'} by ${actor.role} ${actor.userId}`,
      'OffersService',
    );
  }

  /**
   * Ends every offer whose window has passed with bags left unsold: EXPIRED,
   * stamped `expiredAt`.
   *
   * - ACTIVE: always (it had bags on sale, or would be SOLD_OUT).
   * - SOLD_OUT with fewer bags committed than its total: a merchant marked it
   *   sold out with bags left. Left SOLD_OUT, sell-out analytics (pricing
   *   suggestions' sold-out price and best day / hour) counted it as a
   *   sell-out, and the high-expiry alert never saw it.
   * - SOLD_OUT with every bag reserved or sold: it did sell out, and stays
   *   SOLD_OUT, the outcome those readers count. If a reservation then ends
   *   unsold, the stock sync reopens it (ACTIVE) and the next run ends it here.
   *
   * - PAUSED: a pause never stops the window. With bags left it is EXPIRED;
   *   with every bag reserved or sold it did sell out, and ends SOLD_OUT,
   *   the outcome an ACTIVE offer selling its last bag would have had (the
   *   stock sync never moves a paused offer, so it is judged here).
   *
   * Each document is matched and written in one step, so a reservation
   * ending meanwhile is judged on the counts as they are.
   *
   * @returns how many offers this run ended (expired or sold out)
   */
  async updateExpiredOffers(): Promise<number> {
    const now = new Date();
    const bagsLeft = { $expr: { $gt: ['$totalQuantity', COMMITTED_BAGS] } };
    const expired = await this.offerModel.updateMany(
      {
        availableUntil: { $lt: now },
        $or: [
          { status: OfferStatus.ACTIVE },
          { status: OfferStatus.SOLD_OUT, ...bagsLeft },
          { status: OfferStatus.PAUSED, ...bagsLeft },
        ],
      },
      {
        status: OfferStatus.EXPIRED,
        expiredAt: now,
      },
    );
    const soldOut = await this.offerModel.updateMany(
      {
        availableUntil: { $lt: now },
        status: OfferStatus.PAUSED,
        $expr: { $lte: ['$totalQuantity', COMMITTED_BAGS] },
      },
      { status: OfferStatus.SOLD_OUT },
    );
    return expired.modifiedCount + soldOut.modifiedCount;
  }

  // =========================================================================
  // FEATURING MANAGEMENT
  // =========================================================================

  /**
   * Set manual featuring status (ADMIN ONLY)
   * This method should ONLY be called by admin users through controller
   *
   * @param offerId - Offer ID to update
   * @param isFeatured - Featured status
   * @param userId - Admin user ID performing the action
   * @returns Updated offer document
   */
  async setManualFeatured(
    offerId: string,
    isFeatured: boolean,
    userId?: string,
  ): Promise<OfferDocument> {
    const offer = await this.writeManualFeatured(offerId, isFeatured, userId);
    // Invalidate featured cache — featured list changed
    await this.purgeDiscoveryListsAfter(isFeatured ? 'feature' : 'unfeature');
    return offer;
  }

  /**
   * `setManualFeatured` without the cache purge, for the admin bulk action
   * too. Any live offer, in any status; OFFER_NOT_FOUND for a deleted one
   * (the soft-delete query middleware never matches it). `fields` limits
   * what the updated offer is read back with, for a caller that discards it.
   */
  private async writeManualFeatured(
    offerId: string,
    isFeatured: boolean,
    userId: string | undefined,
    fields?: string,
  ): Promise<OfferDocument> {
    const updateData: {
      isFeaturedManual: boolean;
      featuredAt?: Date | null;
      featuredBy?: Types.ObjectId | null;
    } = {
      isFeaturedManual: isFeatured,
    };

    // Set featured timestamp and user when featuring
    if (isFeatured) {
      updateData.featuredAt = new Date();
      if (userId) {
        updateData.featuredBy = new Types.ObjectId(userId);
      }
    } else {
      // Clear featured metadata when unfeaturing
      updateData.featuredAt = null;
      updateData.featuredBy = null;
    }

    const offer = await this.offerModel
      .findByIdAndUpdate(offerId, updateData, {
        new: true,
        ...(fields ? { projection: fields } : {}),
      })
      .exec();

    if (!offer) {
      throw new NotFoundException(appError('OFFER_NOT_FOUND'));
    }

    this.logger.log(
      `Offer ${offerId} manually ${isFeatured ? 'featured' : 'unfeatured'} by admin ${userId ?? 'unknown'}`,
      'OffersService',
    );

    return offer;
  }

  /**
   * Legacy method for backward compatibility
   * @deprecated Use setManualFeatured instead
   */
  async setFeatured(offerId: string, isFeatured: boolean): Promise<OfferDocument> {
    const result = await this.setManualFeatured(offerId, isFeatured);
    return result;
  }

  /**
   * Auto-feature eligible offers based on urgency criteria
   * Business Rules:
   * - Offer must have existed for >= 2 hours (configurable)
   * - Offer must have <= 1.5 hours remaining (configurable)
   * - Offer must be ACTIVE status
   * - Offer must have available quantity > 0
   *
   * @returns Number of offers auto-featured
   */
  async autoFeatureEligibleOffers(): Promise<number> {
    if (!AUTO_FEATURE_ENABLED) {
      return 0;
    }

    const now = new Date();
    const existenceCutoff = new Date(now.getTime() - MIN_EXISTENCE_MS);
    const urgencyDeadline = new Date(now.getTime() + URGENCY_THRESHOLD_MS);

    // Find offers eligible for auto-featuring
    const eligibleOffers = await this.offerModel
      .find({
        status: OfferStatus.ACTIVE,
        createdAt: { $lte: existenceCutoff }, // Existed for at least MIN_EXISTENCE_HOURS
        availableUntil: {
          $gte: now, // Not expired
          $lte: urgencyDeadline, // Within urgency window
        },
        isFeaturedAuto: false, // Not already auto-featured
      })
      .select('_id totalQuantity reservedQuantity soldQuantity')
      .exec();

    // Filter out sold-out offers (must check virtual field)
    const offersToFeature = eligibleOffers.filter(offer => {
      const availableQuantity = offer.totalQuantity - offer.reservedQuantity - offer.soldQuantity;
      return availableQuantity > 0;
    });

    if (offersToFeature.length === 0) {
      return 0;
    }

    // Bulk update to auto-feature
    const offerIds = offersToFeature.map(o => o._id);
    const result = await this.offerModel
      .updateMany(
        { _id: { $in: offerIds } },
        {
          isFeaturedAuto: true,
          featuredAt: now,
        },
      )
      .exec();

    this.logger.log(
      `Auto-featured ${result.modifiedCount} offers (existed >= ${MIN_EXISTENCE_HOURS}h, <= ${URGENCY_THRESHOLD_HOURS}h remaining)`,
      'OffersService',
    );

    return result.modifiedCount;
  }

  /**
   * Auto-unfeature offers that no longer meet urgency criteria
   * Offers are unfeatured if:
   * - Status is not ACTIVE
   * - Offer has expired
   * - Offer is no longer urgent (> 1.5 hours remaining)
   * - Offer is sold out
   *
   * Note: Does NOT unfeature manually featured offers (isFeaturedManual = true)
   *
   * @returns Number of offers auto-unfeatured
   */
  async autoUnfeatureIneligibleOffers(): Promise<number> {
    if (!AUTO_FEATURE_ENABLED) {
      return 0;
    }

    const now = new Date();
    const urgencyDeadline = new Date(now.getTime() + URGENCY_THRESHOLD_MS);

    // Find auto-featured offers that are no longer eligible
    // Conditions for unfeaturing:
    // 1. Status is not ACTIVE, OR
    // 2. Expired (availableUntil <= now), OR
    // 3. No longer urgent (availableUntil > urgencyDeadline)
    const result = await this.offerModel
      .updateMany(
        {
          isFeaturedAuto: true,
          isFeaturedManual: false, // Don't touch manually featured offers
          $or: [
            { status: { $ne: OfferStatus.ACTIVE } },
            { availableUntil: { $lte: now } }, // Expired
            { availableUntil: { $gt: urgencyDeadline } }, // No longer urgent
          ],
        },
        {
          isFeaturedAuto: false,
        },
      )
      .exec();

    if (result.modifiedCount > 0) {
      this.logger.log(
        `Auto-unfeatured ${result.modifiedCount} offers (no longer urgent)`,
        'OffersService',
      );
    }

    return result.modifiedCount;
  }

  // =========================================================================
  // CRON JOBS
  // =========================================================================

  /**
   * Cron job: Auto-feature/unfeature offers based on urgency
   * Runs every 5 minutes (configurable via AUTO_FEATURE_CRON_SCHEDULE)
   */
  @Cron(AUTO_FEATURE_CRON_SCHEDULE)
  async handleAutoFeaturing(): Promise<void> {
    if (!AUTO_FEATURE_ENABLED) {
      return;
    }

    await this.cronLock.runExclusive(
      CronLockName.OFFER_AUTO_FEATURE,
      CronLockTtl.STANDARD,
      async () => {
        await this.runAutoFeaturing();
      },
    );
  }

  private async runAutoFeaturing(): Promise<void> {
    try {
      const startTime = Date.now();

      // Auto-feature eligible offers
      const featured = await this.autoFeatureEligibleOffers();

      // Auto-unfeature ineligible offers
      const unfeatured = await this.autoUnfeatureIneligibleOffers();

      const duration = Date.now() - startTime;

      if (featured > 0 || unfeatured > 0) {
        this.logger.log(
          `Auto-featuring completed in ${duration}ms: ${featured} featured, ${unfeatured} unfeatured`,
          'OffersService',
        );
      }
    } catch (error) {
      this.logger.error(
        'Error in auto-featuring cron job',
        error instanceof Error ? error.stack : String(error),
        'OffersService',
      );
    }
  }

  /**
   * Cron job: Update expired offers
   * Runs every 5 minutes
   */
  @Cron(CronSchedule.OFFER_EXPIRY)
  async handleUpdateExpired(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.OFFER_EXPIRY, CronLockTtl.STANDARD, async () => {
      const updated = await this.updateExpiredOffers();
      if (updated > 0) {
        this.logger.log(`Expired offers updated: ${updated}`, 'OffersService');
      }
    });
  }

  // =========================================================================
  // ADMIN ESTABLISHMENT EVENT HANDLERS
  // =========================================================================

  /**
   * Deactivate all offers for an establishment (triggered by admin suspension)
   * Used when admin suspends an establishment account
   *
   * @param establishmentId - Establishment ID whose offers should be deactivated
   * @param reason - Reason for deactivation (e.g., "Establishment suspended by admin")
   * @returns Number of offers deactivated
   */
  async deactivateEstablishmentOffers(establishmentId: string, reason: string): Promise<number> {
    try {
      // ACTIVE and SOLD_OUT: a SOLD_OUT offer left alone goes back to ACTIVE
      // (`syncSoldOutStatus`) as soon as the store's cancelled orders release
      // their bags. SUSPENDED is never reopened by a stock move. And what the
      // owner hold paused (scope `owner`): on sale but for the hold, so the
      // stop withdraws it like those on sale; left PAUSED, the hold's release
      // would hand it to the shop, whose Resume would put back on sale an
      // offer the stop withdrew. A pause of the shop's own (scope `shop` or
      // `offer`) is its decision and stays: the shop's Resume is refused
      // while the store cannot trade (`assertApprovedAndTrading`).
      const live = {
        establishmentId: new Types.ObjectId(establishmentId),
        $or: [
          { status: { $in: [OfferStatus.ACTIVE, OfferStatus.SOLD_OUT] } },
          { status: OfferStatus.PAUSED, 'pause.scope': 'owner' },
        ],
      };
      const activeOffers = await this.offerModel.find(live).select('_id title').lean();

      if (activeOffers.length === 0) {
        this.logger.debug(
          `No active offers to deactivate for establishment ${establishmentId}`,
          'OffersService',
        );
        return 0;
      }

      // Update offers to suspended status
      const result = await this.offerModel.updateMany(live, {
        $set: {
          status: OfferStatus.SUSPENDED,
          deactivationReason: reason,
          deactivatedAt: new Date(),
          deactivatedBy: 'system',
          // Remove auto-featuring flags when deactivated
          isFeaturedAuto: false,
          isFeaturedManual: false,
        },
      });

      this.logger.log(
        `Deactivated ${result.modifiedCount} active offers for establishment ${establishmentId}. Reason: ${reason}`,
        'OffersService',
      );

      // Log each deactivated offer for audit trail
      for (const offer of activeOffers) {
        this.logger.warn(
          `Offer ${offer._id.toString()} "${offer.title}" deactivated due to establishment suspension`,
          'OffersService.EstablishmentSuspension',
        );
      }

      // The cached discovery lists hold visible offers only.
      await this.invalidateDiscoveryCaches(...EVERY_DISCOVERY_LIST);

      return result.modifiedCount;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Failed to deactivate offers for establishment ${establishmentId}: ${errorMessage}`,
        error instanceof Error ? error.stack : String(error),
        'OffersService',
      );
      throw error;
    }
  }

  // ── Smart Pricing Suggestions ─────────────────────────────────────────────

  /** Rolling window every pricing statistic is computed over. */
  private static readonly PRICING_WINDOW_DAYS = 60;

  /**
   * Minimum number of concluded offers before behavioural advice (fill rate,
   * discount depth, best day, best hour) is worth showing. Below this, one
   * lucky Tuesday reads as a pattern.
   */
  private static readonly PRICING_MIN_SAMPLE = 3;

  /**
   * Minimum distinct peer merchants before an average describes anyone other
   * than the merchant looking at it. Below this we widen the peer set, and if
   * it is still empty we suppress the comparison instead of faking one.
   */
  private static readonly PRICING_MIN_PEERS = 3;

  /** Aggregation timezone — day/hour buckets must be local, not UTC. */
  private static readonly PRICING_TIMEZONE = 'Africa/Tunis';

  /** Offers that were published and are no longer collecting orders. */
  private static readonly PRICING_CONCLUDED_STATUSES = [OfferStatus.SOLD_OUT, OfferStatus.EXPIRED];

  /** Every published offer, whether or not it has finished running. */
  private static readonly PRICING_PUBLISHED_STATUSES = [
    OfferStatus.ACTIVE,
    OfferStatus.SOLD_OUT,
    OfferStatus.EXPIRED,
  ];

  private static roundToTenth(value: number): number {
    return Math.round(value * 10) / 10;
  }

  /**
   * Pricing suggestions for the points the caller works on: a merchant's own
   * history across their establishments; a location manager's, their
   * assigned point only, compared with the peers of that point (the owner's
   * other points are the same merchant, so never peers). A manager with no
   * assignment is refused; one whose point is gone gets its 404.
   */
  async pricingSuggestionsFor(actor: OfferViewer): Promise<PricingSuggestions> {
    if (actor.role !== UserRole.LOCATION_MANAGER) {
      const own = await this.getPricingSuggestions(actor.userId);
      return own;
    }
    const scope = await resolveEstablishmentScope(
      this.establishmentsService.establishmentModel,
      actor,
    );
    const [assigned] = scope ?? [];
    if (assigned === undefined) {
      throw new ForbiddenException(appError('ESTABLISHMENT_NOT_YOURS'));
    }
    const establishment = await this.establishmentsService.findById(assigned);
    const forPoint = await this.getPricingSuggestions(String(establishment.ownerId), establishment);
    return forPoint;
  }

  async getPricingSuggestions(
    merchantId: string,
    establishment?: PricingEstablishment,
  ): Promise<PricingSuggestions> {
    const merchantOid = new Types.ObjectId(merchantId);

    const [merchantStats, zoneStats] = await Promise.all([
      this.getMerchantPricingStats(merchantOid, establishment?._id),
      this.getZonePricingStats(merchantOid, establishment),
    ]);

    const insights = this.buildPricingInsights(merchantStats, zoneStats);

    return {
      merchantStats: {
        avgDiscountedPrice: OffersService.roundToTenth(merchantStats.avgDiscountedPrice),
        avgOriginalPrice: OffersService.roundToTenth(merchantStats.avgOriginalPrice),
        avgDiscountPercent: Math.round(merchantStats.avgDiscountPercent),
        fillRate: Math.round(merchantStats.fillRate),
        totalOffers: merchantStats.totalOffers,
        totalSold: merchantStats.totalSold,
        bestDayOfWeek: merchantStats.bestDayOfWeek,
        bestHour: merchantStats.bestHour,
      },
      zoneStats: {
        avgDiscountedPrice: OffersService.roundToTenth(zoneStats.avgDiscountedPrice),
        avgFillRate: Math.round(zoneStats.avgFillRate),
        totalMerchants: zoneStats.totalMerchants,
        scope: zoneStats.scope,
      },
      insights,
      suggestedPriceRange: this.buildSuggestedRange(merchantStats, zoneStats),
      sample: {
        windowDays: OffersService.PRICING_WINDOW_DAYS,
        merchantOffers: merchantStats.totalOffers,
        merchantSoldOutOffers: merchantStats.soldOutOffers,
        peerMerchants: zoneStats.totalMerchants,
      },
    };
  }

  /**
   * Turns the two stat sets into advice keys. Emits no prose: each insight is
   * a key plus numeric params, rendered by the client in the merchant's locale.
   *
   * Every rule is gated on having enough evidence to support it — advice drawn
   * from a single offer is noise dressed up as insight.
   */
  private buildPricingInsights(
    merchantStats: MerchantPricingStats,
    zoneStats: ZonePricingStats,
  ): PricingInsight[] {
    const insights: PricingInsight[] = [];

    const hasPeers = zoneStats.scope !== 'none' && zoneStats.avgDiscountedPrice > 0;
    const hasConcludedSample = merchantStats.concludedOffers >= OffersService.PRICING_MIN_SAMPLE;
    const hasSoldOutSample = merchantStats.soldOutOffers >= OffersService.PRICING_MIN_SAMPLE;

    if (hasPeers && merchantStats.avgDiscountedPrice > 0) {
      const diffPercent = Math.round(
        ((merchantStats.avgDiscountedPrice - zoneStats.avgDiscountedPrice) /
          zoneStats.avgDiscountedPrice) *
          100,
      );

      const priceParams = {
        yourPrice: OffersService.roundToTenth(merchantStats.avgDiscountedPrice),
        zonePrice: OffersService.roundToTenth(zoneStats.avgDiscountedPrice),
      };

      if (diffPercent > 15) {
        insights.push({
          type: 'price_above_zone',
          impact: 'high',
          params: { ...priceParams, diffPercent },
        });
      } else if (diffPercent < -20) {
        insights.push({
          type: 'price_below_zone',
          impact: 'medium',
          params: { ...priceParams, diffPercent: Math.abs(diffPercent) },
        });
      }
    }

    if (hasConcludedSample && merchantStats.fillRate < 50) {
      insights.push({
        type: 'low_fill_rate',
        impact: 'high',
        params: { fillRate: Math.round(merchantStats.fillRate) },
      });
    }

    if (hasConcludedSample && merchantStats.avgDiscountPercent < 45) {
      insights.push({
        type: 'low_discount',
        impact: 'medium',
        params: { discountPercent: Math.round(merchantStats.avgDiscountPercent) },
      });
    }

    if (hasSoldOutSample && merchantStats.bestDayOfWeek !== null) {
      insights.push({
        type: 'best_day',
        impact: 'medium',
        params: { day: merchantStats.bestDayOfWeek },
      });
    }

    if (hasSoldOutSample && merchantStats.bestHour !== null) {
      insights.push({
        type: 'best_hour',
        impact: 'medium',
        params: { hour: merchantStats.bestHour },
      });
    }

    return insights;
  }

  /**
   * A merchant's own sold-out prices are direct evidence of what their own
   * customers will pay. The peer average is only a proxy, used until that
   * evidence exists — and skipped entirely when there are no peers either,
   * rather than inventing a range out of nothing.
   */
  private buildSuggestedRange(
    merchantStats: MerchantPricingStats,
    zoneStats: ZonePricingStats,
  ): PricingSuggestions['suggestedPriceRange'] {
    const build = (anchor: number, lowerBound: number, basis: PricingRangeBasis) => {
      const min = OffersService.roundToTenth(Math.max(1, anchor * lowerBound));
      const max = OffersService.roundToTenth(anchor * 1.1);
      // The floor can overtake the ceiling on very cheap anchors: a 0.5 TND
      // average floors to 1 while the ceiling lands at 0.6.
      return { min, max: Math.max(min, max), currency: Currency.TND, basis };
    };

    if (
      merchantStats.soldOutOffers >= OffersService.PRICING_MIN_SAMPLE &&
      merchantStats.avgSoldOutPrice > 0
    ) {
      return build(merchantStats.avgSoldOutPrice, 0.9, 'own_history');
    }

    if (zoneStats.scope !== 'none' && zoneStats.avgDiscountedPrice > 0) {
      return build(zoneStats.avgDiscountedPrice, 0.85, 'zone');
    }

    return null;
  }

  private static pricingWindowStart(): Date {
    return new Date(Date.now() - OffersService.PRICING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  }

  private async getMerchantPricingStats(
    merchantOid: Types.ObjectId,
    establishmentOid?: Types.ObjectId,
  ): Promise<MerchantPricingStats> {
    const since = OffersService.pricingWindowStart();

    // One round-trip: $facet runs every branch over the same matched set.
    const pipeline: PipelineStage[] = [
      {
        $match: {
          // One point: every offer of that point, whoever created it.
          ...(establishmentOid
            ? { establishmentId: establishmentOid }
            : { merchantId: merchantOid }),
          createdAt: { $gte: since },
          status: { $in: OffersService.PRICING_PUBLISHED_STATUSES },
        },
      },
      // What a bag cost its buyers: a dynamic offer's last level is not it.
      ...paidPriceStages(),
      {
        $facet: {
          // Price stats span every published offer, each at what its buyers paid (`paidPrice`).
          pricing: [
            {
              $group: {
                _id: null,
                avgDiscountedPrice: { $avg: '$paidPrice' },
                avgOriginalPrice: { $avg: '$pricing.originalPrice' },
                avgDiscountPercent: { $avg: '$paidDiscountPercent' },
                totalOffers: { $sum: 1 },
                totalSold: { $sum: '$soldQuantity' },
              },
            },
          ],
          // Fill rate spans concluded offers only. An offer that is still
          // running has not had its chance yet, and counting it drags the rate
          // down for a reason the merchant cannot act on.
          fill: [
            { $match: { status: { $in: OffersService.PRICING_CONCLUDED_STATUSES } } },
            {
              $group: {
                _id: null,
                totalQuantity: { $sum: '$totalQuantity' },
                soldQuantity: { $sum: '$soldQuantity' },
                offers: { $sum: 1 },
              },
            },
          ],
          soldOut: [
            { $match: { status: OfferStatus.SOLD_OUT } },
            {
              $group: {
                _id: null,
                avgSoldOutPrice: { $avg: '$paidPrice' },
                offers: { $sum: 1 },
              },
            },
          ],
          byDay: [
            { $match: { status: OfferStatus.SOLD_OUT } },
            {
              $group: {
                _id: {
                  $dayOfWeek: {
                    date: '$createdAt',
                    timezone: OffersService.PRICING_TIMEZONE,
                  },
                },
                sold: { $sum: '$soldQuantity' },
              },
            },
            { $match: { sold: { $gt: 0 } } },
            { $sort: { sold: -1, _id: 1 } },
            { $limit: 1 },
          ],
          byHour: [
            { $match: { status: OfferStatus.SOLD_OUT } },
            {
              $group: {
                _id: {
                  $hour: {
                    // publishedAt is optional on the schema; older offers carry
                    // only createdAt, and dropping them would bias the result.
                    date: { $ifNull: ['$publishedAt', '$createdAt'] },
                    timezone: OffersService.PRICING_TIMEZONE,
                  },
                },
                sold: { $sum: '$soldQuantity' },
              },
            },
            { $match: { sold: { $gt: 0 } } },
            { $sort: { sold: -1, _id: 1 } },
            { $limit: 1 },
          ],
        },
      },
    ];

    const [facet] = (await this.offerModel.aggregate(pipeline).exec()) as Array<{
      pricing: Array<{
        avgDiscountedPrice: number | null;
        avgOriginalPrice: number | null;
        avgDiscountPercent: number | null;
        totalOffers: number;
        totalSold: number;
      }>;
      fill: Array<{ totalQuantity: number; soldQuantity: number; offers: number }>;
      soldOut: Array<{ avgSoldOutPrice: number | null; offers: number }>;
      byDay: Array<{ _id: number; sold: number }>;
      byHour: Array<{ _id: number; sold: number }>;
    }>;

    const pricing = facet?.pricing[0];
    const fill = facet?.fill[0];
    const soldOut = facet?.soldOut[0];
    const bestDay = facet?.byDay[0];
    const bestHour = facet?.byHour[0];

    return {
      avgDiscountedPrice: pricing?.avgDiscountedPrice ?? 0,
      avgOriginalPrice: pricing?.avgOriginalPrice ?? 0,
      avgDiscountPercent: pricing?.avgDiscountPercent ?? 0,
      avgSoldOutPrice: soldOut?.avgSoldOutPrice ?? 0,
      fillRate: fill && fill.totalQuantity > 0 ? (fill.soldQuantity / fill.totalQuantity) * 100 : 0,
      totalOffers: pricing?.totalOffers ?? 0,
      totalSold: pricing?.totalSold ?? 0,
      concludedOffers: fill?.offers ?? 0,
      soldOutOffers: soldOut?.offers ?? 0,
      // MongoDB $dayOfWeek is 1=Sunday; the client's day table is 0-indexed.
      bestDayOfWeek: bestDay ? bestDay._id - 1 : null,
      bestHour: bestHour?._id ?? null,
    };
  }

  /**
   * Builds the peer population the merchant is compared against.
   *
   * Two things the previous version got wrong and this one does not: the
   * merchant's own offers sat inside their own "zone average" (so a merchant
   * alone in their city was compared against themselves), and a pastry shop was
   * averaged together with restaurants and supermarkets. We narrow to the same
   * establishment type first, widen to the whole city only when that peer set
   * is too thin to mean anything, and report which of the two happened so the
   * UI can say so instead of presenting a number with no provenance.
   */
  private async getZonePricingStats(
    merchantOid: Types.ObjectId,
    point?: PricingEstablishment,
  ): Promise<ZonePricingStats> {
    const establishment =
      point ??
      (await this.establishmentsService.findByOwnerId(merchantOid.toString()))?.establishments?.[0];
    const city = establishment?.address?.city;
    const type = establishment?.type;

    // Without a city there is no local population to compare against, and a
    // platform-wide average across every city is not something the merchant can
    // act on.
    if (!city) {
      return { avgDiscountedPrice: 0, avgFillRate: 0, totalMerchants: 0, scope: 'none' };
    }

    const categoryScoped = type
      ? await this.aggregateZoneStats(merchantOid, city, type)
      : { avgDiscountedPrice: 0, avgFillRate: 0, totalMerchants: 0 };

    if (categoryScoped.totalMerchants >= OffersService.PRICING_MIN_PEERS) {
      return { ...categoryScoped, scope: 'category_city' };
    }

    const cityScoped = await this.aggregateZoneStats(merchantOid, city, null);

    if (cityScoped.totalMerchants > 0) {
      return { ...cityScoped, scope: 'city' };
    }

    return { avgDiscountedPrice: 0, avgFillRate: 0, totalMerchants: 0, scope: 'none' };
  }

  private async aggregateZoneStats(
    merchantOid: Types.ObjectId,
    city: string,
    type: EstablishmentType | null,
  ): Promise<Omit<ZonePricingStats, 'scope'>> {
    const since = OffersService.pricingWindowStart();

    // The owner's other points are the owner, not peers: matched by the point's
    // owner, so an offer a location manager created before offers were stored
    // under the owner (merchantId = the manager) stays out too.
    const establishmentMatch: Record<string, unknown> = {
      'est.address.city': city,
      'est.ownerId': { $ne: merchantOid },
    };
    if (type) {
      establishmentMatch['est.type'] = type;
    }

    const pipeline: PipelineStage[] = [
      {
        $match: {
          // Excluding the merchant's own offers is what makes this a comparison
          // rather than a mirror.
          merchantId: { $ne: merchantOid },
          createdAt: { $gte: since },
          status: { $in: OffersService.PRICING_PUBLISHED_STATUSES },
        },
      },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'est',
          pipeline: [{ $project: { 'address.city': 1, type: 1, ownerId: 1 } }],
        },
      },
      { $unwind: { path: '$est', preserveNullAndEmptyArrays: false } },
      { $match: establishmentMatch },
      // What a bag cost its buyers: a dynamic offer's last level is not it.
      ...paidPriceStages(),
      {
        $group: {
          _id: null,
          avgDiscountedPrice: { $avg: '$paidPrice' },
          // Mirrors the merchant-side definition: concluded offers only.
          concludedQuantity: {
            $sum: {
              $cond: [
                { $in: ['$status', OffersService.PRICING_CONCLUDED_STATUSES] },
                '$totalQuantity',
                0,
              ],
            },
          },
          concludedSold: {
            $sum: {
              $cond: [
                { $in: ['$status', OffersService.PRICING_CONCLUDED_STATUSES] },
                '$soldQuantity',
                0,
              ],
            },
          },
          // A company counts once, however many of its points or managers posted.
          merchants: { $addToSet: '$est.ownerId' },
        },
      },
      {
        $project: {
          avgDiscountedPrice: 1,
          avgFillRate: {
            $cond: [
              { $gt: ['$concludedQuantity', 0] },
              { $multiply: [{ $divide: ['$concludedSold', '$concludedQuantity'] }, 100] },
              0,
            ],
          },
          totalMerchants: { $size: '$merchants' },
        },
      },
    ];

    const [zone] = (await this.offerModel.aggregate(pipeline).exec()) as Array<{
      avgDiscountedPrice: number | null;
      avgFillRate: number;
      totalMerchants: number;
    }>;

    return {
      avgDiscountedPrice: zone?.avgDiscountedPrice ?? 0,
      avgFillRate: zone?.avgFillRate ?? 0,
      totalMerchants: zone?.totalMerchants ?? 0,
    };
  }
}
