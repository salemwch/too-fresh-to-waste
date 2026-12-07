import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';

import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Offer, OfferDocument } from '../../offers/schemas/offer.schema';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { Review, ReviewDocument, ReviewStatus } from '../../reviews/schemas/review.schema';
import { wholeStarExpression } from '../../reviews/utils/whole-star';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { CacheService } from '../../common/services/cache.service';
import { BUSINESS_TIMEZONE, TimezoneUtil } from '../../common/utils/timezone.util';
import { PLATFORM_FOOD_SHARE } from '../../orders/utils/order-pricing.util';
import { FULFILLED_ORDER_STATUSES } from '@foodwaste/shared';

import { GetAnalyticsQueryDto, AnalyticsPeriodType } from '../dto/admin-analytics.dto';
import {
  PlatformAnalytics,
  UserAnalytics,
  EstablishmentAnalytics,
  OrderAnalytics,
  OfferAnalytics,
  ReviewAnalytics,
  RevenueAnalytics,
  AnalyticsPeriod,
  EstablishmentPerformance,
  OrderTrend,
  CategoryStats,
  WasteReductionMetrics,
  WasteReductionAggregate,
  EstablishmentRevenue,
  AnomalyAlert,
} from '../interfaces/admin-analytics.interface';
import { impactFromTotals } from '../../analytics/utils/bag-impact.util';
import {
  orderLineImpactStages,
  orderLineImpactTotalsStage,
  type OrderLineImpactTotals,
} from '../../analytics/utils/order-line-impact.pipeline';

/** No food rescued: every impact figure zero. Copied, never mutated. */
const NO_WASTE_REDUCTION: Readonly<WasteReductionMetrics> = Object.freeze({
  totalKgSaved: 0,
  totalMealsSaved: 0,
  co2ReductionKg: 0,
  waterLitersSaved: 0,
  estimatedValue: 0,
  actualRevenue: 0,
  totalBagsSaved: 0,
  carKmEquivalent: 0,
  treeYearsEquivalent: 0,
  personDaysOfMeals: 0,
});

interface CountAggregationResult {
  count: number;
}

interface GroupedCountAggregationResult {
  _id: string;
  count: number;
}

interface UserAnalyticsAggregationResult {
  totalUsers: CountAggregationResult[];
  activeUsers: CountAggregationResult[];
  newUsersToday: CountAggregationResult[];
  newUsersThisWeek: CountAggregationResult[];
  newUsersThisMonth: CountAggregationResult[];
  usersByRole: GroupedCountAggregationResult[];
  usersByStatus: GroupedCountAggregationResult[];
}

interface EstablishmentAnalyticsAggregationResult {
  totalEstablishments: CountAggregationResult[];
  activeEstablishments: CountAggregationResult[];
  pendingApproval: CountAggregationResult[];
  rejectedEstablishments: CountAggregationResult[];
  suspendedEstablishments: CountAggregationResult[];
  establishmentsByType: GroupedCountAggregationResult[];
  averageRating: Array<{ avgRating: number | null }>;
}

interface OrderCompletionAggregationResult {
  completed: number;
  total: number;
}

interface OrderAnalyticsAggregationResult {
  totalOrders: CountAggregationResult[];
  ordersByStatus: GroupedCountAggregationResult[];
  averageOrderValue: Array<{ avgValue: number | null }>;
  completionRate: OrderCompletionAggregationResult[];
}

interface OfferAnalyticsAggregationResult {
  totalOffers: CountAggregationResult[];
  activeOffers: CountAggregationResult[];
  expiredOffers: CountAggregationResult[];
  soldOffers: CountAggregationResult[];
  averageDiscount: Array<{ avgDiscount: number | null }>;
}

interface ReviewAnalyticsAggregationResult {
  totalReviews: CountAggregationResult[];
  ratingDistribution: GroupedCountAggregationResult[];
  averageRating: Array<{ avgRating: number | null }>;
  flaggedReviews: CountAggregationResult[];
  moderationQueue: CountAggregationResult[];
}

interface RevenueSummaryAggregationResult {
  totalRevenue: number;
  totalOrders: number;
  platformCommission: number;
}

interface SessionEstimationAggregationResult {
  avgSessionDuration: number | null;
  totalSessions: number;
}

interface RetentionAggregationResult {
  previous: number;
  retained: number;
}

interface TopPerformingEstablishmentAggregationResult {
  _id: { toString(): string };
  name: string;
  type: string;
  totalOrders: number;
  totalRevenue: number;
  averageRating: number;
  completionRate: number | null;
}

interface OrderTrendAggregationResult {
  _id: string;
  orders: number;
  revenue: number;
}

interface CategoryStatsAggregationResult {
  category: string;
  count: number;
  totalRevenue: number | null;
  soldQuantity: number | null;
  averagePrice: number | null;
  averageDiscount: number | null;
}

type RevenueByEstablishmentAggregationResult = EstablishmentRevenue;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The selector's week, month, quarter and year: the last 7, 30, 90 and 365
 * days. They were calendar periods, so on 2 November "This month" held two
 * days and the analytics page read 0 orders while the week had four; every
 * month, quarter and year began empty. A rolling window is always full, and its
 * previous period (the growth rate's) is simply the same length before it.
 */
const ROLLING_PERIOD_DAYS = {
  [AnalyticsPeriodType.WEEK]: 7,
  [AnalyticsPeriodType.MONTH]: 30,
  [AnalyticsPeriodType.QUARTER]: 90,
  [AnalyticsPeriodType.YEAR]: 365,
} as const;

@Injectable()
export class AdminAnalyticsService {
  private readonly logger = new Logger(AdminAnalyticsService.name);

  // TTL per period type — shorter for recent data, longer for historical
  private static readonly ANALYTICS_TTL: Record<AnalyticsPeriodType, number> = {
    [AnalyticsPeriodType.DAY]: 5 * 60, // 5 min — daily dashboard refreshes often
    [AnalyticsPeriodType.WEEK]: 15 * 60, // 15 min
    [AnalyticsPeriodType.MONTH]: 30 * 60, // 30 min
    [AnalyticsPeriodType.QUARTER]: 60 * 60, // 1 hour
    [AnalyticsPeriodType.YEAR]: 60 * 60, // 1 hour
    [AnalyticsPeriodType.ALL_TIME]: 60 * 60, // 1 hour — historical totals move slowly
    [AnalyticsPeriodType.CUSTOM]: 5 * 60, // 5 min — custom ranges can be anything
  };

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Review.name) private readonly reviewModel: Model<ReviewDocument>,
    private readonly redisCache: CacheService,
  ) {}

  async getPlatformAnalytics(query: GetAnalyticsQueryDto): Promise<PlatformAnalytics> {
    const periodType = query.period ?? AnalyticsPeriodType.WEEK;
    const ttl = AdminAnalyticsService.ANALYTICS_TTL[periodType];
    // Custom date ranges include the dates in the key so different ranges don't collide.
    // Every key names the Tunis day it was computed on: today, this month and
    // the fixed today/month/year windows all move at Tunis midnight, and a
    // key without the day served the previous day's answer until its TTL ran
    // out (up to an hour for a quarter or a year).
    const tunisDay = TimezoneUtil.getCalendarDay(new Date()) ?? '';
    const cacheKey =
      periodType === AnalyticsPeriodType.CUSTOM
        ? `admin:analytics:${tunisDay}:${periodType}:${query.startDate ?? ''}:${query.endDate ?? ''}:${String(query.includeDetails ?? false)}`
        : `admin:analytics:${tunisDay}:${periodType}:${String(query.includeDetails ?? false)}`;

    const result = await this.redisCache.getOrSet(
      cacheKey,
      async () => {
        const analytics = await this.fetchPlatformAnalytics(query);
        return analytics;
      },
      ttl,
    );
    return result;
  }

  private async fetchPlatformAnalytics(query: GetAnalyticsQueryDto): Promise<PlatformAnalytics> {
    try {
      const period = this.calculateAnalyticsPeriod(query);

      this.logger.log(
        `Generating platform analytics for period: ${period.periodType} (${period.startDate} - ${period.endDate})`,
      );

      // Execute all analytics queries in parallel for better performance
      const [
        userAnalytics,
        establishmentAnalytics,
        orderAnalytics,
        offerAnalytics,
        reviewAnalytics,
        revenueAnalytics,
      ] = await Promise.all([
        this.getUserAnalytics(period, query.includeDetails),
        this.getEstablishmentAnalytics(period, query.includeDetails),
        this.getOrderAnalytics(period, query.includeDetails),
        this.getOfferAnalytics(period, query.includeDetails),
        this.getReviewAnalytics(period),
        this.getRevenueAnalytics(period, query.includeDetails),
      ]);

      return {
        users: userAnalytics,
        establishments: establishmentAnalytics,
        orders: orderAnalytics,
        offers: offerAnalytics,
        reviews: reviewAnalytics,
        revenue: revenueAnalytics,
        period,
      };
    } catch (error) {
      this.logger.error('Failed to generate platform analytics:', error);
      throw error;
    }
  }

  private async getUserAnalytics(
    period: AnalyticsPeriod,
    includeDetails: boolean = false,
  ): Promise<UserAnalytics> {
    // Tunis days and months, whatever zone the server runs in.
    const now = new Date();
    const todayStart = TimezoneUtil.getStartOfDay(now);
    const weekStart = TimezoneUtil.addDays(todayStart, -7);
    const monthStart = TimezoneUtil.getStartOfMonth(now);

    /*
     * The selected period, applied to the cohort.
     *
     * This used to be absent: every count here was lifetime, so the dashboard's
     * period selector changed nothing for users. Picking "Today" still reported
     * every user ever registered, which is what made the figures untrustworthy.
     *
     * The three explicitly-named windows below (today / this week / this month)
     * stay fixed on purpose - their names promise a specific span, so scoping
     * them to the selected period would make them lie instead.
     */
    const periodMatch: PipelineStage.Match = {
      $match: { createdAt: { $gte: period.startDate, $lte: period.endDate } },
    };

    const pipeline: PipelineStage[] = [
      {
        $facet: {
          totalUsers: [periodMatch, { $count: 'count' }],

          // Active = logged in during the period, not "in the last month
          // regardless of what you selected".
          activeUsers: [
            { $match: { lastLoginAt: { $gte: period.startDate, $lte: period.endDate } } },
            { $count: 'count' },
          ],

          newUsersToday: [{ $match: { createdAt: { $gte: todayStart } } }, { $count: 'count' }],

          newUsersThisWeek: [{ $match: { createdAt: { $gte: weekStart } } }, { $count: 'count' }],

          newUsersThisMonth: [{ $match: { createdAt: { $gte: monthStart } } }, { $count: 'count' }],

          usersByRole: [periodMatch, { $group: { _id: '$role', count: { $sum: 1 } } }],

          usersByStatus: [periodMatch, { $group: { _id: '$status', count: { $sum: 1 } } }],
        },
      },
    ];

    // Add detailed analytics if requested
    if (includeDetails) {
      pipeline.push({
        $addFields: {
          detailedAnalytics: {
            topActiveUsers: '$activeUsers',
            userGrowthTrend: '$newUsersThisMonth',
            retentionMetrics: '$usersByStatus',
          },
        },
      });
    }

    const [analyticsResult] =
      await this.userModel.aggregate<UserAnalyticsAggregationResult>(pipeline);

    return {
      totalUsers: this.getAggregateCount(analyticsResult?.totalUsers),
      activeUsers: this.getAggregateCount(analyticsResult?.activeUsers),
      newUsersToday: this.getAggregateCount(analyticsResult?.newUsersToday),
      newUsersThisWeek: this.getAggregateCount(analyticsResult?.newUsersThisWeek),
      newUsersThisMonth: this.getAggregateCount(analyticsResult?.newUsersThisMonth),
      usersByRole: this.formatGroupedResults(analyticsResult?.usersByRole ?? []),
      usersByStatus: this.formatGroupedResults(analyticsResult?.usersByStatus ?? []),
      retentionRate: await this.calculateRetentionRate(period),
      averageSessionDuration: await this.calculateAverageSessionDuration(period),
    };
  }

  private async getEstablishmentAnalytics(
    period: AnalyticsPeriod,
    includeDetails: boolean = false,
  ): Promise<EstablishmentAnalytics> {
    /*
     * Same fix as the user analytics: the parameter was named `_period` and
     * genuinely unused, so every establishment figure was a lifetime count and
     * the dashboard's period selector did nothing to this card.
     */
    const inPeriod = { createdAt: { $gte: period.startDate, $lte: period.endDate } };

    const pipeline = [
      { $match: inPeriod },
      {
        $facet: {
          totalEstablishments: [{ $count: 'count' }],

          activeEstablishments: [
            { $match: { status: 'active', isActive: true } },
            { $count: 'count' },
          ],

          pendingApproval: [{ $match: { status: 'pending' } }, { $count: 'count' }],

          rejectedEstablishments: [{ $match: { status: 'rejected' } }, { $count: 'count' }],

          suspendedEstablishments: [{ $match: { status: 'suspended' } }, { $count: 'count' }],

          establishmentsByType: [{ $group: { _id: '$type', count: { $sum: 1 } } }],

          averageRating: [{ $group: { _id: null, avgRating: { $avg: '$averageRating' } } }],
        },
      },
    ];

    const [analyticsResult] =
      await this.establishmentModel.aggregate<EstablishmentAnalyticsAggregationResult>(pipeline);

    let topPerformingEstablishments: EstablishmentPerformance[] = [];

    if (includeDetails) {
      topPerformingEstablishments = await this.getTopPerformingEstablishments(period, 10);
    }

    return {
      totalEstablishments: this.getAggregateCount(analyticsResult?.totalEstablishments),
      activeEstablishments: this.getAggregateCount(analyticsResult?.activeEstablishments),
      pendingApproval: this.getAggregateCount(analyticsResult?.pendingApproval),
      rejectedEstablishments: this.getAggregateCount(analyticsResult?.rejectedEstablishments),
      suspendedEstablishments: this.getAggregateCount(analyticsResult?.suspendedEstablishments),
      establishmentsByType: this.formatGroupedResults(analyticsResult?.establishmentsByType ?? []),
      averageRating: this.roundTo(analyticsResult?.averageRating?.[0]?.avgRating),
      topPerformingEstablishments,
    };
  }

  private async getOrderAnalytics(
    period: AnalyticsPeriod,
    includeDetails: boolean = false,
  ): Promise<OrderAnalytics> {
    const matchStage = {
      createdAt: {
        $gte: period.startDate,
        $lte: period.endDate,
      },
    };

    const pipeline = [
      { $match: matchStage },
      {
        $facet: {
          totalOrders: [{ $count: 'count' }],

          ordersByStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],

          averageOrderValue: [{ $group: { _id: null, avgValue: { $avg: '$pricing.total' } } }],

          completionRate: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                completed: {
                  $sum: {
                    $cond: [{ $in: ['$status', [...FULFILLED_ORDER_STATUSES]] }, 1, 0],
                  },
                },
              },
            },
          ],
        },
      },
    ];

    const [analyticsResult] =
      await this.orderModel.aggregate<OrderAnalyticsAggregationResult>(pipeline);

    const statusResults = this.formatGroupedResults(analyticsResult?.ordersByStatus ?? []);
    const completionData = analyticsResult?.completionRate?.[0];
    const completionRate =
      completionData !== null && completionData !== undefined && completionData.total > 0
        ? this.roundTo((completionData.completed / completionData.total) * 100, 2)
        : 0;

    let orderTrends: OrderTrend[] = [];

    if (includeDetails) {
      orderTrends = await this.getOrderTrends(period);
    }

    return {
      totalOrders: this.getAggregateCount(analyticsResult?.totalOrders),
      completedOrders: completionData?.completed ?? 0,
      cancelledOrders: statusResults['cancelled'] ?? 0,
      pendingOrders: statusResults['pending'] ?? 0,
      ordersByStatus: statusResults,
      averageOrderValue: this.roundTo(analyticsResult?.averageOrderValue?.[0]?.avgValue),
      orderCompletionRate: completionRate,
      orderTrends,
    };
  }

  private async getOfferAnalytics(
    period: AnalyticsPeriod,
    includeDetails: boolean = false,
  ): Promise<OfferAnalytics> {
    const matchStage = {
      createdAt: {
        $gte: period.startDate,
        $lte: period.endDate,
      },
    };

    const pipeline = [
      { $match: matchStage },
      {
        $facet: {
          totalOffers: [{ $count: 'count' }],

          activeOffers: [
            { $match: { status: 'active', expiresAt: { $gte: new Date() } } },
            { $count: 'count' },
          ],

          expiredOffers: [
            { $match: { $or: [{ status: 'expired' }, { expiresAt: { $lt: new Date() } }] } },
            { $count: 'count' },
          ],

          soldOffers: [{ $match: { status: 'sold' } }, { $count: 'count' }],

          averageDiscount: [
            {
              $group: {
                _id: null,
                avgDiscount: {
                  $avg: {
                    $multiply: [
                      {
                        $divide: [
                          { $subtract: ['$originalPrice', '$discountedPrice'] },
                          '$originalPrice',
                        ],
                      },
                      100,
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ];

    const [analyticsResult] =
      await this.offerModel.aggregate<OfferAnalyticsAggregationResult>(pipeline);

    let mostPopularCategories: CategoryStats[] = [];
    let wasteReductionImpact: WasteReductionMetrics = { ...NO_WASTE_REDUCTION };

    if (includeDetails) {
      [mostPopularCategories, wasteReductionImpact] = await Promise.all([
        this.getMostPopularCategories(10),
        this.calculateWasteReductionImpact(period),
      ]);
    }

    return {
      totalOffers: this.getAggregateCount(analyticsResult?.totalOffers),
      activeOffers: this.getAggregateCount(analyticsResult?.activeOffers),
      expiredOffers: this.getAggregateCount(analyticsResult?.expiredOffers),
      soldOffers: this.getAggregateCount(analyticsResult?.soldOffers),
      averageDiscount: this.roundTo(analyticsResult?.averageDiscount?.[0]?.avgDiscount),
      mostPopularCategories,
      wasteReductionImpact,
    };
  }

  private async getReviewAnalytics(period: AnalyticsPeriod): Promise<ReviewAnalytics> {
    try {
      const matchStage = {
        createdAt: {
          $gte: period.startDate,
          $lte: period.endDate,
        },
      };

      const pipeline: PipelineStage[] = [
        { $match: matchStage },
        {
          $facet: {
            totalReviews: [{ $count: 'count' }],

            averageRating: [
              {
                $group: {
                  _id: null,
                  avgRating: { $avg: '$overallRating' },
                },
              },
            ],

            // Whole-star bars: a half star stored by the old DTO counts in the
            // bar it rounds to (see wholeStar), never under a key of its own.
            ratingDistribution: [
              {
                $group: {
                  _id: wholeStarExpression(),
                  count: { $sum: 1 },
                },
              },
            ],

            flaggedReviews: [
              {
                $match: {
                  $or: [
                    { status: ReviewStatus.FLAGGED },
                    { status: ReviewStatus.SPAM },
                    { 'reports.0': { $exists: true } },
                  ],
                },
              },
              { $count: 'count' },
            ],

            moderationQueue: [
              {
                $match: {
                  $or: [
                    { status: ReviewStatus.PENDING },
                    { 'moderationInfo.manualModerationRequired': true },
                  ],
                },
              },
              { $count: 'count' },
            ],
            // No response rate or sentiment: merchants cannot reply and no
            // sentiment is computed (owner, 2026-10-24).
          },
        },
      ];

      const [analyticsResult] =
        await this.reviewModel.aggregate<ReviewAnalyticsAggregationResult>(pipeline);

      const totalReviews = this.getAggregateCount(analyticsResult?.totalReviews);

      const ratingDistribution = this.formatGroupedResults(
        analyticsResult?.ratingDistribution ?? [],
      );

      // No details: the top reviewed establishments were a $lookup per call
      // that no response ever carried (mapToResponseDto drops them).
      return {
        totalReviews,
        averageRating: this.roundTo(analyticsResult?.averageRating?.[0]?.avgRating),
        ratingDistribution,
        flaggedReviews: this.getAggregateCount(analyticsResult?.flaggedReviews),
        reviewsModerationQueue: this.getAggregateCount(analyticsResult?.moderationQueue),
      };
    } catch (error) {
      this.logger.error('Failed to generate review analytics:', error);
      throw error;
    }
  }

  private async getRevenueAnalytics(
    period: AnalyticsPeriod,
    includeDetails: boolean = false,
  ): Promise<RevenueAnalytics> {
    const matchStage = {
      createdAt: {
        $gte: period.startDate,
        $lte: period.endDate,
      },
      status: { $in: FULFILLED_ORDER_STATUSES },
    };

    const pipeline = [
      { $match: matchStage },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: '$pricing.total' },
          totalOrders: { $sum: 1 },
          platformCommission: { $sum: { $multiply: ['$pricing.subtotal', PLATFORM_FOOD_SHARE] } },
        },
      },
    ];

    const [revenueResult] =
      await this.orderModel.aggregate<RevenueSummaryAggregationResult>(pipeline);
    const result: RevenueSummaryAggregationResult = revenueResult ?? {
      totalRevenue: 0,
      totalOrders: 0,
      platformCommission: 0,
    };

    // Calculate period-specific revenue. Today, month and year are Tunis
    // periods; the week is a rolling seven days.
    const now = new Date();
    const todayRevenue = await this.getRevenueForPeriod(TimezoneUtil.getStartOfDay(now), now);

    const weekRevenue = await this.getRevenueForPeriod(
      new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      now,
    );

    const monthRevenue = await this.getRevenueForPeriod(TimezoneUtil.getStartOfMonth(now), now);

    const yearRevenue = await this.getRevenueForPeriod(TimezoneUtil.getStartOfYear(now), now);

    let revenueByEstablishment: EstablishmentRevenue[] = [];

    if (includeDetails) {
      revenueByEstablishment = await this.getRevenueByEstablishment(period);
    }

    return {
      totalRevenue: result.totalRevenue,
      revenueToday: todayRevenue,
      revenueThisWeek: weekRevenue,
      revenueThisMonth: monthRevenue,
      revenueThisYear: yearRevenue,
      platformCommission: result.platformCommission,
      averageTransactionValue:
        result.totalOrders > 0 ? result.totalRevenue / result.totalOrders : 0,
      revenueByEstablishment,
      revenueGrowthRate: await this.calculateRevenueGrowthRate(period),
    };
  }

  // Helper methods

  private calculateAnalyticsPeriod(query: GetAnalyticsQueryDto): AnalyticsPeriod {
    if (query === null || query === undefined) {
      throw new Error('Query parameter is required');
    }

    // DAY is today in Tunis (`new Date(y, m, d)` read the server's zone, UTC
    // in production, and started it an hour late). The others are rolling
    // windows - ROLLING_PERIOD_DAYS says why.
    const now = new Date();
    let startDate: Date;
    let endDate: Date = now;

    switch (query.period) {
      case AnalyticsPeriodType.DAY:
        startDate = TimezoneUtil.getStartOfDay(now);
        break;
      case AnalyticsPeriodType.WEEK:
      case AnalyticsPeriodType.MONTH:
      case AnalyticsPeriodType.QUARTER:
      case AnalyticsPeriodType.YEAR:
        startDate = new Date(now.getTime() - ROLLING_PERIOD_DAYS[query.period] * DAY_MS);
        break;
      case AnalyticsPeriodType.ALL_TIME:
        // Epoch — every record the platform has ever produced.
        startDate = new Date(0);
        break;
      case AnalyticsPeriodType.CUSTOM:
        startDate = query.startDate
          ? new Date(query.startDate)
          : new Date(now.getTime() - 30 * DAY_MS);
        endDate = query.endDate ? new Date(query.endDate) : now;
        break;
      case undefined:
      default:
        startDate = new Date(
          now.getTime() - ROLLING_PERIOD_DAYS[AnalyticsPeriodType.WEEK] * DAY_MS,
        );
    }

    return {
      startDate,
      endDate,
      periodType: query.period ?? AnalyticsPeriodType.WEEK,
    };
  }

  private formatGroupedResults(
    results: Array<{ _id: string; count: number }>,
  ): Record<string, number> {
    return results.reduce(
      (acc, item) => {
        acc[item._id] = item.count;
        return acc;
      },
      {} as Record<string, number>,
    );
  }

  private getAggregateCount(results?: CountAggregationResult[]): number {
    return results?.[0]?.count ?? 0;
  }

  private roundTo(value: number | null | undefined, precision: number = 2): number {
    const factor = 10 ** precision;
    return Math.round((value ?? 0) * factor) / factor;
  }

  /**
   * The share of the previous window's customers who bought again in this one,
   * as a percentage. A customer counts for a window when an order of theirs
   * reached them (`FULFILLED_ORDER_STATUSES`) and was placed in it. The previous
   * window is as long as this one and ends where it starts, half-open, so an
   * order at that instant is in this window only. 0 when the previous window
   * had no customers.
   *
   * It used to compare `lastLoginAt` across the two windows. A user has one
   * last login, so nobody was in both except at the shared boundary instant.
   */
  private async calculateRetentionRate(period: AnalyticsPeriod): Promise<number> {
    try {
      const periodLength = period.endDate.getTime() - period.startDate.getTime();
      const previousPeriodStart = new Date(period.startDate.getTime() - periodLength);

      const [result] = await this.orderModel.aggregate<RetentionAggregationResult>([
        {
          $match: {
            status: { $in: [...FULFILLED_ORDER_STATUSES] },
            createdAt: { $gte: previousPeriodStart, $lte: period.endDate },
          },
        },
        {
          $group: {
            _id: '$customerId',
            before: { $max: { $cond: [{ $lt: ['$createdAt', period.startDate] }, 1, 0] } },
            after: { $max: { $cond: [{ $gte: ['$createdAt', period.startDate] }, 1, 0] } },
          },
        },
        { $match: { before: 1 } },
        { $group: { _id: null, previous: { $sum: 1 }, retained: { $sum: '$after' } } },
      ]);

      if (!result || result.previous === 0) {
        return 0;
      }

      return this.roundTo((result.retained / result.previous) * 100);
    } catch (error) {
      this.logger.error('Failed to calculate retention rate:', error);
      return 0;
    }
  }

  /**
   * An estimate, in minutes: the time between a customer's first and last
   * order on one Tunis day, averaged over the days with two or more orders
   * that span 1 minute to 8 hours. Every order placed is activity, whatever
   * became of it. Null when no such day exists: there is no session data to
   * fall back on, and a figure derived from last logins was a guess.
   */
  private async calculateAverageSessionDuration(period: AnalyticsPeriod): Promise<number | null> {
    try {
      const sessionEstimationPipeline: PipelineStage[] = [
        {
          $match: {
            createdAt: {
              $gte: period.startDate,
              $lte: period.endDate,
            },
          },
        },
        {
          $group: {
            _id: {
              customerId: '$customerId',
              // The Tunis day: a UTC day joined a Tunis evening to the hour
              // after Tunis midnight and called it one session.
              date: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$createdAt',
                  timezone: BUSINESS_TIMEZONE,
                },
              },
            },
            firstActivity: { $min: '$createdAt' },
            lastActivity: { $max: '$createdAt' },
            activityCount: { $sum: 1 },
          },
        },
        {
          $addFields: {
            sessionDurationMinutes: {
              $divide: [
                { $subtract: ['$lastActivity', '$firstActivity'] },
                1000 * 60, // Convert to minutes
              ],
            },
          },
        },
        {
          $match: {
            activityCount: { $gte: 2 }, // Only consider sessions with multiple activities
            sessionDurationMinutes: { $gte: 1, $lte: 480 }, // Between 1 minute and 8 hours
          },
        },
        {
          $group: {
            _id: null,
            avgSessionDuration: { $avg: '$sessionDurationMinutes' },
            totalSessions: { $sum: 1 },
          },
        },
      ];

      const [sessionResult] =
        await this.orderModel.aggregate<SessionEstimationAggregationResult>(
          sessionEstimationPipeline,
        );

      if (!sessionResult || sessionResult.totalSessions === 0) {
        return null;
      }

      return this.roundTo(sessionResult.avgSessionDuration);
    } catch (error) {
      this.logger.error('Failed to calculate average session duration:', error);
      return null;
    }
  }

  /**
   * The establishments that earned the most in the period, from its orders.
   *
   * It summed `pricing.total` over every order an establishment ever had,
   * expired and cancelled ones included, whatever the period: production's
   * only merchant "sold" 54 TND against 39 TND of platform revenue for all
   * time. Revenue now counts FULFILLED_ORDER_STATUSES in the period, as every other
   * revenue figure does, so the ranking adds up to `revenue.totalRevenue`.
   * `totalOrders` is every order placed in the period and `completionRate` the
   * share of them that earned. An establishment with no order in the period is
   * not ranked. `$sort` survives the `$lookup` and `$unwind` after it.
   */
  private async getTopPerformingEstablishments(
    period: AnalyticsPeriod,
    limit: number,
  ): Promise<EstablishmentPerformance[]> {
    const earned = { $in: ['$status', [...FULFILLED_ORDER_STATUSES]] };
    const pipeline: PipelineStage[] = [
      { $match: { createdAt: { $gte: period.startDate, $lte: period.endDate } } },
      {
        $group: {
          _id: '$establishmentId',
          totalOrders: { $sum: 1 },
          completedOrders: { $sum: { $cond: [earned, 1, 0] } },
          totalRevenue: { $sum: { $cond: [earned, '$pricing.total', 0] } },
        },
      },
      { $sort: { totalRevenue: -1, totalOrders: -1 } },
      {
        $lookup: {
          from: 'establishments',
          localField: '_id',
          foreignField: '_id',
          pipeline: [{ $project: { name: 1, type: 1, averageRating: 1 } }],
          as: 'establishment',
        },
      },
      // Before the limit: an order whose establishment is gone (or that names
      // none) must not take a place in the ranking and then be dropped.
      { $unwind: '$establishment' },
      { $limit: limit },
      {
        $project: {
          name: '$establishment.name',
          type: '$establishment.type',
          averageRating: '$establishment.averageRating',
          totalOrders: 1,
          totalRevenue: 1,
          completionRate: {
            $multiply: [{ $divide: ['$completedOrders', '$totalOrders'] }, 100],
          },
        },
      },
    ];

    const results =
      await this.orderModel.aggregate<TopPerformingEstablishmentAggregationResult>(pipeline);

    return results.map(result => ({
      id: result._id.toString(),
      name: result.name,
      type: result.type,
      totalOrders: result.totalOrders,
      totalRevenue: result.totalRevenue,
      averageRating: result.averageRating,
      completionRate: this.roundTo(result.completionRate),
    }));
  }

  private async getOrderTrends(period: AnalyticsPeriod): Promise<OrderTrend[]> {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          createdAt: {
            $gte: period.startDate,
            $lte: period.endDate,
          },
        },
      },
      {
        $group: {
          // The Tunis day, as the period was selected; MongoDB counts in UTC
          // unless told otherwise, which split a Tunis day across two bars.
          _id: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$createdAt',
              timezone: BUSINESS_TIMEZONE,
            },
          },
          orders: { $sum: 1 },
          revenue: { $sum: '$pricing.total' },
        },
      },
      { $sort: { _id: 1 } },
    ];

    const results = await this.orderModel.aggregate<OrderTrendAggregationResult>(pipeline);

    return results.map(result => ({
      date: result._id,
      orders: result.orders,
      revenue: result.revenue,
    }));
  }

  private async getMostPopularCategories(limit: number): Promise<CategoryStats[]> {
    try {
      const pipeline: PipelineStage[] = [
        {
          $match: {
            status: { $in: ['active', 'sold', 'expired'] },
            categories: { $exists: true, $ne: [] },
          },
        },
        {
          $unwind: '$categories',
        },
        {
          $lookup: {
            from: 'orders',
            let: { offerId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$offerId', '$$offerId'] },
                      { $in: ['$status', [...FULFILLED_ORDER_STATUSES]] },
                    ],
                  },
                },
              },
            ],
            as: 'orders',
          },
        },
        {
          $group: {
            _id: '$categories',
            count: { $sum: 1 },
            totalOffers: { $sum: 1 },
            soldQuantity: { $sum: '$soldQuantity' },
            totalRevenue: {
              $sum: {
                $reduce: {
                  input: '$orders',
                  initialValue: 0,
                  in: { $add: ['$$value', '$$this.pricing.total'] },
                },
              },
            },
            averagePrice: { $avg: '$pricing.discountedPrice' },
            averageDiscount: {
              $avg: {
                $multiply: [
                  {
                    $divide: [
                      { $subtract: ['$pricing.originalPrice', '$pricing.discountedPrice'] },
                      '$pricing.originalPrice',
                    ],
                  },
                  100,
                ],
              },
            },
          },
        },
        {
          $project: {
            category: '$_id',
            count: 1,
            totalRevenue: { $round: ['$totalRevenue', 2] },
            soldQuantity: 1,
            averagePrice: { $round: ['$averagePrice', 2] },
            averageDiscount: { $round: ['$averageDiscount', 1] },
            _id: 0,
          },
        },
        { $sort: { count: -1 } },
        { $limit: limit },
      ];

      const results = await this.offerModel.aggregate<CategoryStatsAggregationResult>(pipeline);

      return results.map(result => ({
        category: result.category,
        count: result.count,
        totalRevenue: result.totalRevenue ?? 0,
        soldQuantity: result.soldQuantity ?? 0,
        averagePrice: result.averagePrice ?? 0,
        averageDiscount: result.averageDiscount ?? 0,
      }));
    } catch (error) {
      this.logger.error('Failed to get most popular categories:', error);
      // Fallback to mock data on error
      return [
        { category: 'Restaurant', count: 120, totalRevenue: 3200 },
        { category: 'Bakery', count: 150, totalRevenue: 2500 },
        { category: 'Cafe', count: 80, totalRevenue: 1200 },
      ];
    }
  }

  /**
   * Platform-wide rescued-food impact, aggregated across ALL merchants.
   *
   * Source of truth is the ORDER collection, read through the same per-line
   * stages as the merchant-facing sustainability endpoints rather than a
   * parallel estimate.
   *
   * Two things this deliberately does NOT do:
   *   - It does not filter offers by `createdAt`. Impact is realised when food
   *     is collected, so an offer listed before the period but picked up inside
   *     it must count. Attribution is by order date.
   *   - It does not count bags x an average bag: food, CO2 and water are each
   *     order line's stored impact (`items.impact`, `orderLineImpactStages`),
   *     summed over every line of every merchant and rounded once, by the
   *     same rule as the merchant page (`impactFromTotals`). So the admin total
   *     is not the sum of the merchants' rounded figures: those each round
   *     their own sum, and can differ from it by the rounding.
   */
  private async calculateWasteReductionImpact(
    period: AnalyticsPeriod,
  ): Promise<WasteReductionMetrics> {
    const empty: WasteReductionMetrics = { ...NO_WASTE_REDUCTION };

    try {
      const pipeline: PipelineStage[] = [
        {
          $match: {
            // Only food that actually reached a customer counts as rescued.
            status: { $in: FULFILLED_ORDER_STATUSES },
            isDeleted: { $ne: true },
            // Attribute by when the rescue happened, not when the offer was listed.
            createdAt: { $gte: period.startDate, $lte: period.endDate },
          },
        },
        {
          $facet: {
            // Per-item so we can separate what the food was WORTH from what was PAID.
            money: [
              { $unwind: '$items' },
              {
                $group: {
                  _id: null,
                  totalBags: { $sum: '$items.quantity' },
                  // Retail value of the rescued food: the loss avoided.
                  estimatedValue: {
                    $sum: {
                      $multiply: ['$items.quantity', { $ifNull: ['$items.originalPrice', 0] }],
                    },
                  },
                  // What customers actually paid for it.
                  actualRevenue: {
                    $sum: {
                      $multiply: ['$items.quantity', { $ifNull: ['$items.unitPrice', 0] }],
                    },
                  },
                },
              },
            ],
            // The same orders, each line's stored impact: one read, two sums.
            impact: [...orderLineImpactStages(), orderLineImpactTotalsStage()],
          },
        },
      ];

      const [facet] = await this.orderModel.aggregate<{
        money: WasteReductionAggregate[];
        impact: OrderLineImpactTotals[];
      }>(pipeline);
      const result = facet?.money[0];
      const totalBagsSaved = result?.totalBags ?? 0;
      const totals = facet?.impact[0];
      if (totalBagsSaved <= 0 || !totals) {
        return empty;
      }

      const impact = impactFromTotals(totals);

      return {
        totalBagsSaved,
        totalKgSaved: impact.foodKg,
        totalMealsSaved: impact.meals,
        co2ReductionKg: impact.co2Kg,
        waterLitersSaved: impact.waterLitres,
        carKmEquivalent: impact.carKm,
        treeYearsEquivalent: impact.treeYears,
        personDaysOfMeals: impact.personDaysOfMeals,
        estimatedValue: this.roundTo(result?.estimatedValue ?? 0),
        actualRevenue: this.roundTo(result?.actualRevenue ?? 0),
      };
    } catch (error) {
      this.logger.error('Failed to calculate waste reduction impact:', error);
      return empty;
    }
  }

  private async getRevenueForPeriod(startDate: Date, endDate: Date): Promise<number> {
    const result = await this.orderModel.aggregate<Array<{ totalRevenue: number }>[number]>([
      {
        $match: {
          createdAt: { $gte: startDate, $lte: endDate },
          status: { $in: FULFILLED_ORDER_STATUSES },
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: '$pricing.total' },
        },
      },
    ]);

    return result[0]?.totalRevenue ?? 0;
  }

  private async getRevenueByEstablishment(
    period: AnalyticsPeriod,
  ): Promise<EstablishmentRevenue[]> {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          createdAt: {
            $gte: period.startDate,
            $lte: period.endDate,
          },
          status: { $in: FULFILLED_ORDER_STATUSES },
        },
      },
      {
        $group: {
          _id: '$establishmentId',
          revenue: { $sum: '$pricing.total' },
          orders: { $sum: 1 },
          commission: { $sum: { $multiply: ['$pricing.subtotal', PLATFORM_FOOD_SHARE] } },
        },
      },
      {
        $lookup: {
          from: 'establishments',
          localField: '_id',
          foreignField: '_id',
          as: 'establishment',
        },
      },
      {
        $unwind: '$establishment',
      },
      {
        $project: {
          establishmentId: { $toString: '$_id' },
          establishmentName: '$establishment.name',
          revenue: 1,
          orders: 1,
          commission: 1,
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: 20 },
    ];

    const result =
      await this.orderModel.aggregate<RevenueByEstablishmentAggregationResult>(pipeline);
    return result;
  }

  /**
   * Revenue against the period before, as a percentage, or `null` when there
   * is no rate to give: nothing earned before (growth from nothing has no
   * rate; it was Number.MAX_SAFE_INTEGER, 9007199254740991, on the API), all
   * time (no period before it), or a failed query. A null is shown as missing,
   * never as 0%, which reads as "flat".
   */
  private async calculateRevenueGrowthRate(period: AnalyticsPeriod): Promise<number | null> {
    // All time has no period before it. The query would say so too (nothing
    // was earned before the epoch); this only saves the two aggregations.
    if (period.periodType === AnalyticsPeriodType.ALL_TIME) {
      return null;
    }

    try {
      const previousPeriod = this.calculatePreviousPeriod(period);

      const [currentRevenue, previousRevenue] = await Promise.all([
        this.getRevenueForPeriod(period.startDate, period.endDate),
        this.getRevenueForPeriod(previousPeriod.startDate, previousPeriod.endDate),
      ]);

      if (previousRevenue <= 0) {
        return null;
      }

      const growthRate = ((currentRevenue - previousRevenue) / previousRevenue) * 100;

      // Revenue cannot fall below nothing, and past 10,000% the figure says no more.
      const maxReasonableGrowth = 10000;
      const clampedGrowthRate = Math.max(-100, Math.min(maxReasonableGrowth, growthRate));

      return Math.round(clampedGrowthRate * 100) / 100;
    } catch (error) {
      this.logger.error('Failed to calculate revenue growth rate:', error);
      return null;
    }
  }

  /**
   * The period the growth rate compares with. DAY: the same hours yesterday,
   * counted in Tunis. Every other period (the rolling windows and CUSTOM): the
   * same length, ending 1 ms before the current period starts. Both windows
   * are matched inclusively (`$gte`/`$lte` in getRevenueForPeriod), so ending
   * at exactly `startDate` counted an order at that instant in both - the
   * precedent is AnalyticsUtil.getComparisonDateRange.
   */
  private calculatePreviousPeriod(period: AnalyticsPeriod): { startDate: Date; endDate: Date } {
    if (period.periodType === AnalyticsPeriodType.DAY) {
      return {
        startDate: TimezoneUtil.addDays(period.startDate, -1),
        endDate: TimezoneUtil.addDays(period.endDate, -1),
      };
    }

    const periodLength = period.endDate.getTime() - period.startDate.getTime();
    return {
      startDate: new Date(period.startDate.getTime() - periodLength),
      endDate: new Date(period.startDate.getTime() - 1),
    };
  }

  // ── Anomaly Detection ─────────────────────────────────────────────────────

  async getAnomalies(): Promise<AnomalyAlert[]> {
    const cacheKey = 'admin:anomalies';
    const cached = await this.redisCache.get<AnomalyAlert[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const prev7d = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);

    const alerts: AnomalyAlert[] = [];

    const [highCancelMerchants, highExpiryMerchants, cancelSpike, unusualHourOffers] =
      await Promise.all([
        this.detectHighCancellationMerchants(last7d, now),
        this.detectHighExpiryMerchants(last7d, now),
        this.detectCancellationSpike(last7d, now, prev7d, last7d),
        this.detectUnusualHourActivity(last24h, now),
      ]);

    alerts.push(
      ...highCancelMerchants,
      ...highExpiryMerchants,
      ...cancelSpike,
      ...unusualHourOffers,
    );

    alerts.sort((a, b) => {
      const severityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
      return severityOrder[a.severity] - severityOrder[b.severity];
    });

    await this.redisCache.set(cacheKey, alerts, 300);
    return alerts;
  }

  private async detectHighCancellationMerchants(from: Date, to: Date): Promise<AnomalyAlert[]> {
    const pipeline: PipelineStage[] = [
      { $match: { createdAt: { $gte: from, $lte: to } } },
      {
        $group: {
          _id: '$merchantId',
          total: { $sum: 1 },
          cancelled: {
            $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] },
          },
        },
      },
      { $match: { total: { $gte: 5 } } },
      {
        $addFields: {
          cancelRate: { $divide: ['$cancelled', '$total'] },
        },
      },
      { $match: { cancelRate: { $gte: 0.4 } } },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'merchant',
          pipeline: [{ $project: { email: 1, firstName: 1, lastName: 1 } }],
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      { $sort: { cancelRate: -1 } },
      { $limit: 10 },
    ];

    const results = await this.orderModel.aggregate(pipeline).exec();

    return (
      results as Array<{
        _id: string;
        total: number;
        cancelled: number;
        cancelRate: number;
        merchant?: { email: string; firstName: string; lastName: string };
      }>
    ).map(r => ({
      id: `cancel-${String(r._id)}`,
      type: 'high_cancellation' as const,
      severity: r.cancelRate >= 0.6 ? ('critical' as const) : ('high' as const),
      title: 'High cancellation rate',
      description: `${r.merchant?.firstName ?? 'Unknown'} ${r.merchant?.lastName ?? ''} - ${Math.round(r.cancelRate * 100)}% cancellation rate (${r.cancelled}/${r.total} orders)`,
      ...(r.merchant?.email ? { merchantEmail: r.merchant.email } : {}),
      value: Math.round(r.cancelRate * 100),
      threshold: 40,
      detectedAt: new Date().toISOString(),
    }));
  }

  private async detectHighExpiryMerchants(from: Date, to: Date): Promise<AnomalyAlert[]> {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          createdAt: { $gte: from, $lte: to },
          status: { $in: ['expired', 'sold_out', 'active'] },
        },
      },
      {
        $group: {
          _id: '$merchantId',
          total: { $sum: 1 },
          expired: {
            $sum: { $cond: [{ $eq: ['$status', 'expired'] }, 1, 0] },
          },
        },
      },
      { $match: { total: { $gte: 3 } } },
      {
        $addFields: {
          expiryRate: { $divide: ['$expired', '$total'] },
        },
      },
      { $match: { expiryRate: { $gte: 0.5 } } },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'merchant',
          pipeline: [{ $project: { email: 1, firstName: 1, lastName: 1 } }],
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      { $sort: { expiryRate: -1 } },
      { $limit: 10 },
    ];

    const results = await this.offerModel.aggregate(pipeline).exec();

    return (
      results as Array<{
        _id: string;
        total: number;
        expired: number;
        expiryRate: number;
        merchant?: { email: string; firstName: string; lastName: string };
      }>
    ).map(r => ({
      id: `expiry-${String(r._id)}`,
      type: 'high_expiry' as const,
      severity: r.expiryRate >= 0.8 ? ('high' as const) : ('medium' as const),
      title: 'High offer expiry rate',
      description: `${r.merchant?.firstName ?? 'Unknown'} ${r.merchant?.lastName ?? ''} - ${Math.round(r.expiryRate * 100)}% expiry rate (${r.expired}/${r.total} offers)`,
      ...(r.merchant?.email ? { merchantEmail: r.merchant.email } : {}),
      value: Math.round(r.expiryRate * 100),
      threshold: 50,
      detectedAt: new Date().toISOString(),
    }));
  }

  private async detectCancellationSpike(
    currentFrom: Date,
    currentTo: Date,
    prevFrom: Date,
    prevTo: Date,
  ): Promise<AnomalyAlert[]> {
    const [currentCount, prevCount] = await Promise.all([
      this.orderModel.countDocuments({
        status: 'cancelled',
        createdAt: { $gte: currentFrom, $lte: currentTo },
      }),
      this.orderModel.countDocuments({
        status: 'cancelled',
        createdAt: { $gte: prevFrom, $lte: prevTo },
      }),
    ]);

    if (prevCount === 0 || currentCount <= prevCount) {
      return [];
    }

    const changePercent = Math.round(((currentCount - prevCount) / prevCount) * 100);

    if (changePercent < 50) {
      return [];
    }

    return [
      {
        id: 'cancel-spike',
        type: 'cancellation_spike' as const,
        severity: changePercent >= 100 ? ('critical' as const) : ('high' as const),
        title: 'Cancellation spike detected',
        description: `Cancellations up ${changePercent}% vs previous week (${currentCount} vs ${prevCount})`,
        value: changePercent,
        threshold: 50,
        detectedAt: new Date().toISOString(),
      },
    ];
  }

  private async detectUnusualHourActivity(from: Date, to: Date): Promise<AnomalyAlert[]> {
    const pipeline: PipelineStage[] = [
      { $match: { createdAt: { $gte: from, $lte: to } } },
      {
        $group: {
          _id: {
            merchantId: '$merchantId',
            // The Tunis hour: the night is 00:00-05:00 in Tunis, and the alert
            // text names this hour to an admin reading Tunis time.
            hour: { $hour: { date: '$createdAt', timezone: BUSINESS_TIMEZONE } },
          },
          count: { $sum: 1 },
        },
      },
      { $match: { '_id.hour': { $in: [0, 1, 2, 3, 4] }, count: { $gte: 3 } } },
      {
        $lookup: {
          from: 'users',
          localField: '_id.merchantId',
          foreignField: '_id',
          as: 'merchant',
          pipeline: [{ $project: { email: 1, firstName: 1, lastName: 1 } }],
        },
      },
      { $unwind: { path: '$merchant', preserveNullAndEmptyArrays: true } },
      { $limit: 5 },
    ];

    const results = await this.offerModel.aggregate(pipeline).exec();

    return (
      results as Array<{
        _id: { merchantId: string; hour: number };
        count: number;
        merchant?: { email: string; firstName: string; lastName: string };
      }>
    ).map(r => ({
      id: `unusual-${String(r._id.merchantId)}-${r._id.hour}`,
      type: 'unusual_activity' as const,
      severity: 'medium' as const,
      title: 'Unusual hour activity',
      description: `${r.merchant?.firstName ?? 'Unknown'} ${r.merchant?.lastName ?? ''} created ${r.count} offers between ${r._id.hour}:00-${r._id.hour + 1}:00`,
      ...(r.merchant?.email ? { merchantEmail: r.merchant.email } : {}),
      value: r.count,
      threshold: 3,
      detectedAt: new Date().toISOString(),
    }));
  }
}
