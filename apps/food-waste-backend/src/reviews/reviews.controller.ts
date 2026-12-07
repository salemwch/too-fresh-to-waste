import { UserRole } from '@foodwaste/shared';
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Delete,
  Query,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
  ValidationPipe,
  ParseIntPipe,
  DefaultValuePipe,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ProSubscriptionGuard } from '../common/guards/pro-subscription.guard';
import { RateLimitGuard } from '../common/validators/RateLimitGuard';

import {
  CreateReviewDto,
  ReviewModerationDto,
  ReviewInteractionDto,
  ReviewReportDto,
  ReviewQueryDto,
  ReviewAnalyticsDto,
  BulkReviewModerationDto,
} from './dto/create-review.dto';
import { ReviewsService, reviewViewerOf } from './reviews.service';
import { ReviewStatus } from './schemas/review.schema';

import { appError } from '../common/errors';
import { ObjectIdParam, ObjectIdQuery } from '../common/pipes/object-id.pipe';

/**
 * Who works the review moderation queue: the routes the admin reviews page
 * calls (pending, flagged, moderate) and bulk moderation, the same job on
 * several reviews (owner, 2026-10-25). The web admits both roles to that page.
 * Deleting a review stays an administrator's: hiding or rejecting it is the
 * moderator's tool.
 */
const REVIEW_MODERATION_ROLES = [UserRole.ADMIN, UserRole.MODERATOR] as const;

@ApiTags('Reviews')
@Controller('reviews')
@UseGuards(JwtAuthGuard)
export class ReviewsController {
  private readonly logger = new Logger(ReviewsController.name);

  constructor(private readonly reviewsService: ReviewsService) {}

  /**
   * A review is stars plus highlights (owner, 2026-10-24): JSON only, no
   * images, no text stored. Errors reach the client as they are thrown, so
   * the app can tell "already reviewed" (409 REVIEW_ALREADY_EXISTS) from a
   * failure worth retrying.
   */
  @Post()
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER)
  @UseGuards(RateLimitGuard)
  @ApiOperation({ summary: 'Create a review: stars and highlights' })
  @ApiResponse({
    status: 201,
    description: 'Review created and public',
    schema: {
      // The envelope only: the interceptor keeps `message` and `data` of what
      // the handler returns, so its `success` never reaches the client.
      example: {
        status: 201,
        message: 'Review created successfully',
        data: {
          id: '507f1f77bcf86cd799439011',
          overallRating: 5,
          tags: ['food', 'value'],
          status: 'approved',
          createdAt: '2024-08-30T10:00:00.000Z',
        },
        timestamp: '2026-10-25T10:00:00.000Z',
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid review data' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden - insufficient permissions' })
  @ApiResponse({ status: 409, description: 'Review already exists' })
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body(ValidationPipe) createReviewDto: CreateReviewDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    // Set on every request by CorrelationIdMiddleware.
    const { correlationId } = req as AuthenticatedRequest & { correlationId?: string };
    const review = await this.reviewsService.create(createReviewDto, req.user.userId, {
      correlationId,
    });
    return {
      success: true,
      message: 'Review created successfully',
      data: review,
    };
  }

  @Get()
  @Public()
  @ApiOperation({ summary: 'Get all reviews with filtering and pagination' })
  @ApiResponse({
    status: 200,
    description: 'Reviews retrieved successfully',
    schema: {
      // What the client receives after the global TransformInterceptor: the
      // envelope only (pinned by review-analytics-scope.integration.spec.ts).
      example: {
        status: 200,
        message: 'Reviews retrieved successfully',
        data: [],
        meta: {
          page: 1,
          limit: 10,
          total: 100,
          totalPages: 10,
          hasNextPage: true,
          hasPrevPage: false,
        },
        timestamp: '2026-10-24T10:00:00.000Z',
      },
    },
  })
  async findAll(@Query(ValidationPipe) queryDto: ReviewQueryDto) {
    try {
      // Public: only what moderation approved. A `status` in the query is not
      // a way to read held-back, rejected or spam reviews.
      const result = await this.reviewsService.findAll({
        ...queryDto,
        status: ReviewStatus.APPROVED,
      });
      const page = queryDto.page ?? 1;
      const limit = queryDto.limit ?? 10;

      return {
        success: true,
        message: 'Reviews retrieved successfully',
        data: result.reviews,
        meta: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
          hasNextPage: page < Math.ceil(result.total / limit),
          hasPrevPage: page > 1,
        },
      };
    } catch (error) {
      this.logger.error('Failed to fetch reviews:', error);
      throw error;
    }
  }

  @Get('my-reviews')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER)
  @ApiOperation({ summary: 'Get current user reviews' })
  @ApiResponse({ status: 200, description: 'User reviews retrieved successfully' })
  async getMyReviews(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Request() req: AuthenticatedRequest,
    @Query('status') status?: string,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const queryDto: ReviewQueryDto = {
        page,
        limit,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        reviewerId: req.user.userId,
        ...(status && { status: status as ReviewStatus }),
      };

      const result = await this.reviewsService.findAll(queryDto);

      return {
        success: true,
        message: 'Your reviews retrieved successfully',
        data: result.reviews,
        meta: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      };
    } catch (error) {
      this.logger.error('Failed to fetch user reviews:', error);
      throw error;
    }
  }

  @Get('establishment/:establishmentId')
  @Public()
  @ApiOperation({ summary: 'Get reviews for a specific establishment' })
  @ApiResponse({ status: 200, description: 'Establishment reviews retrieved successfully' })
  async getEstablishmentReviews(
    @ObjectIdParam('establishmentId') establishmentId: string,
    @Query(ValidationPipe) queryDto: ReviewQueryDto,
  ) {
    try {
      const result = await this.reviewsService.findAll({
        ...queryDto,
        establishmentId,
        status: ReviewStatus.APPROVED,
      });
      const page = queryDto.page ?? 1;
      const limit = queryDto.limit ?? 10;

      return {
        success: true,
        message: 'Establishment reviews retrieved successfully',
        data: result.reviews,
        meta: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      };
    } catch (error) {
      this.logger.error(`Failed to fetch establishment reviews:`, error);
      throw error;
    }
  }

  /**
   * The reviews of the establishments the caller works on: every one a
   * merchant owns, or the one a location manager is assigned to (the new-review
   * email links managers here, and ProGate lets them in when that establishment
   * is Pro). An `establishmentId` in the query narrows a merchant's set to
   * that one of theirs, and never widens it: the set `ProSubscriptionGuard`
   * checks, so a Standard shop's reviews never come back in a Pro owner's list.
   */
  @Get('merchant/reviews')
  @UseGuards(RolesGuard, ProSubscriptionGuard)
  @Roles(UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({ summary: 'Get reviews for merchant establishments' })
  @ApiResponse({ status: 200, description: 'Merchant reviews retrieved successfully' })
  async getMerchantReviews(
    @Query(ValidationPipe) queryDto: ReviewQueryDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      // Owned establishments for a merchant (the one named among them, as
      // ProSubscriptionGuard checks), the assigned one for a manager.
      const establishmentIds =
        (await this.reviewsService.resolveAnalyticsScope(req.user, queryDto.establishmentId)) ?? [];

      if (establishmentIds.length === 0) {
        const limit = queryDto.limit ?? 10;

        return {
          success: true,
          message: 'No reviews found',
          data: [],
          meta: { page: 1, limit, total: 0, totalPages: 0 },
        };
      }

      const result = await this.reviewsService.getMerchantReviews(establishmentIds, queryDto);
      const message =
        result.total === 0 ? 'No reviews found' : 'Merchant reviews retrieved successfully';
      const page = queryDto.page ?? 1;
      const limit = queryDto.limit ?? 10;

      return {
        success: true,
        message,
        data: result.reviews,
        meta: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      };
    } catch (error) {
      this.logger.error('Failed to fetch merchant reviews:', error);
      throw error;
    }
  }

  @Get('analytics')
  @UseGuards(RolesGuard, ProSubscriptionGuard)
  @Roles(UserRole.ADMIN, UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({ summary: 'Get comprehensive review analytics' })
  @ApiResponse({ status: 200, description: 'Analytics retrieved successfully' })
  async getAnalytics(
    @Query(ValidationPipe) analyticsDto: ReviewAnalyticsDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      // A merchant sees only establishments they own, whatever the query names;
      // with none named, all of theirs (never the platform). A location
      // manager sees the establishment they are assigned to, whatever it names.
      const scope = await this.reviewsService.resolveAnalyticsScope(
        req.user,
        analyticsDto.establishmentId,
      );
      const analytics = await this.reviewsService.getAnalytics(analyticsDto, scope);

      return {
        success: true,
        message: 'Analytics retrieved successfully',
        data: analytics,
      };
    } catch (error) {
      this.logger.error('Failed to fetch analytics:', error);
      throw error;
    }
  }

  @Get('moderation/pending')
  @UseGuards(RolesGuard)
  @Roles(...REVIEW_MODERATION_ROLES)
  @ApiOperation({ summary: 'Get reviews pending moderation (admin or moderator)' })
  @ApiResponse({ status: 200, description: 'Pending reviews retrieved successfully' })
  async getPendingReviews(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    try {
      const result = await this.reviewsService.findAll({
        page,
        limit,
        status: ReviewStatus.PENDING,
        sortBy: 'createdAt',
        sortOrder: 'asc', // Oldest first for moderation
      });

      return {
        success: true,
        message: 'Pending reviews retrieved successfully',
        data: result.reviews,
        meta: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      };
    } catch (error) {
      this.logger.error('Failed to fetch pending reviews:', error);
      throw error;
    }
  }

  @Get('moderation/flagged')
  @UseGuards(RolesGuard)
  @Roles(...REVIEW_MODERATION_ROLES)
  @ApiOperation({ summary: 'Get flagged reviews (admin or moderator)' })
  @ApiResponse({ status: 200, description: 'Flagged reviews retrieved successfully' })
  async getFlaggedReviews(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    try {
      const result = await this.reviewsService.findAll({
        page,
        limit,
        status: ReviewStatus.FLAGGED,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      });

      return {
        success: true,
        message: 'Flagged reviews retrieved successfully',
        data: result.reviews,
        meta: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      };
    } catch (error) {
      this.logger.error('Failed to fetch flagged reviews:', error);
      throw error;
    }
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a specific review by ID' })
  @ApiResponse({ status: 200, description: 'Review retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Review not found' })
  async findOne(@ObjectIdParam('id') id: string, @Request() req: AuthenticatedRequest) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const review = await this.reviewsService.findOne(id, reviewViewerOf(req.user));

      return {
        success: true,
        message: 'Review retrieved successfully',
        data: review,
      };
    } catch (error) {
      this.logger.error(`Failed to fetch review ${id}:`, error);
      throw error;
    }
  }

  @Post(':id/interact')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER, UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @UseGuards(RateLimitGuard)
  @ApiOperation({ summary: 'Interact with a review (helpful/not helpful)' })
  @ApiResponse({ status: 200, description: 'Interaction recorded successfully' })
  @HttpCode(HttpStatus.OK)
  async handleInteraction(
    @ObjectIdParam('id') reviewId: string,
    @Body(ValidationPipe) interactionDto: ReviewInteractionDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const review = await this.reviewsService.handleInteraction(
        reviewId,
        interactionDto,
        reviewViewerOf(req.user),
      );

      return {
        success: true,
        message: 'Interaction recorded successfully',
        data: {
          reviewId,
          interactionType: interactionDto.interactionType,
          helpfulCount: review.metrics.helpfulCount,
          notHelpfulCount: review.metrics.notHelpfulCount,
        },
      };
    } catch (error) {
      this.logger.error(`Failed to handle review interaction:`, error);
      throw error;
    }
  }

  @Post(':id/report')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER, UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @UseGuards(RateLimitGuard)
  @ApiOperation({ summary: 'Report a review for violations' })
  @ApiResponse({ status: 200, description: 'Review reported successfully' })
  @ApiResponse({ status: 409, description: 'You have already reported this review' })
  @HttpCode(HttpStatus.OK)
  async reportReview(
    @ObjectIdParam('id') reviewId: string,
    @Body(ValidationPipe) reportDto: ReviewReportDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const result = await this.reviewsService.reportReview(
        reviewId,
        reportDto,
        reviewViewerOf(req.user),
      );

      return {
        success: true,
        message: result.message,
      };
    } catch (error) {
      this.logger.error(`Failed to report review ${reviewId}:`, error);
      throw error;
    }
  }

  @Patch(':id/moderate')
  @UseGuards(RolesGuard)
  @Roles(...REVIEW_MODERATION_ROLES)
  @ApiOperation({ summary: 'Moderate a review (admin or moderator)' })
  @ApiResponse({ status: 200, description: 'Review moderated successfully' })
  async moderateReview(
    @ObjectIdParam('id') reviewId: string,
    @Body(ValidationPipe) moderationDto: ReviewModerationDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const review = await this.reviewsService.moderateReview(
        reviewId,
        moderationDto,
        req.user.userId,
      );

      return {
        success: true,
        message: 'Review moderated successfully',
        data: review,
      };
    } catch (error) {
      this.logger.error(`Failed to moderate review ${reviewId}:`, error);
      throw error;
    }
  }

  @Post('bulk/moderate')
  @UseGuards(RolesGuard)
  @Roles(...REVIEW_MODERATION_ROLES)
  @ApiOperation({ summary: 'Bulk moderate multiple reviews (admin or moderator)' })
  @ApiResponse({ status: 200, description: 'Bulk moderation completed' })
  @HttpCode(HttpStatus.OK)
  async bulkModerateReviews(
    @Body(ValidationPipe) bulkDto: BulkReviewModerationDto,
    @Request() req: AuthenticatedRequest,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const result = await this.reviewsService.bulkModerationReviews(bulkDto, req.user.userId);

      return {
        success: true,
        message: 'Bulk moderation completed',
        data: {
          processed: result.processed,
          failed: result.failed.length,
          failedIds: result.failed,
        },
      };
    } catch (error) {
      this.logger.error('Failed to bulk moderate reviews:', error);
      throw error;
    }
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER, UserRole.ADMIN)
  @ApiOperation({ summary: 'Delete a review (soft delete)' })
  @ApiResponse({ status: 200, description: 'Review deleted successfully' })
  @ApiResponse({ status: 403, description: 'Can only delete your own reviews' })
  @HttpCode(HttpStatus.OK)
  async remove(
    @ObjectIdParam('id') id: string,
    @Request() req: AuthenticatedRequest,
    @Body('reason') reason?: string,
  ) {
    if (!req.user.userId) {
      throw new BadRequestException(appError('AUTH_REQUIRED'));
    }
    try {
      const result = await this.reviewsService.remove(id, reviewViewerOf(req.user), reason);
      return {
        success: true,
        message: result.message,
      };
    } catch (error) {
      this.logger.error(`Failed to delete review ${id}:`, error);
      throw error;
    }
  }

  @Get('establishment/:establishmentId/summary')
  @Public()
  @ApiOperation({ summary: 'Get review summary for establishment' })
  @ApiResponse({ status: 200, description: 'Review summary retrieved successfully' })
  async getEstablishmentReviewSummary(@ObjectIdParam('establishmentId') establishmentId: string) {
    try {
      return await this.reviewsService.getEstablishmentReviewSummary(establishmentId);
    } catch (error) {
      this.logger.error(`Failed to fetch establishment review summary:`, error);
      throw error;
    }
  }

  @Get('user/:userId/stats')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Get user review statistics (Admin only)' })
  @ApiResponse({ status: 200, description: 'User review stats retrieved successfully' })
  async getUserReviewStats(@ObjectIdParam('userId') userId: string) {
    try {
      const stats = await this.reviewsService.getUserReviewStats(userId);

      return {
        success: true,
        message: 'User review stats retrieved successfully',
        data: stats,
      };
    } catch (error) {
      this.logger.error(`Failed to fetch user review stats:`, error);
      throw error;
    }
  }

  @Get('trending/keywords')
  @UseGuards(RolesGuard, ProSubscriptionGuard)
  @Roles(UserRole.ADMIN, UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({
    summary: 'The highlights picked most: [{ keyword, count }], keyword a highlight key',
  })
  @ApiResponse({ status: 200, description: 'Trending keywords retrieved successfully' })
  async getTrendingKeywords(
    @Request() req: AuthenticatedRequest,
    @ObjectIdQuery('establishmentId', { optional: true }) establishmentId?: string,
    @Query('days', new DefaultValuePipe(30), ParseIntPipe) days?: number,
  ) {
    try {
      const scope = await this.reviewsService.resolveAnalyticsScope(req.user, establishmentId);
      const keywords = await this.reviewsService.getTrendingKeywords(scope, days);

      return {
        success: true,
        message: 'Trending keywords retrieved successfully',
        data: keywords,
      };
    } catch (error) {
      this.logger.error('Failed to fetch trending keywords:', error);
      throw error;
    }
  }

  @Post(':id/share')
  @UseGuards(RolesGuard)
  @Roles(UserRole.CONSUMER, UserRole.MERCHANT, UserRole.LOCATION_MANAGER)
  @ApiOperation({
    summary: 'Share a review (increments share count)',
    description:
      'Counts one share. Any request body is ignored: no client sends one, and the platform string older versions read was never used.',
  })
  @ApiResponse({ status: 200, description: 'Review shared successfully' })
  @HttpCode(HttpStatus.OK)
  @ApiResponse({ status: 404, description: 'Review not found' })
  async shareReview(@ObjectIdParam('id') reviewId: string, @Request() req: AuthenticatedRequest) {
    try {
      await this.reviewsService.incrementShareCount(reviewId, reviewViewerOf(req.user));

      return {
        success: true,
        message: 'Review shared successfully',
      };
    } catch (error) {
      this.logger.error(`Failed to share review ${reviewId}:`, error);
      throw error;
    }
  }
}
