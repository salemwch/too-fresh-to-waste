import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Request,
  UseGuards,
  Logger,
  HttpCode,
  HttpStatus,
  UsePipes,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiBody,
} from '@nestjs/swagger';

import { UserRole } from '@foodwaste/shared';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { AuthenticatedRequest, GetUser } from '../../common/decorators/get-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ProSubscriptionGuard } from '../../common/guards/pro-subscription.guard';
import { ObjectIdQuery } from '../../common/pipes/object-id.pipe';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import { resolveSalesPeriod } from '../../merchant-sales/merchant-sales.period';
import {
  BusinessMetricsRequestDto,
  UserAnalyticsRequestDto,
  AnalyticsFiltersDto,
} from '../dto/analytics.dto';
import {
  BusinessMetrics,
  UserAnalytics,
  RealTimeMetrics,
  QuickStatsResponse,
  CacheStatistics,
  ResolvedPeriodFlag,
} from '../interfaces/analytics.interface';
import { AnalyticsService } from '../services/analytics.service';
import { strictValidation } from '../../common/pipes/validation-pipes';

import { appError } from '../../common/errors';
@ApiTags('Analytics')
@Controller('analytics')
@UseGuards(JwtAuthGuard, ProSubscriptionGuard)
@ApiBearerAuth()
@UsePipes(strictValidation())
export class AnalyticsController {
  private readonly logger = new Logger(AnalyticsController.name);

  constructor(private readonly analyticsService: AnalyticsService) {}

  // ==================== Business Metrics ====================

  @Post('business-metrics')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get comprehensive business metrics',
    description:
      'Retrieve key business performance indicators including revenue, orders, conversion rates, and sustainability impact',
  })
  @ApiBody({
    description: 'Business metrics request parameters',
    type: BusinessMetricsRequestDto,
  })
  @ApiResponse({
    status: 200,
    description: 'Business metrics retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        totalEarnings: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 125000.5 },
            previousValue: { type: 'number', example: 118000.25 },
            changePercentage: { type: 'number', example: 5.93 },
            trend: { type: 'string', enum: ['up', 'down', 'stable'], example: 'up' },
          },
        },
        totalOrders: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 1250 },
            previousValue: { type: 'number', example: 1180 },
            changePercentage: { type: 'number', example: 5.93 },
            trend: { type: 'string', enum: ['up', 'down', 'stable'], example: 'up' },
          },
        },
        averageFoodValue: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 15.25 },
            trend: { type: 'string', enum: ['up', 'down', 'stable'], example: 'stable' },
          },
        },
        conversionRate: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 85.5 },
            trend: { type: 'string', enum: ['up', 'down', 'stable'], example: 'up' },
          },
        },
        foodWasteSaved: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 2500 },
            trend: { type: 'string', enum: ['up', 'down', 'stable'], example: 'up' },
          },
        },
        carbonFootprintReduced: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 6250 },
            trend: { type: 'string', enum: ['up', 'down', 'stable'], example: 'up' },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid request parameters' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Merchant or location manager access required' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  async getBusinessMetrics(
    @Body() request: BusinessMetricsRequestDto,
    @Request() req: AuthenticatedRequest,
  ): Promise<BusinessMetrics> {
    this.logger.log(`Getting business metrics for user ${req.user.userId}`);

    // Never trust client-supplied establishmentIds directly: scope to what
    // this caller actually owns (or is assigned to), so a merchant/location
    // manager can only ever see their own establishments' data.
    const effectiveEstablishmentIds = await this.analyticsService.resolveEffectiveEstablishmentIds(
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId ?? null,
      request.filters.establishmentIds,
    );

    if (effectiveEstablishmentIds.length === 0) {
      return this.analyticsService.emptyBusinessMetrics();
    }

    const periodResolved = this.resolvePeriod(request);
    const scopedRequest: BusinessMetricsRequestDto & ResolvedPeriodFlag = {
      ...periodResolved,
      filters: { ...periodResolved.filters, establishmentIds: effectiveEstablishmentIds },
    };

    return this.analyticsService.getBusinessMetrics(scopedRequest);
  }

  /**
   * When the body carries `period` (the same five periods as the Dashboard
   * and Payments), resolve it server-side in Africa/Tunis and let it override
   * `filters.dateRange` - `custom` (no `period` sent) keeps the caller's own
   * dates, exactly as before.
   *
   * The resolved range is marked `resolvedFromPeriod: true` - an internal
   * flag on `BusinessMetricsRequestDto & ResolvedPeriodFlag`, never a DTO
   * property, so a client can never set it itself. `all` resolves to
   * `[epoch, now]`, which `AnalyticsUtil.validateAnalyticsFilters`'s 2-year
   * cap would otherwise reject with 400 `INVALID_FILTERS` - a cap meant to
   * bound caller-supplied custom ranges, not one the server itself produced.
   * The flag tells that check to skip only this range, while a genuine custom
   * `dateRange` over 2 years is still rejected.
   *
   * `all` has no meaningful "previous period": comparing `[epoch, now]`
   * against an arbitrary pre-epoch window would produce a trend delta with no
   * real meaning, so comparisons are suppressed for it rather than fabricated
   * - every metric's `trend` then reports 'stable' with no `previousValue`
   * (`AnalyticsUtil.calculateMetricValue` with `previous === undefined`).
   */
  private resolvePeriod(
    request: BusinessMetricsRequestDto,
  ): BusinessMetricsRequestDto & ResolvedPeriodFlag {
    if (!request.period) {
      return request;
    }

    const range = resolveSalesPeriod(request.period, new Date());
    return {
      ...request,
      resolvedFromPeriod: true,
      filters: {
        ...request.filters,
        dateRange: {
          startDate: (range.from ?? new Date(0)).toISOString(),
          endDate: range.to.toISOString(),
        },
      },
      ...(request.period === 'all'
        ? { options: { ...request.options, includeComparisons: false } }
        : {}),
    };
  }

  // ==================== User Analytics ====================

  /*
   * ADMIN only, like `real-time` below. `getUserAnalytics` counts every user
   * on the platform (growth, roles, cities, and per city the coordinates of
   * one user's address); nothing in it is scoped to the caller. The class
   * guards let every consumer, admin, moderator and Pro merchant through.
   */
  @Post('user-analytics')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Get user analytics and behavior insights (admin only)',
    description:
      'Retrieve user growth, demographics, location data, and behavior patterns. ' +
      'Platform-wide, so restricted to administrators.',
  })
  @ApiResponse({ status: 403, description: 'Admin access required' })
  @ApiBody({
    description: 'User analytics request parameters',
    type: UserAnalyticsRequestDto,
  })
  @ApiResponse({
    status: 200,
    description: 'User analytics retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        totalUsers: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 15000 },
            changePercentage: { type: 'number', example: 12.5 },
            trend: { type: 'string', example: 'up' },
          },
        },
        activeUsers: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 8500 },
            trend: { type: 'string', example: 'up' },
          },
        },
        newUsers: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 1200 },
            trend: { type: 'string', example: 'up' },
          },
        },
        retentionRate: {
          type: 'object',
          properties: {
            value: { type: 'number', example: 68.5 },
            trend: { type: 'string', example: 'stable' },
          },
        },
        usersByRole: {
          type: 'object',
          example: { consumer: 14200, merchant: 800 },
        },
        usersByLocation: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              city: { type: 'string', example: 'Paris' },
              country: { type: 'string', example: 'France' },
              count: { type: 'number', example: 2500 },
              coordinates: {
                type: 'array',
                items: { type: 'number' },
                example: [2.3522, 48.8566],
              },
            },
          },
        },
        userGrowthSeries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              timestamp: { type: 'string', format: 'date-time' },
              value: { type: 'number' },
              label: { type: 'string' },
            },
          },
        },
      },
    },
  })
  async getUserAnalytics(
    @Body() request: UserAnalyticsRequestDto,
    @GetUser('id') userId: string,
  ): Promise<UserAnalytics> {
    this.logger.log(`Getting user analytics for user ${userId}`);
    const result = await this.analyticsService.getUserAnalytics(request);
    return result;
  }

  // ==================== Real-time Metrics ====================

  /*
   * ADMIN only. `getRealTimeMetrics()` takes no arguments and is entirely
   * platform-wide - today's revenue, order volume, active users and system
   * health across every merchant. The `userId` below is logged and otherwise
   * discarded; nothing here is scoped to the caller.
   *
   * The class guards are `JwtAuthGuard, ProSubscriptionGuard`, so without a
   * roles check any merchant on a Pro plan could read the platform's daily
   * revenue. The sibling route above carries `@Roles(MERCHANT, ...)`; this one
   * had none.
   */
  @Get('real-time')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Get real-time system metrics (admin only)',
    description:
      "Platform-wide status: active users, today's orders, revenue, and system health. " +
      'Not scoped to the caller, so restricted to administrators.',
  })
  @ApiResponse({ status: 403, description: 'Admin access required' })
  @ApiResponse({
    status: 200,
    description: 'Real-time metrics retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        activeUsers: { type: 'number', example: 245 },
        ordersToday: { type: 'number', example: 89 },
        revenueToday: { type: 'number', example: 1250.75 },
        activeOffers: { type: 'number', example: 342 },
        pendingOrders: { type: 'number', example: 12 },
        systemHealth: {
          type: 'object',
          properties: {
            responseTime: { type: 'number', example: 45 },
            errorRate: { type: 'number', example: 0.1 },
            uptime: { type: 'number', example: 99.9 },
          },
        },
        lastUpdated: { type: 'string', format: 'date-time' },
      },
    },
  })
  async getRealTimeMetrics(@GetUser('id') userId: string): Promise<RealTimeMetrics> {
    this.logger.log(`Getting real-time metrics for user ${userId}`);
    const result = await this.analyticsService.getRealTimeMetrics();
    return result;
  }

  // ==================== Quick Metrics ====================

  /*
   * Scoped like `business-metrics` above: a merchant sees their own
   * establishments, a location manager the one they are assigned to. It used
   * to build its request with no `establishmentIds`, so `orders` and
   * `sustainability` counted every merchant's orders, for any Pro merchant and
   * for every consumer, admin and moderator (the class guards let them all
   * through). `revenue` comes from the merchant earnings calculation, which
   * has no platform-wide scope, so it was 0 for everyone: the route never had
   * a meaningful answer for a non-merchant, and the platform figures an admin
   * needs live under /admin/analytics.
   *
   * `establishmentId` narrows a merchant's set to that one of theirs, as
   * business-metrics does: the set `ProSubscriptionGuard` checks, so a
   * merchant with a Pro shop and a Standard one gets the Pro one's figures
   * by naming it, and never a total that folds in the Standard one.
   */
  @Get('quick-stats')
  @UseGuards(RolesGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({
    summary: 'Get quick overview statistics',
    description:
      "Key metrics for the caller's own establishments (a location manager: the assigned one)",
  })
  @ApiResponse({ status: 403, description: 'Merchant or location manager access required' })
  @ApiQuery({ name: 'period', enum: ['today', 'week', 'month', 'quarter'], required: false })
  @ApiQuery({ name: 'category', type: 'string', required: false })
  @ApiQuery({
    name: 'establishmentId',
    type: 'string',
    required: false,
    description: 'One of your establishments (default: all of them)',
  })
  @ApiResponse({
    status: 200,
    description: 'Quick statistics retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        revenue: { type: 'number' },
        orders: { type: 'number' },
        users: { type: 'number' },
        establishments: { type: 'number' },
        sustainability: {
          type: 'object',
          properties: {
            foodSaved: { type: 'number' },
            carbonReduced: { type: 'number' },
          },
        },
      },
    },
  })
  async getQuickStats(
    @Request() req: AuthenticatedRequest,
    @Query('period') period: string = 'month',
    @Query('category') category?: string,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
  ): Promise<QuickStatsResponse> {
    this.logger.log(`Getting quick stats for user ${req.user.userId}, period: ${period}`);

    const establishmentIds = await this.analyticsService.resolveEffectiveEstablishmentIds(
      req.user.userId,
      req.user.role,
      req.user.assignedEstablishmentId ?? null,
      establishmentId ? [establishmentId] : undefined,
    );

    // Build date range based on period. Today, month and quarter are Tunis
    // periods; the server's zone (UTC in production) starts them an hour late.
    const now = new Date();
    let startDate: Date;

    switch (period) {
      case 'today': {
        startDate = TimezoneUtil.getStartOfDay(now);
        break;
      }
      case 'week': {
        // A rolling seven days, not a calendar week.
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      }
      case 'quarter': {
        startDate = TimezoneUtil.getStartOfQuarter(now);
        break;
      }
      default: {
        // month
        startDate = TimezoneUtil.getStartOfMonth(now);
      }
    }

    // Resolved here, never by the client: at exactly midnight in Tunis "today"
    // is the zero-width range [now, now], an empty day rather than a 400.
    const request: BusinessMetricsRequestDto & ResolvedPeriodFlag = {
      resolvedFromPeriod: true,
      filters: {
        dateRange: {
          startDate: startDate.toISOString(),
          endDate: now.toISOString(),
        },
        granularity: {
          period: 'day',
        },
        establishmentIds,
        ...(category && { categories: [category] }),
      },
      includeSustainability: true,
    };

    // Owns nothing, or a location manager with no assignment: zeros, never an
    // unfiltered query. The plan guard refuses both today; the scope must not
    // depend on it.
    const metrics =
      establishmentIds.length === 0
        ? this.analyticsService.emptyBusinessMetrics()
        : await this.analyticsService.getBusinessMetrics(request);

    return {
      // Merchant earnings (food only) - `totalRevenue` (built from
      // `pricing.total`, food plus delivery) no longer exists: a merchant
      // never sees delivery money (spec Decisions).
      revenue: metrics.totalEarnings.value,
      orders: metrics.totalOrders.value,
      averageFoodValue: metrics.averageFoodValue.value,
      sustainability: {
        foodSaved: metrics.foodWasteSaved.value,
        carbonReduced: metrics.carbonFootprintReduced.value,
      },
      period,
      generatedAt: new Date(),
    };
  }

  // ==================== Cache Management ====================

  @Post('cache/invalidate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Invalidate analytics cache',
    description: 'Clear cached analytics data for fresh calculations',
  })
  @ApiQuery({ name: 'category', type: 'string', required: false })
  @ApiQuery({ name: 'tags', type: 'string', required: false, description: 'Comma-separated tags' })
  @ApiResponse({ status: 204, description: 'Cache invalidated successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async invalidateCache(
    @Query('category') category?: string,
    @Query('tags') tags?: string,
    @GetUser('role') userRole?: string,
  ): Promise<void> {
    // Only admin can invalidate cache
    if (userRole !== 'admin') {
      throw new BadRequestException(appError('ADMIN_REQUIRED'));
    }

    const tagArray = tags ? tags.split(',').map(t => t.trim()) : undefined;
    await this.analyticsService.invalidateCache(category, tagArray);

    this.logger.log(`Cache invalidated - category: ${category}, tags: ${tags}`);
  }

  @Get('cache/stats')
  @ApiOperation({
    summary: 'Get cache statistics',
    description: 'Retrieve analytics cache performance and usage statistics',
  })
  @ApiResponse({
    status: 200,
    description: 'Cache statistics retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        totalEntries: { type: 'number' },
        categories: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              category: { type: 'string' },
              count: { type: 'number' },
              totalSize: { type: 'number' },
              avgComputationTime: { type: 'number' },
            },
          },
        },
        hitRates: {
          type: 'object',
          properties: {
            totalHits: { type: 'number' },
            avgHitRate: { type: 'number' },
          },
        },
      },
    },
  })
  async getCacheStats(@GetUser('role') userRole: string): Promise<CacheStatistics> {
    if (userRole !== 'admin') {
      throw new BadRequestException(appError('ADMIN_REQUIRED'));
    }

    const result = await this.analyticsService.getCacheStatistics();
    return result;
  }

  // ==================== Data Validation ====================

  @Post('validate-filters')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Validate analytics filters',
    description: 'Validate analytics filter parameters before submitting analytics requests',
  })
  @ApiBody({
    description: 'Analytics filters to validate',
    type: AnalyticsFiltersDto,
  })
  @ApiResponse({
    status: 200,
    description: 'Filters validation result',
    schema: {
      type: 'object',
      properties: {
        isValid: { type: 'boolean' },
        errors: {
          type: 'array',
          items: { type: 'string' },
        },
        warnings: {
          type: 'array',
          items: { type: 'string' },
        },
      },
    },
  })
  validateFilters(@Body() filters: AnalyticsFiltersDto): {
    isValid: boolean;
    errors: string[];
    warnings: string[];
  } {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Basic validation
    const startDate = new Date(filters.dateRange.startDate);
    const endDate = new Date(filters.dateRange.endDate);

    if (startDate >= endDate) {
      errors.push('Start date must be before end date');
    }

    // Check date range reasonableness
    const daysDiff = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
    if (daysDiff > 365) {
      warnings.push('Date range exceeds 1 year - this may impact performance');
    }

    if (daysDiff < 1) {
      warnings.push('Date range is less than 1 day - limited data may be available');
    }

    // Check establishment filter size
    if (filters.establishmentIds && filters.establishmentIds.length > 50) {
      warnings.push(
        'Large number of establishments selected - consider filtering for better performance',
      );
    }

    // Check granularity vs date range
    if (filters.granularity.period === 'hour' && daysDiff > 7) {
      warnings.push('Hourly granularity with long date range may result in many data points');
    }

    return {
      isValid: errors.length === 0,
      errors,
      warnings,
    };
  }

  // ==================== Health Check ====================

  @Get('health')
  @ApiOperation({
    summary: 'Analytics service health check',
    description: 'Check the health and status of the analytics service',
  })
  @ApiResponse({
    status: 200,
    description: 'Service health status',
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', example: 'healthy' },
        timestamp: { type: 'string', format: 'date-time' },
        services: {
          type: 'object',
          properties: {
            database: { type: 'string', example: 'connected' },
            cache: { type: 'string', example: 'enabled' },
            eventEmitter: { type: 'string', example: 'active' },
          },
        },
        version: { type: 'string', example: '1.0.0' },
      },
    },
  })
  getHealth(): {
    status: string;
    timestamp: Date;
    services: {
      database: string;
      cache: string;
      eventEmitter: string;
    };
    version: string;
  } {
    // This would typically check database connections, cache status, etc.
    return {
      status: 'healthy',
      timestamp: new Date(),
      services: {
        database: 'connected',
        cache: 'enabled',
        eventEmitter: 'active',
      },
      version: '1.0.0',
    };
  }
}
