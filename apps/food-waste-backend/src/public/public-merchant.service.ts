import {
  OfferStatus,
  PUBLIC_STORE_CACHE_SECONDS,
  UserStatus,
  isPublicSlug,
  type DonationGoalCategory,
  GOAL_SEQUENCE,
} from '@foodwaste/shared';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { appError } from '../common/errors';
import { CacheService } from '../common/services/cache.service';
import { publicNameOf } from '../common/utils/public-name.util';
import { TimezoneUtil } from '../common/utils/timezone.util';
import {
  GOAL_BENEFICIARY,
  type GoalBeneficiary,
} from '../donations/constants/goal-sequence.constant';
import {
  Establishment,
  type EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import {
  publicMerchantCacheKey,
  publicMerchantListCacheKey,
} from '../establishments/utils/establishment-cache-key.util';
import type { SalesScope } from '../merchant-sales/merchant-sales.scope';
import { Offer, type OfferDocument } from '../offers/schemas/offer.schema';
import { Review, ReviewStatus, type ReviewDocument } from '../reviews/schemas/review.schema';
import type { FundLedgerResponse } from '../sustainability/dto/sustainability.dto';
import { FundLedgerService } from '../sustainability/services/fund-ledger.service';
import { SustainabilityService } from '../sustainability/services/sustainability.service';
import type {
  PublicFundItemDto,
  PublicMerchantFundDto,
  PublicMerchantListDto,
  PublicMerchantProfileDto,
  PublicTestimonialDto,
} from './dto/public-merchant-profile.dto';
import {
  CUSTOMERS_SERVED_PUBLIC_FLOOR,
  PUBLIC_MERCHANT_IMAGE_LIMIT,
  PUBLIC_MERCHANT_LIST_LIMIT,
  TESTIMONIAL_LIMIT,
  TESTIMONIAL_MIN_RATING,
} from './public-merchant.constants';
import { publicPageState, type PublicPageInput } from './public-merchant-visibility.util';

/** The store fields the page reads; nothing else leaves the database. */
interface StoreRow extends PublicPageInput {
  _id: Types.ObjectId;
  ownerId?: Types.ObjectId;
  name: string;
  description?: string;
  type: string;
  address?: { city?: string };
  images?: string[];
  averageRating?: number;
  totalReviews?: number;
  publicSlug: string;
  foundingPartnerAt?: Date | null;
  verifiedAt?: Date | null;
  createdAt?: Date;
}

/** What `publicPageState` reads, plus the address. */
const VISIBILITY_FIELDS =
  'publicSlug status isActive isDeleted subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop ownerHold';

const STORE_FIELDS = `ownerId name description type address.city images averageRating totalReviews foundingPartnerAt verifiedAt createdAt ${VISIBILITY_FIELDS}`;

interface TestimonialRow {
  overallRating: number;
  tags?: string[];
  comment?: string | null;
  createdAt: Date;
  reviewer: { firstName?: unknown; lastName?: unknown };
}

/**
 * A store's public impact page (`GET /public/merchants/:slug`). Composes the
 * calculations the merchant's own pages use and adds none (owner,
 * 2026-11-23): impact from `SustainabilityService` (each order's recorded
 * `items.impact`) and the customers its food reached, each once
 * (`getCustomersServed`, the same orders), the fund from `FundLedgerService`
 * (the store's attributed donations). Read only.
 */
@Injectable()
export class PublicMerchantService {
  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Review.name) private readonly reviewModel: Model<ReviewDocument>,
    private readonly sustainability: SustainabilityService,
    private readonly fundLedger: FundLedgerService,
    private readonly cache: CacheService,
  ) {}

  /** The page, or 404 for an unknown address or a store that has no public page. */
  async profile(slug: string): Promise<PublicMerchantProfileDto> {
    if (!isPublicSlug(slug)) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    const key = publicMerchantCacheKey(slug);
    const cached = await this.cache.get<PublicMerchantProfileDto>(key);
    if (cached) {
      return cached;
    }
    // Only a page is stored: `getOrSet` would store the null of a hidden or
    // unknown store too, a key per probed address for the whole TTL.
    const page = await this.build(slug);
    if (!page) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }
    await this.cache.set(key, page, PUBLIC_STORE_CACHE_SECONDS);
    return page;
  }

  /**
   * The address of every page that shows (`publicPageState` not hidden), for
   * the website's sitemap. Every store with an address is read and the page's
   * own rule decides, so it lists no store the page would hide. Cached: a store
   * hidden since can stay listed until the cache ends, and then drops out.
   */
  async list(): Promise<PublicMerchantListDto> {
    const key = publicMerchantListCacheKey();
    const cached = await this.cache.get<PublicMerchantListDto>(key);
    if (cached) {
      return cached;
    }
    const now = new Date();
    const stores = await this.establishmentModel
      .find({ publicSlug: { $type: 'string' }, isDeleted: { $ne: true } })
      .select(VISIBILITY_FIELDS)
      .sort({ publicSlug: 1 })
      .lean<Array<PublicPageInput & { publicSlug: string }>>()
      .exec();
    const slugs = stores
      .filter(store => publicPageState(store, now) !== 'hidden')
      .slice(0, PUBLIC_MERCHANT_LIST_LIMIT)
      .map(store => store.publicSlug);
    const list: PublicMerchantListDto = { slugs };
    await this.cache.set(key, list, PUBLIC_STORE_CACHE_SECONDS);
    return list;
  }

  private async build(slug: string): Promise<PublicMerchantProfileDto | null> {
    const store = await this.establishmentModel
      .findOne({ publicSlug: slug })
      .select(STORE_FIELDS)
      .lean<StoreRow | null>()
      .exec();
    const now = new Date();
    const state = store ? publicPageState(store, now) : 'hidden';
    if (!store || state === 'hidden') {
      return null;
    }

    const scope: SalesScope = {
      kind: 'establishments',
      establishmentIds: [store._id.toHexString()],
    };
    const trading = state === 'trading';
    const [impact, tier, customers, ledger, liveOffers, testimonials] = await Promise.all([
      this.sustainability.getImpact(scope),
      this.sustainability.getEsgTier(scope),
      this.sustainability.getCustomersServed(scope),
      store.ownerId
        ? this.fundLedger.getFundLedger(store.ownerId.toHexString(), store._id.toHexString())
        : null,
      trading ? this.countLiveOffers(store._id, now) : 0,
      this.testimonials(store._id),
    ]);

    const fund = fundOf(ledger);
    const customersServed = customers >= CUSTOMERS_SERVED_PUBLIC_FLOOR ? customers : null;
    const page: PublicMerchantProfileDto = {
      slug: store.publicSlug,
      name: store.name,
      description: store.description ?? '',
      type: store.type,
      city: store.address?.city?.trim() || null,
      images: (store.images ?? []).slice(0, PUBLIC_MERCHANT_IMAGE_LIMIT),
      rating:
        (store.totalReviews ?? 0) > 0 && typeof store.averageRating === 'number'
          ? { average: Math.round(store.averageRating * 10) / 10, count: store.totalReviews ?? 0 }
          : null,
      tier: tier.currentTier,
      // Never null: every stored store has a createdAt (timestamps).
      partnerSince: TimezoneUtil.getCalendarMonth(store.verifiedAt ?? store.createdAt ?? now) ?? '',
      foundingPartner: store.foundingPartnerAt !== null && store.foundingPartnerAt !== undefined,
      trading,
      liveOffers,
      customersServed,
      // Below the floor it would give the customer count away by subtraction.
      peopleHelped: customersServed === null ? null : customersServed + fund.totalItems,
      impact: {
        bagsSaved: impact.bagsSaved,
        mealsRecovered: impact.meals,
        foodKg: impact.foodKg,
        co2Kg: impact.co2Kg,
        waterLitres: impact.waterLitres,
        treeYears: impact.treeYears,
      },
      fund,
      testimonials,
    };
    return page;
  }

  /** On sale now: active, switched on, not past its end, with a unit left. */
  private async countLiveOffers(establishmentId: Types.ObjectId, now: Date): Promise<number> {
    const count = await this.offerModel
      .countDocuments({
        establishmentId,
        status: OfferStatus.ACTIVE,
        isActive: true,
        isDeleted: { $ne: true },
        availableUntil: { $gt: now },
        $expr: {
          $gt: [
            { $subtract: ['$totalQuantity', { $add: ['$reservedQuantity', '$soldQuantity'] }] },
            0,
          ],
        },
      })
      .exec();
    return count;
  }

  /**
   * Up to 3 highlights: `APPROVED` only (selected on, never "not rejected"),
   * 3 stars or more, by an active account. Verified purchases first, then
   * those with words, then the best rated, then the newest. The honest
   * average and count stay on the page beside them.
   */
  private async testimonials(establishmentId: Types.ObjectId): Promise<PublicTestimonialDto[]> {
    const rows = await this.reviewModel
      .aggregate<TestimonialRow>([
        {
          $match: {
            establishmentId,
            status: ReviewStatus.APPROVED,
            overallRating: { $gte: TESTIMONIAL_MIN_RATING },
          },
        },
        {
          $addFields: {
            hasWords: { $gt: [{ $strLenCP: { $ifNull: ['$comment', ''] } }, 0] },
          },
        },
        { $sort: { isVerifiedPurchase: -1, hasWords: -1, overallRating: -1, createdAt: -1 } },
        // No limit before the author check: any number of the best-ranked
        // reviews may be by accounts no longer active. One store's reviews,
        // each looked up by `_id`, and the page is cached.
        {
          $lookup: {
            from: 'users',
            localField: 'reviewerId',
            foreignField: '_id',
            as: 'reviewer',
            pipeline: [
              { $match: { status: UserStatus.ACTIVE } },
              { $project: { _id: 0, firstName: 1, lastName: 1 } },
            ],
          },
        },
        { $unwind: '$reviewer' },
        { $limit: TESTIMONIAL_LIMIT },
        { $project: { _id: 0, overallRating: 1, tags: 1, comment: 1, createdAt: 1, reviewer: 1 } },
      ])
      .exec();
    return rows.map(row => ({
      name: publicNameOf(row.reviewer.firstName, row.reviewer.lastName),
      rating: row.overallRating,
      tags: row.tags ?? [],
      comment: row.comment?.trim() ? row.comment.trim() : null,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}

/**
 * The store's items by who they help, in the order the fund buys them, only
 * categories with an item. No TND: see `PublicMerchantProfileDto`. A ledger
 * that could not be built (a store with no owner) reads as nothing funded.
 */
function fundOf(ledger: FundLedgerResponse | null): PublicMerchantFundDto {
  const groups: Record<GoalBeneficiary, PublicFundItemDto[]> = { children: [], elderly: [] };
  for (const category of GOAL_SEQUENCE) {
    const count = ledger?.items.find(item => item.category === category)?.count ?? 0;
    if (count > 0) {
      groups[GOAL_BENEFICIARY[category as DonationGoalCategory]].push({ category, count });
    }
  }
  return { totalItems: ledger?.totalItems ?? 0, ...groups };
}
