import { DonationGoalCategory, GOAL_SEQUENCE } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { CacheService } from '../common/services/cache.service';
import { DonationsService } from '../donations/donations.service';
import { DonationPoolStatus } from '../donations/schemas/donation-pool.schema';
import { UserDonation, type UserDonationDocument } from '../donations/schemas/user-donation.schema';
import { nextItemPercent } from '../donations/utils/goal-pools.util';
import { Establishment } from '../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../merchant-sales/merchant-sales.service';
import type { SalesPeriod } from '../merchant-sales/merchant-sales.period';
import type { SalesScope } from '../merchant-sales/merchant-sales.scope';
import type { FundLedgerResponse } from '../sustainability/dto/sustainability.dto';
import {
  FundLedgerService,
  type GoalItemPrices,
} from '../sustainability/services/fund-ledger.service';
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
 * Read only: nothing here writes, not even a missing donation pool.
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
    const [summary, customers, tier, shops, ledger, season, prices] = await Promise.all([
      this.sales.summary(scope, period, now),
      this.sales.customersAndBags(scope, period, now),
      this.sustainability.getEsgTier(scope),
      this.shopsInScope(scope),
      this.ledgerFor(scope),
      this.season(),
      this.itemPrices(),
    ]);

    const result: MerchantWinsResponseDto = {
      period,
      currency: summary.currency,
      shopName: shops.length === 1 ? (shops[0]?.name ?? null) : null,
      earned: summary.total.earned,
      shopValue: summary.total.originalValue,
      orders: summary.total.orders,
      unverified: summary.unverifiedOrders,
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
        mine: ledger ? mineOf(ledger, season, prices) : null,
        season,
      },
    };
    return result;
  }

  /**
   * The shops the scope covers: one for a manager or a filtered owner. A
   * closed shop stays in, as it does in the sales figures beside the name.
   */
  private async shopsInScope(scope: SalesScope): Promise<ScopedShop[]> {
    const filter =
      scope.kind === 'merchant'
        ? {
            ownerId: new Types.ObjectId(scope.merchantId),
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
   * Each goal's item price as the admin set it, the one the ledger counts
   * items at. Null when it cannot be read: the bar then shows no progress.
   */
  private async itemPrices(): Promise<GoalItemPrices | null> {
    try {
      const prices = await this.fundLedger.itemPrices();
      return prices;
    } catch (error) {
      this.logger.warn(`Goal prices unavailable for My wins: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * The fund ledger of the shops in scope. Donations carry the owner's id,
   * so a manager reads as the owner of the assigned shop, still scoped to
   * that shop; a shop with no owner gives null, never a wider ledger. A
   * failed read gives null too: the page hides that line, the rest stands.
   */
  private async ledgerFor(scope: SalesScope): Promise<FundLedgerResponse | null> {
    try {
      if (scope.kind === 'merchant') {
        const ledger = await this.fundLedger.getFundLedger(scope.merchantId, scope.establishmentId);
        return ledger;
      }
      const establishmentId =
        scope.kind === 'establishments' ? scope.establishmentIds[0] : undefined;
      const ownerId = establishmentId
        ? await this.fundLedger.resolveEstablishmentOwnerId(establishmentId)
        : null;
      if (!establishmentId || !ownerId) {
        return null;
      }
      const ledger = await this.fundLedger.getFundLedger(ownerId, establishmentId);
      return ledger;
    } catch (error) {
      this.logger.warn(`Fund ledger unavailable for My wins: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * The fund's card, the same for every merchant: the goal an unchosen gift
   * goes to now (`autoGoalCategory`; five goals are open at once, owner
   * 2026-12-11), the items each goal's current round has bought, and how many
   * businesses feed the fund. Null when no goal has an ACTIVE pool (none at
   * all, or only a legacy round stored as SEASON_COMPLETE: nothing is being
   * funded to name) or the fund cannot be read: the page says so, the rest
   * stands. Reads with `findCurrentStats`, which never writes.
   */
  private async season(): Promise<WinsFundSeasonDto | null> {
    try {
      const season = await this.cache.getOrSet(
        SEASON_CACHE_KEY,
        async () => {
          const [stats, businesses] = await Promise.all([
            this.donations.findCurrentStats(),
            this.userDonationModel.distinct('merchantId', { isDeleted: { $ne: true } }).exec(),
          ]);
          if (stats?.status !== DonationPoolStatus.ACTIVE) {
            return null;
          }
          const value: WinsFundSeasonDto = {
            activeCategory: stats.autoGoalCategory,
            items: fundedInGoalOrder(
              stats.goals.map(goal => ({ category: goal.category, count: goal.itemsFunded })),
            ),
            businesses: businesses.filter(id => id !== null && id !== undefined).length,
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
 * next item in the category the fund is buying now (0-99), at the price the
 * ledger counts whole items with (the admin's, `prices`), so the count and
 * the bar never disagree.
 */
function mineOf(
  ledger: FundLedgerResponse,
  season: WinsFundSeasonDto | null,
  prices: GoalItemPrices | null,
): WinsFundMineDto {
  const amount = season
    ? (ledger.items.find(i => i.category === season.activeCategory)?.amountTnd ?? 0)
    : 0;
  const price = season ? (prices?.[season.activeCategory] ?? 0) : 0;
  const nextItemProgress = nextItemPercent(amount, price);
  return {
    totalItems: ledger.totalItems,
    items: fundedInGoalOrder(ledger.items),
    nextItemProgress,
    contributed: ledger.contributionCount > 0,
  };
}
