import { DonationGoalCategory } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { CacheService } from '../common/services/cache.service';
import { GOAL_SEQUENCE } from '../donations/constants/goal-sequence.constant';
import { DonationsService } from '../donations/donations.service';
import { UserDonation, type UserDonationDocument } from '../donations/schemas/user-donation.schema';
import { Establishment } from '../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../merchant-sales/merchant-sales.service';
import type { SalesPeriod } from '../merchant-sales/merchant-sales.period';
import type { SalesScope } from '../merchant-sales/merchant-sales.scope';
import type { FundLedgerResponse } from '../sustainability/dto/sustainability.dto';
import { FundLedgerService } from '../sustainability/services/fund-ledger.service';
import { SustainabilityService } from '../sustainability/services/sustainability.service';
import type {
  MerchantWinsResponseDto,
  WinsFundItemDto,
  WinsFundMineDto,
  WinsFundSeasonDto,
  WinsMilestonesDto,
  WinsRatingDto,
} from './dto/merchant-wins-response.dto';

/** The season card is the same for every merchant; the fund moves slowly. */
const SEASON_CACHE_KEY = 'merchant-wins:season';
const SEASON_CACHE_TTL_SECONDS = 5 * 60;

interface ScopedShop {
  name?: string;
  averageRating?: number;
  totalReviews?: number;
}

interface Season extends WinsFundSeasonDto {
  /** The active category's item price, for the shop's next-item progress. */
  itemPrice: number;
}

/** Categories in the order the fund buys them, only those with an item. */
const fundedInGoalOrder = (
  counts: ReadonlyArray<{ category: DonationGoalCategory; count: number }>,
): WinsFundItemDto[] =>
  GOAL_SEQUENCE.flatMap(category => {
    const count = counts.find(c => c.category === category)?.count ?? 0;
    return count > 0 ? [{ category, count }] : [];
  });

/**
 * Composes the "My wins" page from the calculations other screens already
 * use (`.claude/work/merchant-wins-page.md`): money and bags from the
 * earnings calculation, milestones from the ESG tiers, the shop's part of
 * the fund from its ledger, the season from the fund's own figures.
 */
@Injectable()
export class MerchantWinsService {
  private readonly logger = new Logger(MerchantWinsService.name);

  constructor(
    private readonly sales: MerchantSalesService,
    private readonly sustainability: SustainabilityService,
    private readonly fundLedger: FundLedgerService,
    private readonly donations: DonationsService,
    private readonly cache: CacheService,
    @InjectModel(UserDonation.name)
    private readonly userDonationModel: Model<UserDonationDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<Establishment>,
  ) {}

  async wins(scope: SalesScope, period: SalesPeriod): Promise<MerchantWinsResponseDto> {
    const now = new Date();
    const [summary, customers, tier, shops, ledger, season] = await Promise.all([
      this.sales.summary(scope, period, now),
      this.sales.customersAndBags(scope, period, now),
      this.sustainability.getEsgTier(scope),
      this.shopsInScope(scope),
      this.ledgerFor(scope),
      this.season(),
    ]);

    const result: MerchantWinsResponseDto = {
      period,
      currency: summary.currency,
      shopName: shops.length === 1 ? (shops[0]?.name ?? null) : null,
      earned: summary.total.earned,
      shopValue: summary.total.originalValue,
      orders: summary.total.orders,
      bags: customers.bags,
      customers: {
        total: customers.total,
        firstTime: customers.firstTime,
        returning: customers.returning,
      },
      rating: ratingOf(shops),
      milestones: {
        bagsSaved: tier.bagsSaved,
        current: tier.currentTier,
        next: tier.nextTier,
        bagsToNext: tier.remaining,
        progress: tier.ringProgress,
        tiers: tier.allTiers.map(t => ({
          name: t.name,
          threshold: t.threshold,
          reached: t.reached,
        })),
      } satisfies WinsMilestonesDto,
      fund: {
        mine: ledger ? mineOf(ledger, season) : null,
        season: season
          ? {
              activeCategory: season.activeCategory,
              items: season.items,
              businesses: season.businesses,
            }
          : null,
      },
    };
    return result;
  }

  /** The shops the scope covers: one for a manager or a filtered owner. */
  private async shopsInScope(scope: SalesScope): Promise<ScopedShop[]> {
    const filter =
      scope.kind === 'merchant'
        ? {
            ownerId: new Types.ObjectId(scope.merchantId),
            isDeleted: { $ne: true },
            ...(scope.establishmentId ? { _id: new Types.ObjectId(scope.establishmentId) } : {}),
          }
        : scope.kind === 'establishments'
          ? { _id: { $in: scope.establishmentIds.map(id => new Types.ObjectId(id)) } }
          : null;
    if (!filter) {
      return [];
    }
    const shops = await this.establishmentModel
      .find(filter)
      .select('name averageRating totalReviews')
      .lean<ScopedShop[]>()
      .exec();
    return shops;
  }

  /**
   * The fund ledger of the shops in scope. Donations carry the owner's id,
   * so a manager reads as the owner of the assigned shop, still scoped to
   * that shop; a shop with no owner gives null, never a wider ledger.
   */
  private async ledgerFor(scope: SalesScope): Promise<FundLedgerResponse | null> {
    if (scope.kind === 'merchant') {
      const ledger = await this.fundLedger.getFundLedger(scope.merchantId, scope.establishmentId);
      return ledger;
    }
    const establishmentId = scope.kind === 'establishments' ? scope.establishmentIds[0] : undefined;
    const ownerId = establishmentId
      ? await this.fundLedger.resolveEstablishmentOwnerId(establishmentId)
      : null;
    if (!establishmentId || !ownerId) {
      return null;
    }
    const ledger = await this.fundLedger.getFundLedger(ownerId, establishmentId);
    return ledger;
  }

  /** Null when the fund cannot be read: the page hides the card, the rest stands. */
  private async season(): Promise<Season | null> {
    try {
      const season = await this.cache.getOrSet(
        SEASON_CACHE_KEY,
        async () => {
          const [stats, businesses] = await Promise.all([
            this.donations.getCurrentStats(),
            this.userDonationModel.distinct('merchantId', { isDeleted: { $ne: true } }).exec(),
          ]);
          const active = stats.categoryProgress.find(c => c.category === stats.activeGoalCategory);
          const value: Season = {
            activeCategory: stats.activeGoalCategory,
            items: fundedInGoalOrder(
              stats.categoryProgress.map(c => ({
                category: c.category,
                count: c.totalItems,
              })),
            ),
            businesses: businesses.filter(id => id !== null && id !== undefined).length,
            itemPrice: active?.itemPrice ?? 0,
          };
          return value;
        },
        SEASON_CACHE_TTL_SECONDS,
      );
      return season;
    } catch (error) {
      this.logger.warn(`Season fund unavailable for My wins: ${(error as Error).message}`);
      return null;
    }
  }
}

/** Average over every review of the shops in scope, not an average of averages. */
function ratingOf(shops: ScopedShop[]): WinsRatingDto | null {
  let count = 0;
  let sum = 0;
  for (const shop of shops) {
    const reviews = shop.totalReviews ?? 0;
    if (reviews > 0 && typeof shop.averageRating === 'number') {
      count += reviews;
      sum += shop.averageRating * reviews;
    }
  }
  return count > 0 ? { average: Math.round((sum / count) * 10) / 10, count } : null;
}

/**
 * The shop's own part: items funded, and how far its sales are toward the
 * next item in the category the fund is buying now (0-99).
 */
function mineOf(ledger: FundLedgerResponse, season: Season | null): WinsFundMineDto {
  const amount = season
    ? (ledger.items.find(i => i.category === season.activeCategory)?.amountTnd ?? 0)
    : 0;
  const price = season?.itemPrice ?? 0;
  const nextItemProgress =
    price > 0 ? Math.min(99, Math.floor(((amount % price) / price) * 100)) : 0;
  return {
    totalItems: ledger.totalItems,
    items: fundedInGoalOrder(ledger.items),
    nextItemProgress,
  };
}
