import { UserRole } from '@foodwaste/shared';
import {
  Injectable,
  Logger,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

// Import schemas
import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { SalesPeriod } from '../../merchant-sales/merchant-sales.period';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { Offer, OfferDocument } from '../../offers/schemas/offer.schema';
import { FULFILLED_STATUSES } from '../../orders/constants/fulfilled-statuses.constant';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { Payment, PaymentDocument, PaymentStatus } from '../../payments/schemas/payment.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  FOOD_IMPACT_COEFFICIENTS,
  OFFER_TYPE_MULTIPLIERS,
  SUSTAINABILITY_FACTORS,
  WEIGHT_ESTIMATION_RULES,
  CALCULATION_THRESHOLDS,
  SUSTAINABILITY_CACHE_TTL,
} from '../constants/sustainability.constants';
import {
  BusinessMetricsRequestDto,
  UserAnalyticsRequestDto,
  AnalyticsFiltersDto,
  AggregationOptionsDto,
} from '../dto/analytics.dto';
import {
  BusinessMetrics,
  UserAnalytics,
  RealTimeMetrics,
  AnalyticsFilters,
  AggregationOptions,
  CacheStatistics,
  MetricValue,
  ResolvedPeriodFlag,
} from '../interfaces/analytics.interface';
import { CacheService } from '../../common/services/cache.service';
import { resolveEstablishmentScope } from '../../establishments/utils/establishment-scope.util';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import { AnalyticsCache, AnalyticsCacheDocument } from '../schemas/analytics-cache.schema';
import { AnalyticsUtil } from '../utils/analytics.util';

import { appError } from '../../common/errors';
interface TotalUsersAggregationResult {
  total: number;
}

interface ActiveUsersAggregationResult {
  active: number;
}

interface NewUsersAggregationResult {
  new: number;
}

interface UsersByRoleAggregationResult {
  _id: string;
  count: number;
}

interface UserGrowthAggregationResult {
  _id: string;
  count: number;
}

interface UserLocationAggregationResult {
  _id: {
    city: string;
    country: string;
  };
  count: number;
  coordinates?: number[] | null;
}

interface RevenueTodayAggregationResult {
  total: number;
}

interface OrderMetricsAggregationResult {
  totalOrders: number;
  completedOrders: number;
}

interface SustainabilityAggregationResult {
  totalOrders: number;
  totalFoodSaved: number;
  totalCarbonReduced: number;
  totalWaterSaved: number;
  totalPackagingSaved: number;
  totalEnergySaved: number;
}

interface CacheCategoryAggregationResult {
  _id: string | null;
  count: number;
}

interface CacheHitRatesAggregationResult {
  totalHits: number;
  totalRequests: number;
  avgHitCount: number | null;
}

interface CacheMemoryAggregationResult {
  totalSize: number;
  count: number;
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly cacheEnabled: boolean;
  private readonly defaultCacheTTL: number = 15 * 60 * 1000; // 15 minutes

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Payment.name) private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(AnalyticsCache.name) private readonly cacheModel: Model<AnalyticsCacheDocument>,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
    private readonly redisCache: CacheService,
    private readonly merchantSalesService: MerchantSalesService,
  ) {
    this.cacheEnabled = this.configService.get<boolean>('ANALYTICS_CACHE_ENABLED', true);
    void this._convertAggregationToInterface;
    void this._estimateWeightWithRules;
  }

  // ==================== Authorization Scoping ====================

  /**
   * Resolves which establishment IDs a MERCHANT/LOCATION_MANAGER caller is
   * actually allowed to see business metrics for, ignoring anything in the
   * request that isn't theirs.
   *
   * `POST /analytics/business-metrics` used to pass the client-supplied
   * `establishmentIds` straight into the match pipeline with no ownership
   * check, and treated an *empty* list as "no filter" (platform-wide data) —
   * a merchant with no `activeEstablishmentId` set saw every merchant's
   * revenue. Both are closed here: the caller can never expand past what they
   * own, and "owns nothing yet" resolves to an explicit empty result
   * (handled by the controller), never to an unfiltered query.
   *
   * LOCATION_MANAGER is scoped to their single assigned establishment,
   * ignoring any establishmentIds the request supplied — a location manager
   * has exactly one establishment by construction.
   *
   * The rule itself lives in `resolveEstablishmentScope`, shared with the
   * review analytics, so the two cannot drift. Only merchants and location
   * managers reach these routes; any other role resolves to none here,
   * never to the "every establishment" scope staff get elsewhere.
   */
  async resolveEffectiveEstablishmentIds(
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId: string | null,
    requestedEstablishmentIds: string[] | undefined,
  ): Promise<string[]> {
    if (userRole !== UserRole.MERCHANT && userRole !== UserRole.LOCATION_MANAGER) {
      return [];
    }
    const scope = await resolveEstablishmentScope(
      this.establishmentModel,
      { userId, role: userRole, assignedEstablishmentId },
      requestedEstablishmentIds,
    );
    return scope ?? [];
  }

  /** Zero-valued response for a caller whose effective establishment set is empty. */
  emptyBusinessMetrics(): BusinessMetrics {
    const zero: MetricValue = { value: 0, trend: 'stable' };
    return {
      totalEarnings: zero,
      totalOrders: zero,
      averageFoodValue: zero,
      conversionRate: zero,
      customerAcquisitionCost: zero,
      customerLifetimeValue: zero,
      foodWasteSaved: zero,
      carbonFootprintReduced: zero,
      waterSaved: zero,
      packagingSaved: zero,
      energySaved: zero,
    };
  }

  // ==================== DTO Conversion Helpers ====================

  private convertFiltersToInterface(filtersDto: AnalyticsFiltersDto): AnalyticsFilters {
    return {
      dateRange: {
        startDate: new Date(filtersDto.dateRange.startDate),
        endDate: new Date(filtersDto.dateRange.endDate),
      },
      granularity: filtersDto.granularity,
      establishmentIds: filtersDto.establishmentIds,
      userIds: filtersDto.userIds,
      categories: filtersDto.categories,
      locations: filtersDto.locations,
      userRoles: filtersDto.userRoles,
      establishmentTypes: filtersDto.establishmentTypes,
      orderStatuses: filtersDto.orderStatuses,
      paymentMethods: filtersDto.paymentMethods,
      minOrderValue: filtersDto.minOrderValue,
      maxOrderValue: filtersDto.maxOrderValue,
    };
  }

  private _convertAggregationToInterface(
    aggregationDto?: AggregationOptionsDto,
  ): AggregationOptions | undefined {
    if (!aggregationDto) {
      return undefined;
    }

    return {
      groupBy: aggregationDto.groupBy,
      sortBy: aggregationDto.sortBy,
      sortOrder: aggregationDto.sortOrder,
      limit: aggregationDto.limit,
      offset: aggregationDto.offset,
      includeProjections: aggregationDto.includeProjections,
      includeComparisons: aggregationDto.includeComparisons,
    };
  }

  async getBusinessMetrics(
    request: BusinessMetricsRequestDto & ResolvedPeriodFlag,
  ): Promise<BusinessMetrics> {
    try {
      const cacheKey = this.generateCacheKey('business_metrics', this.serializeForCache(request));

      // Try cache first
      if (this.cacheEnabled) {
        const cached = await this.getFromCache<BusinessMetrics>(cacheKey);
        if (cached) {
          this.logger.log('Returning cached business metrics');
          return cached;
        }
      }

      this.logger.log('Computing business metrics');
      const startTime = Date.now();

      // Convert and validate filters. `resolvedFromPeriod` is never a DTO
      // field - only the controller can set it, on a range it resolved
      // itself (see ResolvedPeriodFlag) - so neither check can be bypassed by
      // client input, only by the server's own `period` handling. A
      // server-resolved `today` at exactly Tunis midnight has `from === to`;
      // that zero-width instant must not fail "start before end" (A6).
      const filters = this.convertFiltersToInterface(request.filters);
      const validationErrors = AnalyticsUtil.validateAnalyticsFilters(filters, {
        skipMaxRangeCheck: request.resolvedFromPeriod === true,
        allowZeroWidthRange: request.resolvedFromPeriod === true,
      });
      if (validationErrors.length > 0) {
        throw new BadRequestException(
          appError('INVALID_FILTERS', { details: String(validationErrors.join(', ')) }),
        );
      }

      // Get comparison period if needed
      const comparisonRange =
        request.options?.includeComparisons === true
          ? AnalyticsUtil.getComparisonDateRange(filters.dateRange, filters.granularity)
          : null;

      // Parallel execution of metrics calculations. The current period
      // carries the real preset (when the caller resolved one) into the
      // shared-earnings diagnostics; the comparison window is always a
      // synthetic range, never a named preset, so it stays 'custom', and
      // never reports (A4) - the merchant cannot see this window at all.
      const [currentMetrics, previousMetrics, sustainabilityData] = await Promise.all([
        this.calculateCurrentBusinessMetrics(filters, request.period),
        comparisonRange
          ? this.calculateCurrentBusinessMetrics(
              { ...filters, dateRange: comparisonRange },
              undefined,
              false,
            )
          : Promise.resolve(null),
        request.includeSustainability === true
          ? this.calculateSustainabilityMetrics(filters)
          : Promise.resolve(null),
      ]);

      // Build result
      const result: BusinessMetrics = {
        totalEarnings: AnalyticsUtil.calculateMetricValue(
          currentMetrics.totalEarnings,
          previousMetrics?.totalEarnings,
        ),
        totalOrders: AnalyticsUtil.calculateMetricValue(
          currentMetrics.totalOrders,
          previousMetrics?.totalOrders,
        ),
        averageFoodValue: AnalyticsUtil.calculateMetricValue(
          currentMetrics.averageFoodValue,
          previousMetrics?.averageFoodValue,
        ),
        conversionRate: AnalyticsUtil.calculateMetricValue(
          currentMetrics.conversionRate,
          previousMetrics?.conversionRate,
        ),
        customerAcquisitionCost: AnalyticsUtil.calculateMetricValue(
          currentMetrics.customerAcquisitionCost,
          previousMetrics?.customerAcquisitionCost,
        ),
        customerLifetimeValue: AnalyticsUtil.calculateMetricValue(
          currentMetrics.customerLifetimeValue,
          previousMetrics?.customerLifetimeValue,
        ),
        foodWasteSaved: AnalyticsUtil.calculateMetricValue(
          sustainabilityData?.foodSaved ?? 0,
          undefined,
        ),
        carbonFootprintReduced: AnalyticsUtil.calculateMetricValue(
          sustainabilityData?.carbonReduced ?? 0,
          undefined,
        ),
        waterSaved: AnalyticsUtil.calculateMetricValue(
          sustainabilityData?.waterSaved ?? 0,
          undefined,
        ),
        packagingSaved: AnalyticsUtil.calculateMetricValue(
          sustainabilityData?.packagingSaved ?? 0,
          undefined,
        ),
        energySaved: AnalyticsUtil.calculateMetricValue(
          sustainabilityData?.energySaved ?? 0,
          undefined,
        ),
      };

      // Cache the result
      if (this.cacheEnabled) {
        await this.saveToCache(cacheKey, result, 'business', Date.now() - startTime);
      }

      // Emit analytics event
      this.eventEmitter.emit('analytics.business_metrics.calculated', {
        filters: request.filters,
        computationTime: Date.now() - startTime,
      });

      return result;
    } catch (error) {
      this.logger.error('Failed to calculate business metrics:', error);
      if (error instanceof BadRequestException) {
        throw error;
      }
      throw new InternalServerErrorException(appError('ANALYTICS_FAILED'));
    }
  }

  // ==================== User Analytics ====================

  async getUserAnalytics(request: UserAnalyticsRequestDto): Promise<UserAnalytics> {
    try {
      const cacheKey = this.generateCacheKey('user_analytics', this.serializeForCache(request));

      if (this.cacheEnabled) {
        const cached = await this.getFromCache<UserAnalytics>(cacheKey);
        if (cached) {
          return cached;
        }
      }

      this.logger.log('Computing user analytics');
      const startTime = Date.now();

      // Convert and validate filters
      const filters = this.convertFiltersToInterface(request.filters);
      const validationErrors = AnalyticsUtil.validateAnalyticsFilters(filters);
      if (validationErrors.length > 0) {
        throw new BadRequestException(
          appError('INVALID_FILTERS', { details: String(validationErrors.join(', ')) }),
        );
      }

      const matchPipeline = AnalyticsUtil.createMatchPipeline(filters);
      const dateGroupPipeline = AnalyticsUtil.getDateGroupingPipeline(
        filters.granularity,
        'createdAt',
      );

      // Aggregation pipelines
      const [
        totalUsersResult,
        activeUsersResult,
        newUsersResult,
        usersByRoleResult,
        userGrowthResult,
        locationDataResult,
      ] = await Promise.all([
        // Total users
        this.userModel.aggregate<TotalUsersAggregationResult>([
          ...matchPipeline,
          { $count: 'total' },
        ]),

        // Active users (users with recent orders)
        this.userModel.aggregate<ActiveUsersAggregationResult>([
          ...matchPipeline,
          {
            $lookup: {
              from: 'orders',
              localField: '_id',
              foreignField: 'userId',
              as: 'recentOrders',
              pipeline: [
                {
                  $match: {
                    createdAt: {
                      $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), // Last 30 days
                    },
                  },
                },
              ],
            },
          },
          { $match: { 'recentOrders.0': { $exists: true } } },
          { $count: 'active' },
        ]),

        // New users in period
        this.userModel.aggregate<NewUsersAggregationResult>([...matchPipeline, { $count: 'new' }]),

        // Users by role
        this.userModel.aggregate<UsersByRoleAggregationResult>([
          ...matchPipeline,
          {
            $group: {
              _id: '$role',
              count: { $sum: 1 },
            },
          },
        ]),

        // User growth time series
        this.userModel.aggregate<UserGrowthAggregationResult>([
          ...matchPipeline,
          ...dateGroupPipeline,
          {
            $group: {
              _id: '$dateKey',
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ]),

        // Location data if requested
        request.includeLocationData === true
          ? this.userModel.aggregate<UserLocationAggregationResult>([
              ...matchPipeline,
              {
                $match: {
                  'address.city': { $exists: true },
                  'address.country': { $exists: true },
                },
              },
              {
                $group: {
                  _id: {
                    city: '$address.city',
                    country: '$address.country',
                  },
                  count: { $sum: 1 },
                  coordinates: { $first: '$address.coordinates.coordinates' },
                },
              },
              { $sort: { count: -1 } },
            ])
          : Promise.resolve<UserLocationAggregationResult[]>([]),
      ]);

      // Process results
      const totalUsers = totalUsersResult[0]?.total ?? 0;
      const activeUsers = activeUsersResult[0]?.active ?? 0;
      const newUsers = newUsersResult[0]?.new ?? 0;

      const usersByRole: Record<string, number> = {};
      usersByRoleResult.forEach(item => {
        usersByRole[item._id] = item.count;
      });

      const usersByLocation = locationDataResult.map(item => ({
        city: item._id.city,
        country: item._id.country,
        count: item.count,
        ...(Array.isArray(item.coordinates) && item.coordinates.length >= 2
          ? { coordinates: [item.coordinates[0], item.coordinates[1]] as [number, number] }
          : {}),
      }));

      const userGrowthSeries = AnalyticsUtil.generateTimeSeries(
        userGrowthResult.map(item => ({
          dateKey: item._id,
          value: item.count,
        })),
        filters.dateRange,
        filters.granularity,
      );

      // Calculate retention and churn (simplified for this example)
      const retentionRate = totalUsers > 0 ? (activeUsers / totalUsers) * 100 : 0;
      const churnRate = 100 - retentionRate;

      const result: UserAnalytics = {
        totalUsers: AnalyticsUtil.calculateMetricValue(totalUsers),
        activeUsers: AnalyticsUtil.calculateMetricValue(activeUsers),
        newUsers: AnalyticsUtil.calculateMetricValue(newUsers),
        retentionRate: AnalyticsUtil.calculateMetricValue(retentionRate),
        churnRate: AnalyticsUtil.calculateMetricValue(churnRate),
        usersByRole,
        usersByLocation,
        userGrowthSeries,
      };

      // Cache the result
      if (this.cacheEnabled) {
        await this.saveToCache(cacheKey, result, 'user', Date.now() - startTime);
      }

      return result;
    } catch (error) {
      this.logger.error('Failed to calculate user analytics:', error);
      if (error instanceof BadRequestException) {
        throw error;
      }
      throw new InternalServerErrorException(appError('ANALYTICS_FAILED'));
    }
  }

  // ==================== Real-time Metrics ====================

  async getRealTimeMetrics(): Promise<RealTimeMetrics> {
    const result = await this.redisCache.getOrSet(
      'analytics:realtime',
      async () => {
        const metrics = await this.fetchRealTimeMetrics();
        return metrics;
      },
      30,
    );
    return result;
  }

  private async fetchRealTimeMetrics(): Promise<RealTimeMetrics> {
    try {
      const now = new Date();
      // Today in Tunis. `new Date(y, m, d)` read the server's zone (UTC in
      // production), which starts the Tunis day an hour late.
      const todayStart = TimezoneUtil.getStartOfDay(now);

      const [
        activeUsersResult,
        ordersTodayResult,
        revenueTodayResult,
        activeOffersResult,
        pendingOrdersResult,
      ] = await Promise.all([
        // Active users (last 15 minutes)
        this.userModel.countDocuments({
          lastLoginAt: {
            $gte: new Date(now.getTime() - 15 * 60 * 1000),
          },
        }),

        // Orders today
        this.orderModel.countDocuments({
          createdAt: { $gte: todayStart },
        }),

        // Revenue today
        this.paymentModel.aggregate<RevenueTodayAggregationResult>([
          {
            $match: {
              createdAt: { $gte: todayStart },
              // 'paid' was never a PaymentStatus value — this matched zero
              // documents, so "revenue today" was permanently 0. EARNED/
              // COMPLETED is the same "money actually landed" filter used by
              // getAdminPaymentStats (admin/services/payment-management.service.ts).
              status: { $in: [PaymentStatus.EARNED, PaymentStatus.COMPLETED] },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: '$amount' },
            },
          },
        ]),

        // Active offers
        this.offerModel.countDocuments({
          status: 'active',
          availableUntil: { $gte: now },
        }),

        // Pending orders
        this.orderModel.countDocuments({
          status: 'pending',
        }),
      ]);

      const revenueToday = revenueTodayResult[0]?.total ?? 0;

      return {
        activeUsers: activeUsersResult,
        ordersToday: ordersTodayResult,
        revenueToday,
        activeOffers: activeOffersResult,
        pendingOrders: pendingOrdersResult,
        systemHealth: {
          responseTime: 50, // This would come from monitoring
          errorRate: 0.1, // This would come from monitoring
          uptime: 99.9, // This would come from monitoring
        },
        lastUpdated: now,
      };
    } catch (error) {
      this.logger.error('Failed to get real-time metrics:', error);
      throw new InternalServerErrorException(appError('ANALYTICS_FAILED'));
    }
  }

  // ==================== Private Helper Methods ====================

  /**
   * `diagnosticsPeriod` labels the integrity report (unverified/case-3
   * orders) if this range has one - the real preset (e.g. `month`, `all`)
   * for the current period, `'custom'` (the default) for a genuinely custom
   * range or the synthetic comparison window, which is never itself a named
   * preset. It affects nothing about the calculation - see
   * `MerchantSalesService.reportUnverified`.
   *
   * `report` (default `true`) is `false` only for the comparison window
   * (Task 17, A4): a verifying order the merchant never sees on screen (it is
   * outside their selected period) must not page anyone a second time for the
   * same underlying order the current-period call already reported.
   */
  private async calculateCurrentBusinessMetrics(
    filters: AnalyticsFilters,
    diagnosticsPeriod?: SalesPeriod,
    report = true,
  ) {
    const matchPipeline = AnalyticsUtil.createMatchPipeline(filters);

    const [orderResult, earnings] = await Promise.all([
      this.orderModel.aggregate<OrderMetricsAggregationResult>([
        ...matchPipeline,
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            completedOrders: {
              $sum: { $cond: [{ $in: ['$status', [...FULFILLED_STATUSES]] }, 1, 0] },
            },
          },
        },
      ]),
      // The single earnings calculation shared with the Dashboard and
      // Payments (Analytics on the same periods and the same calculation) -
      // food only, never `pricing.total`/`pricing.deliveryFee`. The caller's
      // `establishmentIds` is already narrowed to what they own by the
      // controller before this is ever reached.
      this.merchantSalesService.summaryForRange(
        { kind: 'establishments', establishmentIds: filters.establishmentIds ?? [] },
        { from: filters.dateRange.startDate, to: filters.dateRange.endDate },
        diagnosticsPeriod,
        { report },
      ),
    ]);

    const totalOrders = orderResult[0]?.totalOrders ?? 0;
    const completedOrders = orderResult[0]?.completedOrders ?? 0;
    const totalEarnings = earnings.total.earned;
    // Food price after the offer discount, per completed order, over the same
    // Earnings population. Not earnings per order, not the customer total.
    const averageFoodValue =
      earnings.total.orders > 0 ? earnings.total.foodValue / earnings.total.orders : 0;

    return {
      totalEarnings,
      totalOrders,
      averageFoodValue,
      conversionRate: totalOrders > 0 ? (completedOrders / totalOrders) * 100 : 0,
      customerAcquisitionCost: 0, // Would require marketing spend data
      customerLifetimeValue: 0, // Would require advanced calculation
    };
  }

  private async calculateSustainabilityMetrics(filters: AnalyticsFilters): Promise<{
    foodSaved: number;
    carbonReduced: number;
    waterSaved: number;
    packagingSaved: number;
    energySaved: number;
    totalOrders: number;
  }> {
    try {
      this.logger.debug('Starting sustainability metrics calculation');
      const startTime = Date.now();

      // Validate calculation thresholds
      const dateRangeDays = Math.ceil(
        (filters.dateRange.endDate.getTime() - filters.dateRange.startDate.getTime()) /
          (1000 * 60 * 60 * 24),
      );

      if (dateRangeDays <= 0) {
        this.logger.warn('Invalid date range for sustainability calculation');
        return {
          foodSaved: 0,
          carbonReduced: 0,
          waterSaved: 0,
          packagingSaved: 0,
          energySaved: 0,
          totalOrders: 0,
        };
      }

      // Check cache first
      if (this.cacheEnabled) {
        const cacheKey = this.getSustainabilityCacheKey(filters);
        const cached = await this.getFromCache<{
          foodSaved: number;
          carbonReduced: number;
          waterSaved: number;
          packagingSaved: number;
          energySaved: number;
          totalOrders: number;
        }>(cacheKey);

        if (cached) {
          this.logger.debug('Returning cached sustainability metrics');
          return cached;
        }
      }

      // Create aggregation pipeline for completed orders with offers data
      const matchPipeline = AnalyticsUtil.createMatchPipeline(filters);

      // Build comprehensive aggregation pipeline
      const sustainabilityPipeline = [
        ...matchPipeline,
        {
          $match: {
            status: { $in: FULFILLED_STATUSES }, // Only orders that reached the customer
            paymentStatus: 'paid',
          },
        },
        // Unwind order items to process each item separately
        { $unwind: '$items' },
        // Lookup offer details for each item
        {
          $lookup: {
            from: 'offers',
            localField: 'items.offerId',
            foreignField: '_id',
            as: 'offerDetails',
            pipeline: [
              {
                $project: {
                  categories: 1,
                  type: 1,
                  estimatedWeight: 1,
                  description: 1,
                  title: 1,
                },
              },
            ],
          },
        },
        { $unwind: { path: '$offerDetails', preserveNullAndEmptyArrays: true } },
        // Project calculated fields for sustainability metrics
        {
          $project: {
            orderId: '$_id',
            quantity: '$items.quantity',
            totalPrice: '$items.totalPrice',
            originalPrice: '$items.originalPrice',
            discountAmount: '$items.discountAmount',
            categories: { $ifNull: ['$offerDetails.categories', []] },
            offerType: { $ifNull: ['$offerDetails.type', 'specific_items'] },
            estimatedWeight: { $ifNull: ['$offerDetails.estimatedWeight', ''] },
            description: { $ifNull: ['$offerDetails.description', ''] },
            title: { $ifNull: ['$offerDetails.title', ''] },
            createdAt: 1,
          },
        },
        // Add calculated sustainability fields with enhanced weight estimation
        {
          $addFields: {
            // The weight of one unit and where it came from: `{ kg, stated }`.
            // `stated` is a figure the merchant wrote (weight field,
            // description, title) and kept by the sanity range; otherwise
            // the category estimate. Only an estimate takes the type
            // multiplier below.
            itemWeight: {
              $let: {
                vars: {
                  // Try to parse weight from estimatedWeight field
                  parsedWeight: {
                    $regexFind: {
                      input: '$estimatedWeight',
                      regex: /(\d+(?:\.\d+)?)\s*(kg|g|gram|grams|kilogram|kilograms)/i,
                    },
                  },
                  // Try to parse weight from description
                  parsedDescriptionWeight: {
                    $regexFind: {
                      input: '$description',
                      regex: /(\d+(?:\.\d+)?)\s*(kg|g|gram|grams|kilogram|kilograms)/i,
                    },
                  },
                  // Try to parse weight from title
                  parsedTitleWeight: {
                    $regexFind: {
                      input: '$title',
                      regex: /(\d+(?:\.\d+)?)\s*(kg|g|gram|grams|kilogram|kilograms)/i,
                    },
                  },
                  // Get category-based weight estimation
                  categoryWeight: {
                    $cond: {
                      if: { $gt: [{ $size: '$categories' }, 0] },
                      then: {
                        $switch: {
                          branches: [
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /meat|beef|pork|chicken|lamb/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.meat.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /fish|seafood|salmon|tuna/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.fish.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /dairy|milk|cheese|yogurt/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.dairy.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /egg/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.eggs.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /bread|bakery/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.bread.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /rice|grain|cereal/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.rice.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /pasta/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.pasta.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /vegetable|salad|greens/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.vegetables.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /fruit|apple|banana|orange/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.fruits.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /prepared|meal|dinner|lunch/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.prepared_meals.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /dessert|cake|pastry|sweet/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.desserts.avgWeight,
                            },
                            {
                              case: {
                                $regexMatch: {
                                  input: { $arrayElemAt: ['$categories', 0] },
                                  regex: /beverage|drink|coffee|tea|juice/i,
                                },
                              },
                              then: FOOD_IMPACT_COEFFICIENTS.beverages.avgWeight,
                            },
                          ],
                          default: FOOD_IMPACT_COEFFICIENTS.default.avgWeight,
                        },
                      },
                      else: FOOD_IMPACT_COEFFICIENTS.default.avgWeight,
                    },
                  },
                },
                in: {
                  // Priority order: estimatedWeight > description > title > category
                  $let: {
                    vars: {
                      weightFromEstimated: {
                        $cond: {
                          if: { $ne: ['$$parsedWeight', null] },
                          then: {
                            $let: {
                              vars: {
                                weightValue: {
                                  $toDouble: { $arrayElemAt: ['$$parsedWeight.captures', 0] },
                                },
                                unit: {
                                  $toLower: { $arrayElemAt: ['$$parsedWeight.captures', 1] },
                                },
                              },
                              in: {
                                $cond: {
                                  if: { $regexMatch: { input: '$$unit', regex: /^g/ } },
                                  then: { $divide: ['$$weightValue', 1000] },
                                  else: '$$weightValue',
                                },
                              },
                            },
                          },
                          else: null,
                        },
                      },
                      weightFromDescription: {
                        $cond: {
                          if: { $ne: ['$$parsedDescriptionWeight', null] },
                          then: {
                            $let: {
                              vars: {
                                weightValue: {
                                  $toDouble: {
                                    $arrayElemAt: ['$$parsedDescriptionWeight.captures', 0],
                                  },
                                },
                                unit: {
                                  $toLower: {
                                    $arrayElemAt: ['$$parsedDescriptionWeight.captures', 1],
                                  },
                                },
                              },
                              in: {
                                $cond: {
                                  if: { $regexMatch: { input: '$$unit', regex: /^g/ } },
                                  then: { $divide: ['$$weightValue', 1000] },
                                  else: '$$weightValue',
                                },
                              },
                            },
                          },
                          else: null,
                        },
                      },
                      weightFromTitle: {
                        $cond: {
                          if: { $ne: ['$$parsedTitleWeight', null] },
                          then: {
                            $let: {
                              vars: {
                                weightValue: {
                                  $toDouble: { $arrayElemAt: ['$$parsedTitleWeight.captures', 0] },
                                },
                                unit: {
                                  $toLower: { $arrayElemAt: ['$$parsedTitleWeight.captures', 1] },
                                },
                              },
                              in: {
                                $cond: {
                                  if: { $regexMatch: { input: '$$unit', regex: /^g/ } },
                                  then: { $divide: ['$$weightValue', 1000] },
                                  else: '$$weightValue',
                                },
                              },
                            },
                          },
                          else: null,
                        },
                      },
                    },
                    in: {
                      // The first figure written down, kept only inside the
                      // sanity range; otherwise the category estimate.
                      $let: {
                        vars: {
                          statedWeight: {
                            $cond: {
                              if: { $ne: ['$$weightFromEstimated', null] },
                              then: '$$weightFromEstimated',
                              else: {
                                $cond: {
                                  if: { $ne: ['$$weightFromDescription', null] },
                                  then: '$$weightFromDescription',
                                  else: '$$weightFromTitle',
                                },
                              },
                            },
                          },
                        },
                        in: {
                          // No figure (null) fails the range test by itself:
                          // MongoDB orders null below every number.
                          $cond: {
                            if: {
                              $and: [
                                {
                                  $gte: [
                                    '$$statedWeight',
                                    CALCULATION_THRESHOLDS.minReasonableWeightPerItem,
                                  ],
                                },
                                {
                                  $lte: [
                                    '$$statedWeight',
                                    CALCULATION_THRESHOLDS.maxReasonableWeightPerItem,
                                  ],
                                },
                              ],
                            },
                            then: { kg: '$$statedWeight', stated: true },
                            else: { kg: '$$categoryWeight', stated: false },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        // The type multiplier turns a category's one-item estimate into a bag.
        // A stated weight is already the weight of one unit (one bag), so it
        // is never multiplied: 1.5 kg x 2 bags is 3 kg.
        {
          $addFields: {
            offerMultiplier: {
              $cond: {
                if: '$itemWeight.stated',
                then: 1,
                else: {
                  $switch: {
                    branches: [
                      {
                        case: { $eq: ['$offerType', 'surprise_bag'] },
                        then: OFFER_TYPE_MULTIPLIERS.surprise_bag,
                      },
                      {
                        case: { $eq: ['$offerType', 'meal_deal'] },
                        then: OFFER_TYPE_MULTIPLIERS.meal_deal,
                      },
                      {
                        case: { $eq: ['$offerType', 'specific_items'] },
                        then: OFFER_TYPE_MULTIPLIERS.specific_items,
                      },
                    ],
                    default: OFFER_TYPE_MULTIPLIERS.specific_items,
                  },
                },
              },
            },
          },
        },
        // Calculate final metrics
        {
          $addFields: {
            totalWeight: {
              $multiply: ['$itemWeight.kg', '$quantity', '$offerMultiplier'],
            },
            // Get impact coefficients based on primary category
            impactCoefficients: {
              $let: {
                vars: {
                  primaryCategory: { $arrayElemAt: ['$categories', 0] },
                },
                in: {
                  $switch: {
                    branches: [
                      {
                        case: {
                          $regexMatch: {
                            input: '$$primaryCategory',
                            regex: /meat|beef|pork|chicken|lamb/i,
                          },
                        },
                        then: {
                          carbon: FOOD_IMPACT_COEFFICIENTS.meat.carbonFootprint,
                          water: FOOD_IMPACT_COEFFICIENTS.meat.waterFootprint,
                        },
                      },
                      {
                        case: {
                          $regexMatch: { input: '$$primaryCategory', regex: /fish|seafood/i },
                        },
                        then: {
                          carbon: FOOD_IMPACT_COEFFICIENTS.fish.carbonFootprint,
                          water: FOOD_IMPACT_COEFFICIENTS.fish.waterFootprint,
                        },
                      },
                      {
                        case: {
                          $regexMatch: { input: '$$primaryCategory', regex: /dairy|milk|cheese/i },
                        },
                        then: {
                          carbon: FOOD_IMPACT_COEFFICIENTS.dairy.carbonFootprint,
                          water: FOOD_IMPACT_COEFFICIENTS.dairy.waterFootprint,
                        },
                      },
                      {
                        case: {
                          $regexMatch: { input: '$$primaryCategory', regex: /vegetable|salad/i },
                        },
                        then: {
                          carbon: FOOD_IMPACT_COEFFICIENTS.vegetables.carbonFootprint,
                          water: FOOD_IMPACT_COEFFICIENTS.vegetables.waterFootprint,
                        },
                      },
                      {
                        case: { $regexMatch: { input: '$$primaryCategory', regex: /fruit/i } },
                        then: {
                          carbon: FOOD_IMPACT_COEFFICIENTS.fruits.carbonFootprint,
                          water: FOOD_IMPACT_COEFFICIENTS.fruits.waterFootprint,
                        },
                      },
                    ],
                    default: {
                      carbon: FOOD_IMPACT_COEFFICIENTS.default.carbonFootprint,
                      water: FOOD_IMPACT_COEFFICIENTS.default.waterFootprint,
                    },
                  },
                },
              },
            },
          },
        },
        // Calculate individual environmental impacts
        {
          $addFields: {
            carbonImpact: { $multiply: ['$totalWeight', '$impactCoefficients.carbon'] },
            waterImpact: { $multiply: ['$totalWeight', '$impactCoefficients.water'] },
            packagingImpact: {
              $multiply: ['$totalWeight', SUSTAINABILITY_FACTORS.packagingReduction],
            },
            energyImpact: { $multiply: ['$totalWeight', SUSTAINABILITY_FACTORS.energySavings] },
          },
        },
        // Group by order to avoid double counting, then sum all metrics
        {
          $group: {
            _id: '$orderId',
            totalWeight: { $sum: '$totalWeight' },
            carbonImpact: { $sum: '$carbonImpact' },
            waterImpact: { $sum: '$waterImpact' },
            packagingImpact: { $sum: '$packagingImpact' },
            energyImpact: { $sum: '$energyImpact' },
          },
        },
        // Final aggregation
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            totalFoodSaved: { $sum: '$totalWeight' },
            totalCarbonReduced: { $sum: '$carbonImpact' },
            totalWaterSaved: { $sum: '$waterImpact' },
            totalPackagingSaved: { $sum: '$packagingImpact' },
            totalEnergySaved: { $sum: '$energyImpact' },
          },
        },
      ];

      // Execute the aggregation
      const [result] =
        await this.orderModel.aggregate<SustainabilityAggregationResult>(sustainabilityPipeline);

      // Process results with fallbacks and threshold validation
      const totalOrders = result?.totalOrders ?? 0;

      // Apply minimum calculation thresholds
      if (totalOrders < CALCULATION_THRESHOLDS.minOrdersForCalculation) {
        this.logger.debug(`Insufficient orders for meaningful calculation: ${totalOrders}`);
        return {
          foodSaved: 0,
          carbonReduced: 0,
          waterSaved: 0,
          packagingSaved: 0,
          energySaved: 0,
          totalOrders,
        };
      }

      const foodSaved = Math.max(0, result?.totalFoodSaved ?? 0);
      const carbonReduced = Math.max(0, result?.totalCarbonReduced ?? 0);
      const waterSaved = Math.max(0, result?.totalWaterSaved ?? 0);
      const packagingSaved = Math.max(0, result?.totalPackagingSaved ?? 0);
      const energySaved = Math.max(0, result?.totalEnergySaved ?? 0);

      // Additional environmental calculations
      const disposalEmissionsSaved = foodSaved * SUSTAINABILITY_FACTORS.disposalEmissions;
      const totalCarbonWithDisposal = carbonReduced + disposalEmissionsSaved;

      const computationTime = Date.now() - startTime;
      this.logger.debug(
        `Sustainability metrics calculated in ${computationTime}ms for ${totalOrders} orders`,
      );

      // Log calculation insights for debugging and optimization
      const avgFoodPerOrder = totalOrders > 0 ? foodSaved / totalOrders : 0;
      const avgCarbonPerKg = foodSaved > 0 ? carbonReduced / foodSaved : 0;
      this.logger.debug(
        `Sustainability insights: avg food per order: ${avgFoodPerOrder.toFixed(2)}kg, avg carbon per kg: ${avgCarbonPerKg.toFixed(2)}kg CO2`,
      );

      // Emit sustainability calculation event
      this.eventEmitter.emit('analytics.sustainability.calculated', {
        filters,
        totalOrders,
        foodSaved,
        carbonReduced: totalCarbonWithDisposal,
        waterSaved,
        computationTime,
      });

      const finalResult = {
        foodSaved: Math.round(foodSaved * 100) / 100, // Round to 2 decimal places
        carbonReduced: Math.round(totalCarbonWithDisposal * 100) / 100,
        waterSaved: Math.round(waterSaved),
        packagingSaved: Math.round(packagingSaved * 100) / 100,
        energySaved: Math.round(energySaved * 100) / 100,
        totalOrders,
      };

      // Cache the result with shorter TTL for sustainability calculations
      if (this.cacheEnabled) {
        const cacheKey = this.getSustainabilityCacheKey(filters);
        await this.saveToCache(
          cacheKey,
          finalResult,
          'sustainability',
          computationTime,
          SUSTAINABILITY_CACHE_TTL,
        );
      }

      return finalResult;
    } catch (error) {
      this.logger.error('Failed to calculate sustainability metrics:', error);

      // Return zero values on error but don't throw to avoid breaking business metrics
      return {
        foodSaved: 0,
        carbonReduced: 0,
        waterSaved: 0,
        packagingSaved: 0,
        energySaved: 0,
        totalOrders: 0,
      };
    }
  }

  // ==================== Caching Methods ====================

  private generateCacheKey(endpoint: string, request: Record<string, unknown>): string {
    return AnalyticsUtil.generateCacheKey(endpoint, request, {});
  }

  private getSustainabilityCacheKey(filters: AnalyticsFilters): string {
    const cacheData = {
      dateRange: {
        startDate: filters.dateRange.startDate.toISOString(),
        endDate: filters.dateRange.endDate.toISOString(),
      },
      establishmentIds: filters.establishmentIds?.sort(),
      categories: filters.categories?.sort(),
      granularity: filters.granularity,
    };

    return this.generateCacheKey('sustainability_metrics', cacheData);
  }

  /**
   * Helper method that utilizes WEIGHT_ESTIMATION_RULES for server-side weight estimation
   * Used for validation and debugging purposes
   */
  private _estimateWeightWithRules(
    estimatedWeight: string,
    description: string,
    title: string,
    categories: string[],
  ): number {
    // Try parsing from estimatedWeight field first
    let weight = WEIGHT_ESTIMATION_RULES.parseWeightFromText(estimatedWeight);

    weight ??= WEIGHT_ESTIMATION_RULES.parseWeightFromText(description);
    weight ??= WEIGHT_ESTIMATION_RULES.parseWeightFromText(title);
    weight ??= WEIGHT_ESTIMATION_RULES.getCategoryWeight(categories);

    // Apply threshold validation
    if (
      weight < CALCULATION_THRESHOLDS.minReasonableWeightPerItem ||
      weight > CALCULATION_THRESHOLDS.maxReasonableWeightPerItem
    ) {
      // Return category-based weight if parsed weight is unreasonable
      return WEIGHT_ESTIMATION_RULES.getCategoryWeight(categories);
    }

    return weight;
  }

  private serializeForCache(data: unknown): Record<string, unknown> {
    return JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  }

  private async getFromCache<T>(keyHash: string): Promise<T | null> {
    try {
      const cached = await this.cacheModel.findOne({
        keyHash,
        expiresAt: { $gt: new Date() },
      });

      if (cached) {
        // Update hit count and last accessed
        await this.cacheModel.updateOne(
          { _id: cached._id },
          {
            $inc: { 'metadata.hitCount': 1 },
            $set: { 'metadata.lastAccessed': new Date() },
          },
        );

        return cached.data as T;
      }

      return null;
    } catch (error) {
      this.logger.warn('Cache retrieval failed:', error);
      return null;
    }
  }

  private async saveToCache(
    keyHash: string,
    data: unknown,
    category: string,
    computationTimeMs: number,
    customTTL?: number,
  ): Promise<void> {
    try {
      const now = new Date();
      const ttl = customTTL ?? this.defaultCacheTTL;
      const expiresAt = new Date(now.getTime() + ttl);

      const serializedData = this.serializeForCache(data);

      await this.cacheModel.findOneAndUpdate(
        { keyHash },
        {
          keyHash,
          data: serializedData,
          category,
          expiresAt,
          metadata: {
            generatedAt: now,
            expiresAt,
            dataSize: JSON.stringify(serializedData).length,
            computationTimeMs,
            hitCount: 0,
            lastAccessed: now,
          },
        },
        {
          upsert: true,
          new: true,
        },
      );
    } catch (error) {
      this.logger.warn('Cache save failed:', error);
    }
  }

  // ==================== Cache Management ====================

  async invalidateCache(category?: string, tags?: string[]): Promise<void> {
    try {
      const query: Record<string, unknown> = {};

      if (category) {
        query['category'] = category;
      }

      if (tags?.length) {
        query['tags'] = { $in: tags };
      }

      const result = await this.cacheModel.deleteMany(query);
      this.logger.log(`Invalidated ${result.deletedCount} cache entries`);

      // Emit cache invalidation event
      this.eventEmitter.emit('analytics.cache.invalidated', {
        category,
        tags,
        count: result.deletedCount,
      });
    } catch (error) {
      this.logger.error('Failed to invalidate cache:', error);
    }
  }

  async getCacheStatistics(): Promise<CacheStatistics> {
    try {
      const [totalKeys, categoriesResult, hitRatesResult, memoryResult] = await Promise.all([
        // Total cache keys
        this.cacheModel.countDocuments(),

        // Categories breakdown
        this.cacheModel.aggregate<CacheCategoryAggregationResult>([
          {
            $group: {
              _id: '$category',
              count: { $sum: 1 },
            },
          },
        ]),

        // Hit rate calculations
        this.cacheModel.aggregate<CacheHitRatesAggregationResult>([
          {
            $group: {
              _id: null,
              totalHits: { $sum: '$metadata.hitCount' },
              totalRequests: { $sum: { $add: ['$metadata.hitCount', 1] } }, // Approximate total requests
              avgHitCount: { $avg: '$metadata.hitCount' },
            },
          },
        ]),

        // Memory usage approximation
        this.cacheModel.aggregate<CacheMemoryAggregationResult>([
          {
            $group: {
              _id: null,
              totalSize: { $sum: '$metadata.dataSize' },
              count: { $sum: 1 },
            },
          },
        ]),
      ]);

      // Process categories into key-value pairs
      const keysByCategory: Record<string, number> = {};
      categoriesResult.forEach(item => {
        keysByCategory[item._id ?? 'uncategorized'] = item.count;
      });

      // Calculate hit and miss rates
      const hitStats: CacheHitRatesAggregationResult = hitRatesResult[0] ?? {
        totalHits: 0,
        totalRequests: 0,
        avgHitCount: 0,
      };
      const totalHits = hitStats.totalHits ?? 0;
      const totalRequests = Math.max(hitStats.totalRequests ?? totalKeys, 1); // Avoid division by zero
      const hitRate = (totalHits / totalRequests) * 100;
      const missRate = 100 - hitRate;

      // Memory usage (approximate based on data size)
      const memoryStats: CacheMemoryAggregationResult = memoryResult[0] ?? {
        totalSize: 0,
        count: 0,
      };
      const memoryUsage = memoryStats.totalSize ?? 0;

      return {
        totalKeys,
        memoryUsage,
        hitRate: parseFloat(hitRate.toFixed(2)),
        missRate: parseFloat(missRate.toFixed(2)),
        evictions: 0, // This would require tracking eviction events
        keysByCategory,
        lastUpdated: new Date(),
      };
    } catch (error) {
      this.logger.error('Failed to get cache statistics:', error);
      throw new InternalServerErrorException(appError('ANALYTICS_FAILED'));
    }
  }
}
