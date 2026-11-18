import { REVIEWABLE_ORDER_STATUSES, UserRole } from '@foodwaste/shared';
import type { ReviewSummary } from '@foodwaste/shared';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  InternalServerErrorException,
  Logger,
  Optional,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model, Types, ClientSession, PipelineStage, FilterQuery } from 'mongoose';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronLockService } from '../common/services/cron-lock.service';
import { EventBusService } from '../common/services/event-bus/event-bus.service';
import { AppLoggerService } from '../common/services/logger.service';
import {
  Establishment,
  EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import {
  assertInEstablishmentScope,
  establishmentScopeMatch,
  resolveEstablishmentScope,
  type EstablishmentScope,
  type EstablishmentScopeCaller,
} from '../establishments/utils/establishment-scope.util';
import type { LoyaltyAccountDocument } from '../loyalty/schemas/loyalty-account.schema';
import { GamificationService } from '../loyalty/services/gamification.service';
import { Offer, OfferDocument } from '../offers/schemas/offer.schema';
import { Order, OrderDocument, OrderStatus } from '../orders/schemas/order.schema';
import { User, UserDocument } from '../users/schemas/user.schema';

import {
  CreateReviewDto,
  ReviewModerationDto,
  ReviewInteractionDto,
  ReviewReportDto,
  ReviewQueryDto,
  ReviewAnalyticsDto,
  BulkReviewModerationDto,
} from './dto/create-review.dto';
import { Review, ReviewDocument, ReviewStatus, ReviewType } from './schemas/review.schema';
import { recomputeEstablishmentReviewStats } from './utils/establishment-review-stats';
import {
  detailedRatingsFor,
  highlightsOf,
  isRecommendedFor,
  REVIEW_HIGHLIGHTS,
} from './utils/review-highlights';
import { wholeStar, wholeStarExpression } from './utils/whole-star';

import { appError } from '../common/errors';
import { refIdOf } from '../common/utils/mongo.utils';
import { BUSINESS_TIMEZONE } from '../common/utils/timezone.util';

export interface ReviewAnalytics {
  totalReviews: number;
  averageRating: number;
  ratingDistribution: { [key: string]: number };
  reviewTrends: Array<{
    date: string;
    count: number;
    averageRating: number;
  }>;
  engagementMetrics: {
    totalViews: number;
    totalHelpfulVotes: number;
    totalShares: number;
    averageEngagementScore: number;
  };
}

interface ReviewFacetCountResult {
  count: number;
}

interface ReviewListAggregationResult {
  reviews: ReviewDocument[];
  total: ReviewFacetCountResult[];
}

interface ReviewAnalyticsOverviewAggregationResult {
  totalReviews: number;
  averageRating: number | null;
  totalViews: number;
  totalHelpfulVotes: number;
  totalShares: number;
  averageEngagementScore: number | null;
}

interface ReviewAnalyticsFacetAggregationResult {
  overview: ReviewAnalyticsOverviewAggregationResult[];
  ratingDistribution: Array<{ _id: number; count: number }>;
  reviewTrends: Array<{ _id: string; count: number; averageRating: number }>;
}

interface EstablishmentReviewSummaryAggregationResult {
  totalReviews: number;
  averageRating: number | null;
  ratingBreakdown: number[];
  averageDetailedRatings: Array<Record<string, number> | null>;
  totalHelpfulVotes: number;
}

interface UserReviewStatsAggregationResult {
  totalReviews: number;
  averageRating: number;
  totalHelpfulVotes: number;
  totalViews: number;
  verifiedReviews: number;
  statusBreakdown: string[];
  monthlyReviews: string[];
}

interface TrendingKeywordAggregationResult {
  _id: string;
  count: number;
}

/** Reads of a review just created, with its reviewer and shop, before it is answered as written. */
const CREATED_REVIEW_READ_ATTEMPTS = 2;

const EMPTY_REVIEW_LIST_AGGREGATION: ReviewListAggregationResult = {
  reviews: [],
  total: [],
};

const EMPTY_REVIEW_ANALYTICS_OVERVIEW: ReviewAnalyticsOverviewAggregationResult = {
  totalReviews: 0,
  averageRating: 0,
  totalViews: 0,
  totalHelpfulVotes: 0,
  totalShares: 0,
  averageEngagementScore: 0,
};

const EMPTY_REVIEW_ANALYTICS_FACET: ReviewAnalyticsFacetAggregationResult = {
  overview: [],
  ratingDistribution: [],
  reviewTrends: [],
};

/** The fields of `req.user` that decide which reviews a caller may see. */
export interface ReviewViewer {
  userId: string;
  role: UserRole | string;
  assignedEstablishmentId?: string | null | undefined;
}

/**
 * The caller as the review rules see them, built the same way on every
 * route from `req.user`. Each route used to build its own, and only `GET`
 * kept the location manager's assignment, so the manager of a shop could
 * read its pending review there and was a stranger to it everywhere else.
 */
export function reviewViewerOf(user: ReviewViewer): ReviewViewer {
  return {
    userId: user.userId,
    role: user.role,
    assignedEstablishmentId: user.assignedEstablishmentId,
  };
}

/** The fields of a review that decide who may see it. */
interface ReviewRefs {
  status?: unknown;
  reviewerId?: unknown;
  establishmentId?: unknown;
}

@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    @InjectModel(Review.name) private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    private readonly configService: ConfigService,
    private readonly eventBus: EventBusService,
    private readonly appLogger: AppLoggerService,
    private readonly cronLock: CronLockService,
    @Optional()
    @Inject(forwardRef(() => GamificationService))
    private readonly gamificationService?: GamificationService,
  ) {
    void this.configService;
  }

  /**
   * `request.correlationId` ties what is logged after the commit to the
   * request that wrote the review.
   */
  async create(
    createReviewDto: CreateReviewDto,
    reviewerId: string,
    request: { correlationId?: string | undefined } = {},
  ): Promise<ReviewDocument> {
    // A customer reviews a shop only after buying from it (owner,
    // 2026-10-25): every review names a fulfilled order of that shop,
    // whatever its type. Before, a shop or offer review needed no purchase
    // at all. The order is also the duplicate key: one review per order.
    if (!createReviewDto.orderId) {
      throw new BadRequestException(appError('REVIEW_ORDER_REQUIRED'));
    }
    if (createReviewDto.type === ReviewType.OFFER && !createReviewDto.offerId) {
      throw new BadRequestException(appError('REVIEW_OFFER_REQUIRED'));
    }
    const orderId = createReviewDto.orderId;
    const session = await this.reviewModel.db.startSession();

    try {
      let review: ReviewDocument | null = null;
      // The account the points were credited to, for the after-commit step.
      // A holder rather than a `let`: TypeScript does not see assignments made
      // inside the callback, and would narrow a `let` to `undefined` here.
      const paid: { account: LoyaltyAccountDocument | undefined } = { account: undefined };

      await session.withTransaction(async () => {
        // A retried transaction starts again from nothing.
        paid.account = undefined;

        const reviewer = await this.userModel.findById(reviewerId).session(session);
        if (reviewer?.status !== 'active') {
          throw new NotFoundException(appError('REVIEWER_INACTIVE'));
        }
        // 2. Validate establishment exists and is active
        const establishment = await this.establishmentModel
          .findById(createReviewDto.establishmentId)
          .session(session);
        if (!establishment) {
          throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
        }
        if (establishment.status !== 'active') {
          throw new BadRequestException(appError('REVIEW_ESTABLISHMENT_INACTIVE'));
        }
        // 3. Prevent self-review
        if (establishment.ownerId.toString() === reviewerId) {
          throw new ForbiddenException(appError('REVIEW_OWN_ESTABLISHMENT'));
        }

        // 4. One review per order, whatever its type
        const existingReview = await this.findExistingReview(orderId, session);
        if (existingReview) {
          throw new ConflictException(appError('REVIEW_ALREADY_EXISTS'));
        }

        // 5. The order: the reviewer's, from this shop, fulfilled
        const order = await this.orderModel.findById(orderId).session(session);

        if (!order) {
          throw new NotFoundException(appError('ORDER_NOT_FOUND'));
        }

        if (order.customerId.toString() !== reviewerId) {
          throw new ForbiddenException(appError('REVIEW_ORDER_NOT_YOURS'));
        }

        // A purchase at another shop does not verify a review of this one,
        // and must not mark that order rated nor pay its review points.
        if (!new Types.ObjectId(createReviewDto.establishmentId).equals(order.establishmentId)) {
          throw new BadRequestException(appError('REVIEW_ORDER_MISMATCH'));
        }

        // Picked up, completed, or delivered: the food reached the customer.
        // The same list the app offers a review on (`canReviewOrder`).
        if (!REVIEWABLE_ORDER_STATUSES.includes(order.status as OrderStatus)) {
          throw new BadRequestException(appError('REVIEW_ORDER_NOT_COMPLETED'));
        }

        const offerObjectId = createReviewDto.offerId
          ? new Types.ObjectId(createReviewDto.offerId)
          : undefined;
        if (
          offerObjectId &&
          !(order.items ?? []).some(item => offerObjectId.equals(item.offerId))
        ) {
          throw new BadRequestException(appError('REVIEW_OFFER_NOT_IN_ORDER'));
        }

        // 6. The order line above is the proof the order bought this offer, so
        // it can be reviewed whatever became of the offer (owner, 2026-11-14):
        // a merchant's delete hides it (`isDeleted`), and the archive purges
        // it 30 days after that delete. While the document exists, deleted or
        // not, it must be this shop's: an order line naming another shop's
        // offer is corrupt data, not a purchase here.
        if (offerObjectId) {
          const offer = await this.offerModel
            .findById(offerObjectId)
            .setOptions({ includeDeleted: true })
            .select('establishmentId')
            .session(session)
            .lean();
          if (offer && offer.establishmentId.toString() !== createReviewDto.establishmentId) {
            throw new BadRequestException(appError('REVIEW_OFFER_MISMATCH'));
          }
        }

        // 7. Stars and highlights only (owner, 2026-10-24). Nothing the client
        // wrote is stored: an old app's comment, detailed ratings and
        // recommendation are ignored and the last two derived here. With no
        // free text there is nothing to moderate, so the review is public now;
        // reports and moderators can still hide it.
        const highlights = highlightsOf(createReviewDto.tags);
        const rating = createReviewDto.overallRating;
        const reviewData = {
          reviewerId: new Types.ObjectId(reviewerId),
          establishmentId: new Types.ObjectId(createReviewDto.establishmentId),
          orderId: new Types.ObjectId(orderId),
          ...(createReviewDto.offerId
            ? { offerId: new Types.ObjectId(createReviewDto.offerId) }
            : {}),
          type: createReviewDto.type,
          overallRating: rating,
          tags: highlights,
          detailedRatings: detailedRatingsFor(rating, highlights),
          isRecommended: isRecommendedFor(rating),
          // Every review is of a fulfilled order of the shop (step 5).
          isVerifiedPurchase: true,
          status: ReviewStatus.APPROVED,
          moderationInfo: {
            isModerated: false,
            autoModerationFlags: [],
            manualModerationRequired: false,
          },
          metrics: {
            helpfulCount: 0,
            notHelpfulCount: 0,
            reportCount: 0,
            viewCount: 0,
            shareCount: 0,
          },
        };

        review = new this.reviewModel(reviewData);
        await review.save({ session });

        await this.updateEstablishmentStats(createReviewDto.establishmentId, session);

        await this.orderModel.findByIdAndUpdate(
          orderId,
          { isRated: true, reviewId: review._id },
          { session },
        );

        // 8. Review points, once per reviewed order, in this transaction: the
        // review and its points are written together or not at all (owner,
        // 2026-10-25). A failed points write rolls the review back, so the
        // customer is told to try again rather than left reviewed and unpaid.
        if (this.gamificationService) {
          const points = await this.gamificationService.awardReviewPoints(
            reviewerId,
            orderId,
            session,
          );
          paid.account = points.account;
        }
      });

      const createdReview = review;
      if (createdReview === null) {
        throw new InternalServerErrorException(appError('REVIEW_FAILED'));
      }
      const createdReviewId = (createdReview as ReviewDocument)._id;

      // 9. After the commit: what lives outside MongoDB. The points are
      // already paid; a failure here costs a cache refresh, not the points.
      // `LoyaltyService.afterPointsCredited` logs its own failures and never
      // throws, so this catch is unreachable today; it keeps a future
      // follow-up from turning a paid review into a 500.
      if (this.gamificationService && paid.account !== undefined) {
        try {
          await this.gamificationService.afterReviewPointsCommitted(
            reviewerId,
            orderId,
            paid.account,
          );
        } catch (gamificationError) {
          this.appLogger.error(
            `Review points paid but the leaderboard was not refreshed: ${(gamificationError as Error).message}`,
            'ReviewService.Gamification',
          );
        }
      }

      // 10. Tell the listeners (the merchant's new-review email). The review
      // is committed and paid: a failure here is logged, never answered as
      // REVIEW_FAILED, which the app reads as "try again". An `@OnEvent`
      // listener cannot fail the emit (Nest catches it), but a listener added
      // on the emitter directly runs synchronously and its throw lands here.
      // The email itself is owed in MongoDB once claimed, and swept.
      try {
        await this.eventBus.emit('review.created', {
          review,
          reviewerId,
          establishmentId: createReviewDto.establishmentId,
        });
      } catch (eventError) {
        const reviewId = String(createdReviewId);
        this.appLogger.error(
          `Review ${reviewId} saved, but its review.created event failed`,
          eventError instanceof Error ? eventError : new Error(String(eventError)),
          'ReviewService.Events',
          { correlationId: request.correlationId, reviewId },
        );
      }

      // 11. The review with its reviewer and shop. Committed and paid by now:
      // a failed read is never answered as an error (`readCreatedReview`).
      const answered = await this.readCreatedReview(
        createdReview as ReviewDocument,
        request.correlationId,
      );
      return answered;
    } catch (error) {
      this.logger.error('Failed to create review:', error);
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof ForbiddenException ||
        error instanceof ConflictException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(appError('REVIEW_FAILED'));
    } finally {
      await session.endSession();
    }
  }

  async findAll(queryDto: ReviewQueryDto): Promise<{
    reviews: ReviewDocument[];
    total: number;
  }> {
    try {
      const { page = 1, limit = 10, ...filters } = queryDto;
      const skip = (page - 1) * limit;

      // Build aggregation pipeline
      const pipeline = this.buildReviewAggregationPipeline(filters, skip, limit);

      // Execute aggregation
      const [results] = await this.reviewModel.aggregate<ReviewListAggregationResult>([
        ...pipeline,
        {
          $facet: {
            reviews: [
              { $skip: skip },
              { $limit: limit },
              {
                $lookup: {
                  from: 'users',
                  localField: 'reviewerId',
                  foreignField: '_id',
                  as: 'reviewerId',
                  pipeline: [{ $project: { firstName: 1, lastName: 1, avatar: 1 } }],
                },
              },
              { $unwind: '$reviewerId' },
              {
                $lookup: {
                  from: 'establishments',
                  localField: 'establishmentId',
                  foreignField: '_id',
                  as: 'establishmentId',
                  pipeline: [{ $project: { name: 1, type: 1, averageRating: 1, totalReviews: 1 } }],
                },
              },
              { $unwind: '$establishmentId' },
            ],
            total: [{ $count: 'count' }],
          },
        },
      ]);
      const reviewList = results ?? EMPTY_REVIEW_LIST_AGGREGATION;

      const reviews = reviewList.reviews;
      const total = reviewList.total[0]?.count ?? 0;

      return { reviews, total };
    } catch (error) {
      this.logger.error('Failed to fetch reviews:', error);
      throw new InternalServerErrorException(appError('REVIEWS_LOAD_FAILED'));
    }
  }

  async findOne(id: string, viewer?: ReviewViewer): Promise<ReviewDocument> {
    try {
      if (!Types.ObjectId.isValid(id)) {
        throw new BadRequestException(appError('INVALID_ID'));
      }

      // ✅ PERFORMANCE: Single aggregation replaces findById + 4 populates (5 → 1 round-trip)
      const pipeline: PipelineStage[] = [
        { $match: { _id: new Types.ObjectId(id) } },
        ...this.buildReviewerLookup(),
        ...this.buildEstablishmentLookupForReview(true),
        ...this.buildOrderLookupForReview(),
        ...this.buildResponsesRespondedByLookup(),
      ];

      const results = await this.reviewModel.aggregate(pipeline).exec();
      const review = results[0] as ReviewDocument | undefined;

      if (!review) {
        throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
      }

      // A review moderation has not approved is visible only to the people
      // checkReviewAccess names; anyone else gets the answer an unknown id
      // gets, so the response does not reveal that it exists.
      if (viewer?.userId) {
        await this.assertMaySeeReview(review, viewer);
      }

      // Increment view count
      if (viewer?.userId) {
        await this.incrementViewCount(id);
      }

      return review;
    } catch (error) {
      this.logger.error(`Failed to fetch review ${id}:`, error);
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(appError('REVIEWS_LOAD_FAILED'));
    }
  }

  /**
   * Handle review interactions (helpful/not helpful)
   */
  async handleInteraction(
    reviewId: string,
    interactionDto: ReviewInteractionDto,
    viewer: ReviewViewer,
  ): Promise<ReviewDocument> {
    const { userId } = viewer;
    try {
      const review = await this.reviewModel.findById(reviewId);
      if (!review) {
        throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
      }
      await this.assertMaySeeReview(review, viewer);
      await this.assertManagerOnOwnPoint(review, viewer);

      const userObjectId = new Types.ObjectId(userId);

      // Remove any existing interaction from this user
      review.helpfulVoters = review.helpfulVoters.filter(voterId => voterId.toString() !== userId);
      review.notHelpfulVoters = review.notHelpfulVoters.filter(
        voterId => voterId.toString() !== userId,
      );

      // Add new interaction
      if (interactionDto.interactionType === 'helpful') {
        review.helpfulVoters.push(userObjectId);
        review.metrics.helpfulCount = review.helpfulVoters.length;
      } else {
        review.notHelpfulVoters.push(userObjectId);
        review.metrics.notHelpfulCount = review.notHelpfulVoters.length;
      }

      await review.save();

      // Emit interaction event
      await this.eventBus.emit('review.interaction', {
        reviewId,
        userId,
        interactionType: interactionDto.interactionType,
      });

      return review;
    } catch (error) {
      this.logger.error(`Failed to handle review interaction:`, error);
      if (error instanceof NotFoundException || error instanceof ForbiddenException) {
        throw error;
      }
      throw new InternalServerErrorException(appError('REVIEW_FAILED'));
    }
  }

  async reportReview(
    reviewId: string,
    reportDto: ReviewReportDto,
    viewer: ReviewViewer,
  ): Promise<{ message: string }> {
    const { userId } = viewer;
    try {
      const review = await this.reviewModel.findById(reviewId);
      if (!review) {
        throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
      }
      await this.assertMaySeeReview(review, viewer);
      await this.assertManagerOnOwnPoint(review, viewer);
      const existingReport = review.reports.find(report => report.reportedBy.toString() === userId);
      if (existingReport) {
        throw new ConflictException(appError('REVIEW_ALREADY_REPORTED'));
      }
      const report = {
        reportedBy: new Types.ObjectId(userId),
        reason: reportDto.reason,
        reportedAt: new Date(),
        isResolved: false,
        additionalDetails: reportDto.additionalDetails,
      };

      review.reports.push(report);
      review.metrics.reportCount = review.reports.length;

      // Auto-flag review if it has multiple reports
      if (review.reports.length >= 3 && review.status === ReviewStatus.APPROVED) {
        review.status = ReviewStatus.FLAGGED;
        review.moderationInfo.manualModerationRequired = true;
      }

      await review.save();

      // Emit report event
      await this.eventBus.emit('review.reported', {
        reviewId,
        reporterId: userId,
        reason: reportDto.reason,
        reportCount: review.reports.length,
      });

      return { message: 'Review reported successfully' };
    } catch (error) {
      this.logger.error(`Failed to report review ${reviewId}:`, error);
      if (
        error instanceof NotFoundException ||
        error instanceof ConflictException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      throw new InternalServerErrorException(appError('REVIEW_FAILED'));
    }
  }

  async moderateReview(
    reviewId: string,
    moderationDto: ReviewModerationDto,
    moderatorId: string,
  ): Promise<ReviewDocument> {
    try {
      const review = await this.reviewModel.findById(reviewId);
      if (!review) {
        throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
      }

      const previousStatus = review.status;

      review.status = moderationDto.status;
      review.moderationInfo = {
        ...review.moderationInfo,
        isModerated: true,
        moderatedBy: new Types.ObjectId(moderatorId),
        moderatedAt: new Date(),
        moderationReason: moderationDto.moderationReason,
        manualModerationRequired: false,
      };

      await review.save();

      // Update establishment stats if review was approved/rejected
      if (previousStatus !== moderationDto.status) {
        await this.updateEstablishmentStats(review.establishmentId.toString());
      }

      // Emit moderation event
      await this.eventBus.emit('review.moderated', {
        reviewId,
        moderatorId,
        previousStatus,
        newStatus: moderationDto.status,
        reason: moderationDto.moderationReason,
      });

      return this.findOne(reviewId);
    } catch (error) {
      this.logger.error(`Failed to moderate review ${reviewId}:`, error);
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException(appError('REVIEW_FAILED'));
    }
  }

  /**
   * The establishments a caller may see review figures for. `requestedEstablishmentId`
   * narrows the set; it never widens it (see `resolveEstablishmentScope`).
   */
  async resolveAnalyticsScope(
    caller: EstablishmentScopeCaller,
    requestedEstablishmentId?: string,
  ): Promise<EstablishmentScope> {
    const scope = await resolveEstablishmentScope(
      this.establishmentModel,
      caller,
      requestedEstablishmentId ? [requestedEstablishmentId] : undefined,
    );
    return scope;
  }

  /**
   * @param scope the establishments to count, from `resolveAnalyticsScope`;
   *   `null` counts every establishment. `analyticsDto.establishmentId` is
   *   not read here: it is a request, and the scope is the answer to it.
   */
  async getAnalytics(
    analyticsDto: ReviewAnalyticsDto,
    scope: EstablishmentScope,
  ): Promise<ReviewAnalytics> {
    try {
      const pipeline: PipelineStage[] = [];

      // Approved reviews only, as the public summary counts them: a review
      // moderation held back, rejected or hid is not in the figures the
      // merchant reviews page shows. No caller needs the other statuses here
      // (the admin dashboard has its own figures, AdminAnalyticsService).
      const matchStage: FilterQuery<ReviewDocument> = {
        isDeleted: { $ne: true },
        status: ReviewStatus.APPROVED,
        ...establishmentScopeMatch(scope),
      };

      if (analyticsDto.startDate || analyticsDto.endDate) {
        const createdAtFilter: { $gte?: Date; $lte?: Date } = {};
        if (analyticsDto.startDate) {
          createdAtFilter.$gte = new Date(analyticsDto.startDate);
        }
        if (analyticsDto.endDate) {
          createdAtFilter.$lte = new Date(analyticsDto.endDate);
        }

        matchStage.createdAt = createdAtFilter;
      }

      pipeline.push({ $match: matchStage });

      // Facet for multiple analytics
      pipeline.push({
        $facet: {
          overview: [
            {
              $group: {
                _id: null,
                totalReviews: { $sum: 1 },
                averageRating: { $avg: '$overallRating' },
                totalViews: { $sum: '$metrics.viewCount' },
                totalHelpfulVotes: { $sum: '$metrics.helpfulCount' },
                totalShares: { $sum: '$metrics.shareCount' },
                averageEngagementScore: { $avg: '$engagementScore' },
              },
            },
          ],
          ratingDistribution: [
            {
              $group: {
                _id: wholeStarExpression(),
                count: { $sum: 1 },
              },
            },
            { $sort: { _id: 1 } },
          ],
          reviewTrends: [
            {
              $group: {
                _id: {
                  // Tunis days and months, not UTC ones.
                  $dateToString: {
                    format: this.getDateFormat(analyticsDto.groupBy),
                    date: '$createdAt',
                    timezone: BUSINESS_TIMEZONE,
                  },
                },
                count: { $sum: 1 },
                averageRating: { $avg: '$overallRating' },
              },
            },
            { $sort: { _id: 1 } },
            { $limit: 50 },
          ],
        },
      });

      const [results] =
        await this.reviewModel.aggregate<ReviewAnalyticsFacetAggregationResult>(pipeline);
      const analyticsResult = results ?? EMPTY_REVIEW_ANALYTICS_FACET;

      // Format results
      const overview = analyticsResult.overview[0] ?? EMPTY_REVIEW_ANALYTICS_OVERVIEW;
      // Keyed by whole star, '1'..'5', like the public summary, the admin
      // analytics and the shared `ReviewSummary.ratingBreakdown`.
      const ratingDistribution = analyticsResult.ratingDistribution.reduce(
        (acc: Record<string, number>, item) => {
          acc[String(item._id)] = item.count;
          return acc;
        },
        {},
      );

      const reviewTrends = analyticsResult.reviewTrends.map(item => ({
        date: item._id,
        count: item.count,
        averageRating: Math.round(item.averageRating * 100) / 100,
      }));

      return {
        totalReviews: overview.totalReviews ?? 0,
        averageRating: Math.round((overview.averageRating ?? 0) * 100) / 100,
        ratingDistribution,
        reviewTrends,
        engagementMetrics: {
          totalViews: overview.totalViews ?? 0,
          totalHelpfulVotes: overview.totalHelpfulVotes ?? 0,
          totalShares: overview.totalShares ?? 0,
          averageEngagementScore: Math.round((overview.averageEngagementScore ?? 0) * 100) / 100,
        },
      };
    } catch (error) {
      this.logger.error('Failed to get review analytics:', error);
      throw new InternalServerErrorException(appError('REVIEWS_LOAD_FAILED'));
    }
  }

  async bulkModerationReviews(
    bulkDto: BulkReviewModerationDto,
    moderatorId: string,
  ): Promise<{ processed: number; failed: string[] }> {
    const processed = [];
    const failed = [];

    for (const reviewId of bulkDto.reviewIds) {
      try {
        const statusMap = {
          approve: ReviewStatus.APPROVED,
          reject: ReviewStatus.REJECTED,
          flag: ReviewStatus.FLAGGED,
          spam: ReviewStatus.SPAM,
        };

        await this.moderateReview(
          reviewId,
          {
            status: statusMap[bulkDto.action],
            moderationReason: bulkDto.reason ?? `Bulk ${bulkDto.action}`,
          },
          moderatorId,
        );

        processed.push(reviewId);
      } catch (error) {
        this.logger.error(`Failed to bulk moderate review ${reviewId}:`, error);
        failed.push(reviewId);
      }
    }

    return { processed: processed.length, failed };
  }

  async remove(id: string, viewer: ReviewViewer, reason?: string): Promise<{ message: string }> {
    const { userId } = viewer;
    const session = await this.reviewModel.db.startSession();

    try {
      await session.withTransaction(async () => {
        const review = await this.reviewModel.findById(id).session(session);
        if (!review) {
          throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
        }

        // Check permissions
        await this.assertIsReviewerOrAdmin(review, viewer);

        // Soft delete
        await this.reviewModel.findByIdAndUpdate(
          id,
          {
            isDeleted: true,
            deletedAt: new Date(),
            deletedBy: userId,
            deletionReason: reason ?? 'User requested deletion',
          },
          { session },
        );

        // Update establishment stats
        await this.updateEstablishmentStats(review.establishmentId.toString(), session);
      });

      // Emit deletion event
      await this.eventBus.emit('review.deleted', {
        reviewId: id,
        deletedBy: userId,
        reason,
      });

      return { message: 'Review deleted successfully' };
    } catch (error) {
      this.logger.error(`Failed to delete review ${id}:`, error);
      if (error instanceof NotFoundException || error instanceof ForbiddenException) {
        throw error;
      }
      throw new InternalServerErrorException(appError('REVIEW_FAILED'));
    } finally {
      await session.endSession();
    }
  }

  async getMerchantReviews(
    establishmentIds: string[],
    queryDto: ReviewQueryDto,
  ): Promise<{
    reviews: ReviewDocument[];
    total: number;
  }> {
    try {
      const objectIds = establishmentIds.map(id => new Types.ObjectId(id));

      const { establishmentId: _removedId, ...queryWithoutEstId } = queryDto;
      const modifiedQuery = queryWithoutEstId;
      const pipeline = this.buildReviewAggregationPipeline(modifiedQuery, 0, 0);
      const firstStage = pipeline[0];
      if (firstStage && '$match' in firstStage) {
        firstStage.$match['establishmentId'] = { $in: objectIds };
      }

      const { page = 1, limit = 10 } = queryDto;
      const skip = (page - 1) * limit;

      const [results] = await this.reviewModel.aggregate<ReviewListAggregationResult>([
        ...pipeline,
        {
          $facet: {
            reviews: [
              { $skip: skip },
              { $limit: limit },
              {
                $lookup: {
                  from: 'users',
                  localField: 'reviewerId',
                  foreignField: '_id',
                  as: 'reviewerId',
                  pipeline: [{ $project: { firstName: 1, lastName: 1, avatar: 1 } }],
                },
              },
              { $unwind: '$reviewerId' },
              {
                $lookup: {
                  from: 'establishments',
                  localField: 'establishmentId',
                  foreignField: '_id',
                  as: 'establishmentId',
                  pipeline: [{ $project: { name: 1, type: 1, averageRating: 1, totalReviews: 1 } }],
                },
              },
              { $unwind: '$establishmentId' },
            ],
            total: [{ $count: 'count' }],
          },
        },
      ]);
      const merchantReviewList = results ?? EMPTY_REVIEW_LIST_AGGREGATION;

      return {
        reviews: merchantReviewList.reviews,
        total: merchantReviewList.total[0]?.count ?? 0,
      };
    } catch (error) {
      this.logger.error('Failed to get merchant reviews:', error);
      throw new InternalServerErrorException(appError('REVIEWS_LOAD_FAILED'));
    }
  }

  /**
   * Get establishment review summary
   */
  async getEstablishmentReviewSummary(establishmentId: string): Promise<ReviewSummary> {
    try {
      const pipeline: PipelineStage[] = [
        {
          $match: {
            establishmentId: new Types.ObjectId(establishmentId),
            status: ReviewStatus.APPROVED,
            isDeleted: { $ne: true },
          },
        },
        {
          $group: {
            _id: null,
            totalReviews: { $sum: 1 },
            averageRating: { $avg: '$overallRating' },
            ratingBreakdown: {
              $push: '$overallRating',
            },
            averageDetailedRatings: {
              $push: '$detailedRatings',
            },
            totalHelpfulVotes: { $sum: '$metrics.helpfulCount' },
          },
        },
      ];

      const [result] =
        await this.reviewModel.aggregate<EstablishmentReviewSummaryAggregationResult>(pipeline);

      if (result === null || result === undefined) {
        return {
          totalReviews: 0,
          averageRating: 0,
          ratingBreakdown: {},
          averageDetailedRatings: {},
          averageHelpfulness: 0,
        };
      }

      // Process rating breakdown
      const ratingCounts = result.ratingBreakdown.reduce(
        (acc: Record<number, number>, rating: number) => {
          const star = wholeStar(rating);
          acc[star] = (acc[star] ?? 0) + 1;
          return acc;
        },
        {},
      );

      // Calculate average detailed ratings
      const detailedRatingsSum = result.averageDetailedRatings.reduce(
        (
          acc: Record<string, { sum: number; count: number }>,
          ratings: Record<string, number> | null,
        ) => {
          if (ratings !== null && ratings !== undefined) {
            Object.keys(ratings).forEach(key => {
              const ratingValue = ratings[key];
              if (ratingValue !== null && ratingValue !== undefined) {
                acc[key] = acc[key] ?? { sum: 0, count: 0 };
                acc[key].sum += ratingValue;
                acc[key].count += 1;
              }
            });
          }
          return acc;
        },
        {},
      );

      const averageDetailedRatings = Object.keys(detailedRatingsSum).reduce<Record<string, number>>(
        (acc, key) => {
          const ratingStats = detailedRatingsSum[key];
          if (ratingStats !== null && ratingStats !== undefined) {
            acc[key] = Math.round((ratingStats.sum / ratingStats.count) * 100) / 100;
          }
          return acc;
        },
        {},
      );

      return {
        totalReviews: result.totalReviews,
        averageRating: Math.round((result.averageRating ?? 0) * 100) / 100,
        ratingBreakdown: ratingCounts,
        averageDetailedRatings,
        averageHelpfulness:
          result.totalReviews > 0
            ? Math.round((result.totalHelpfulVotes / result.totalReviews) * 100) / 100
            : 0,
      };
    } catch (error) {
      this.logger.error('Failed to get establishment review summary:', error);
      throw new InternalServerErrorException(appError('REVIEWS_LOAD_FAILED'));
    }
  }

  async getUserReviewStats(userId: string): Promise<Record<string, unknown>> {
    try {
      const pipeline: PipelineStage[] = [
        {
          $match: {
            reviewerId: new Types.ObjectId(userId),
            isDeleted: { $ne: true },
          },
        },
        {
          $group: {
            _id: null,
            totalReviews: { $sum: 1 },
            averageRating: { $avg: '$overallRating' },
            totalHelpfulVotes: { $sum: '$metrics.helpfulCount' },
            totalViews: { $sum: '$metrics.viewCount' },
            verifiedReviews: { $sum: { $cond: ['$isVerifiedPurchase', 1, 0] } },
            statusBreakdown: { $push: '$status' },
            monthlyReviews: {
              $push: {
                // The Tunis month, not the UTC one.
                $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: BUSINESS_TIMEZONE },
              },
            },
          },
        },
      ];

      const [result] = await this.reviewModel.aggregate<UserReviewStatsAggregationResult>(pipeline);

      if (result === null || result === undefined) {
        return {
          totalReviews: 0,
          averageRating: 0,
          totalHelpfulVotes: 0,
          averageHelpfulness: 0,
          verificationRate: 0,
          statusBreakdown: {},
          monthlyActivity: {},
        };
      }

      // Process status breakdown
      const statusCounts = result.statusBreakdown.reduce(
        (acc: Record<string, number>, status: string) => {
          acc[status] = (acc[status] ?? 0) + 1;
          return acc;
        },
        {},
      );

      // Process monthly activity
      const monthlyActivity = result.monthlyReviews.reduce(
        (acc: Record<string, number>, month: string) => {
          acc[month] = (acc[month] ?? 0) + 1;
          return acc;
        },
        {},
      );

      return {
        totalReviews: result.totalReviews,
        averageRating: Math.round(result.averageRating * 100) / 100,
        totalHelpfulVotes: result.totalHelpfulVotes,
        averageHelpfulness:
          result.totalReviews > 0
            ? Math.round((result.totalHelpfulVotes / result.totalReviews) * 100) / 100
            : 0,
        verificationRate:
          result.totalReviews > 0
            ? Math.round((result.verifiedReviews / result.totalReviews) * 100)
            : 0,
        statusBreakdown: statusCounts,
        monthlyActivity,
      };
    } catch (error) {
      this.logger.error('Failed to get user review stats:', error);
      throw new InternalServerErrorException(appError('REVIEWS_LOAD_FAILED'));
    }
  }

  /**
   * The highlights picked most in the last `days` days, most picked first:
   * `{ keyword, count }`, where `keyword` is a highlight key (`food`,
   * `value`, ...). Reviews carry no text to mine any more (owner,
   * 2026-10-24), so the old sentiment keywords are gone; tags outside the
   * highlight set, on reviews written before it, are not counted.
   *
   * @param scope as for `getAnalytics`: `null` reads every establishment.
   */
  async getTrendingKeywords(
    scope: EstablishmentScope,
    days: number = 30,
  ): Promise<Array<{ keyword: string; count: number }>> {
    try {
      const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const matchStage: FilterQuery<ReviewDocument> = {
        status: ReviewStatus.APPROVED,
        isDeleted: { $ne: true },
        createdAt: { $gte: startDate },
        tags: { $in: [...REVIEW_HIGHLIGHTS] },
        ...establishmentScopeMatch(scope),
      };
      const pipeline: PipelineStage[] = [
        { $match: matchStage },
        // Each highlight once per review, even on a review stored with a repeat.
        { $project: { highlight: { $setIntersection: ['$tags', [...REVIEW_HIGHLIGHTS]] } } },
        { $unwind: '$highlight' },
        { $group: { _id: '$highlight', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ];

      const results = await this.reviewModel.aggregate<TrendingKeywordAggregationResult>(pipeline);

      return results.map(item => ({ keyword: item._id, count: item.count }));
    } catch (error) {
      this.logger.error('Failed to get trending keywords:', error);
      return [];
    }
  }

  /**
   * Counts a share. Same rule as voting and reporting: a review the caller
   * may not see, like an unknown id, answers 404 and is not counted.
   *
   * Only the count is kept: `metrics.shareCount` is what is read (the
   * analytics' total shares). Each share used to be appended to
   * `metadata.shares` with a platform string from the request body,
   * unchecked and uncapped, which nothing read: one caller could grow a
   * review toward the 16 MB document limit (where this `$inc` fails too),
   * and every review read sent the list to clients. Migration
   * 20261025-01-unset-review-metadata-shares removes the stored lists.
   */
  async incrementShareCount(reviewId: string, viewer: ReviewViewer): Promise<void> {
    const review = await this.reviewModel
      .findById(reviewId)
      .select('status reviewerId establishmentId')
      .lean<ReviewRefs>()
      .exec();
    if (!review) {
      throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
    }
    await this.assertMaySeeReview(review, viewer);
    await this.assertManagerOnOwnPoint(review, viewer);
    try {
      await this.reviewModel.findByIdAndUpdate(reviewId, {
        $inc: { 'metrics.shareCount': 1 },
      });
    } catch (error) {
      this.logger.error(`Failed to increment share count for review ${reviewId}:`, error);
    }
  }

  // =========================================================================
  // REUSABLE $lookup PIPELINE BUILDERS (replaces .populate() — 1 round-trip)
  // =========================================================================

  private buildReviewerLookup(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'users',
          let: { refId: '$reviewerId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
            { $project: { _id: 1, firstName: 1, lastName: 1, avatar: 1 } },
          ],
          as: '_reviewerDoc',
        },
      },
      { $unwind: { path: '$_reviewerDoc', preserveNullAndEmptyArrays: true } },
      { $addFields: { reviewerId: '$_reviewerDoc' } },
      { $project: { _reviewerDoc: 0 } },
    ];
  }

  private buildEstablishmentLookupForReview(includeAddress = false): PipelineStage[] {
    const fields: Record<string, 1> = {
      _id: 1,
      name: 1,
      type: 1,
      averageRating: 1,
      totalReviews: 1,
    };
    if (includeAddress) {
      fields['address'] = 1;
    }

    return [
      {
        $lookup: {
          from: 'establishments',
          let: { refId: '$establishmentId' },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$refId'] } } }, { $project: fields }],
          as: '_establishmentDoc',
        },
      },
      { $unwind: { path: '$_establishmentDoc', preserveNullAndEmptyArrays: true } },
      { $addFields: { establishmentId: '$_establishmentDoc' } },
      { $project: { _establishmentDoc: 0 } },
    ];
  }

  private buildOrderLookupForReview(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'orders',
          let: { refId: '$orderId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
            { $project: { _id: 1, orderNumber: 1, status: 1, createdAt: 1 } },
          ],
          as: '_orderDoc',
        },
      },
      { $unwind: { path: '$_orderDoc', preserveNullAndEmptyArrays: true } },
      { $addFields: { orderId: '$_orderDoc' } },
      { $project: { _orderDoc: 0 } },
    ];
  }

  /**
   * Populates `responses[].respondedBy` with user details.
   * Uses $map + $lookup pattern for nested array population.
   */
  private buildResponsesRespondedByLookup(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'users',
          let: { responderIds: '$responses.respondedBy' },
          pipeline: [
            { $match: { $expr: { $in: ['$_id', { $ifNull: ['$$responderIds', []] }] } } },
            { $project: { _id: 1, firstName: 1, lastName: 1 } },
          ],
          as: '_respondersDoc',
        },
      },
      {
        $addFields: {
          responses: {
            $map: {
              input: '$responses',
              as: 'resp',
              in: {
                $mergeObjects: [
                  '$$resp',
                  {
                    respondedBy: {
                      $arrayElemAt: [
                        {
                          $filter: {
                            input: '$_respondersDoc',
                            as: 'u',
                            cond: { $eq: ['$$u._id', '$$resp.respondedBy'] },
                          },
                        },
                        0,
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
      { $project: { _respondersDoc: 0 } },
    ];
  }

  /**
   * Whether the viewer may see this review. An approved review is public.
   * One moderation has not approved is seen by staff, its author, and the
   * people who work on the reviewed establishment (its owner, its assigned
   * location manager). Ids are compared through `refIdOf`, because
   * `findOne` hands this a review whose refs a `$lookup` replaced.
   */
  private async checkReviewAccess(review: ReviewRefs, viewer: ReviewViewer): Promise<boolean> {
    if (viewer.role === UserRole.ADMIN || viewer.role === UserRole.MODERATOR) {
      return true;
    }
    if (review.status === ReviewStatus.APPROVED) {
      return true;
    }
    if (refIdOf(review.reviewerId) === viewer.userId) {
      return true;
    }
    const establishmentId = refIdOf(review.establishmentId);
    if (viewer.role === UserRole.LOCATION_MANAGER) {
      return establishmentId !== undefined && viewer.assignedEstablishmentId === establishmentId;
    }
    if (viewer.role !== UserRole.MERCHANT) {
      return false;
    }
    const owns = await this.ownsEstablishment(establishmentId, viewer.userId);
    return owns;
  }

  /** Whether `userId` owns the establishment. A missing one is owned by no one. */
  private async ownsEstablishment(
    establishmentId: string | undefined,
    userId: string,
  ): Promise<boolean> {
    if (establishmentId === undefined || !Types.ObjectId.isValid(establishmentId)) {
      return false;
    }
    const establishment = await this.establishmentModel
      .findById(establishmentId)
      .select('ownerId')
      .lean<{ ownerId?: unknown }>()
      .exec();
    return refIdOf(establishment?.ownerId) === userId;
  }

  /** 404, as for an unknown id, when the viewer may not see the review. */
  private async assertMaySeeReview(review: ReviewRefs, viewer: ReviewViewer): Promise<void> {
    const mayRead = await this.checkReviewAccess(review, viewer);
    if (!mayRead) {
      throw new NotFoundException(appError('REVIEW_NOT_FOUND'));
    }
  }

  /**
   * A location manager votes on, reports and shares the reviews of their own
   * point only (403 on another point's, and on every review with no point).
   * Other roles are not held to an establishment here: a merchant acts on
   * any review they can see, as before.
   */
  private async assertManagerOnOwnPoint(review: ReviewRefs, viewer: ReviewViewer): Promise<void> {
    if (viewer.role !== UserRole.LOCATION_MANAGER) {
      return;
    }
    const scope = await resolveEstablishmentScope(this.establishmentModel, viewer);
    assertInEstablishmentScope(scope, review.establishmentId);
  }

  /**
   * Only the author or an administrator changes or deletes a review. Anyone
   * else gets 403 on a review they can see and 404 on one they cannot.
   */
  private async assertIsReviewerOrAdmin(review: ReviewRefs, viewer: ReviewViewer): Promise<void> {
    if (viewer.role === UserRole.ADMIN || refIdOf(review.reviewerId) === viewer.userId) {
      return;
    }
    await this.assertMaySeeReview(review, viewer);
    throw new ForbiddenException(appError('REVIEW_NOT_YOURS'));
  }

  /**
   * The review just committed, with its reviewer and shop (2 lookups, 1 round
   * trip). Read twice at most. When both fail (an error, or the review not
   * found), the review is answered as written, with `reviewerId` and
   * `establishmentId` null where the read would have put the reviewer and
   * the shop, and the failure is logged: the review is committed and paid,
   * and an error would tell the app to try again. The one client that
   * creates a review (mobile `reviewsService.createReview`) reads only that
   * the call succeeded.
   */
  private async readCreatedReview(
    created: ReviewDocument,
    correlationId: string | undefined,
  ): Promise<ReviewDocument> {
    const pipeline: PipelineStage[] = [
      { $match: { _id: created._id } },
      ...this.buildReviewerLookup(),
      ...this.buildEstablishmentLookupForReview(),
    ];
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= CREATED_REVIEW_READ_ATTEMPTS; attempt += 1) {
      try {
        const [populated] = await this.reviewModel.aggregate<ReviewDocument>(pipeline).exec();
        if (populated) {
          return populated;
        }
        lastError = new Error('the review was not found');
      } catch (readError) {
        lastError = readError;
      }
    }

    const reviewId = String(created._id);
    this.appLogger.error(
      `Review ${reviewId} saved, but reading it back failed twice; answered as written`,
      lastError instanceof Error ? lastError : new Error(String(lastError)),
      'ReviewService.Create',
      { correlationId, reviewId },
    );
    // The populated read's shape, from the document this request wrote: a
    // plain object like the aggregate's own result, which the method type
    // also calls a ReviewDocument. Nothing reads document methods on it.
    const asWritten = {
      ...created.toObject(),
      reviewerId: null,
      establishmentId: null,
    };
    return asWritten as unknown as ReviewDocument;
  }

  /**
   * The live review of an order, by anyone: an order has one customer, so the
   * review belongs to the order (`ONE_LIVE_REVIEW_PER_ORDER_INDEX`, which
   * this filter covers). A request racing this one cannot get past both: the
   * create transaction also writes the order, so the later of two concurrent
   * transactions hits a write conflict and `withTransaction` retries it, and
   * the retry finds the review here. The index therefore never answers a
   * create with a duplicate-key error; it guards every other writer.
   *
   * A review the reviewer deleted does not count, so the order can be reviewed
   * again; its points are not paid again (`GamificationService.awardReviewPoints`).
   */
  private async findExistingReview(
    orderId: string,
    session: ClientSession,
  ): Promise<ReviewDocument | null> {
    // The ObjectId, as every review is written: this path is not cast from a
    // string (backend rule 10), so a string filter alone matched nothing and a
    // second review of the same order was accepted. And the string, as a
    // legacy or seeded row may hold it: the unique index does not reach that
    // row until migration 20261026-01 rewrites it. `$ne: true` counts a null
    // or missing `isDeleted` as live, as every reader does.
    const review = await this.reviewModel
      .findOne({
        orderId: { $in: [new Types.ObjectId(orderId), orderId] },
        isDeleted: { $ne: true },
      })
      .session(session);
    return review;
  }

  /**
   * Update establishment statistics (shared with the admin-deletion cascade,
   * see `recomputeEstablishmentReviewStats`).
   */
  private async updateEstablishmentStats(
    establishmentId: string,
    session?: ClientSession,
  ): Promise<void> {
    try {
      await recomputeEstablishmentReviewStats(
        this.reviewModel,
        this.establishmentModel,
        establishmentId,
        session,
      );
    } catch (error) {
      this.logger.error(`Failed to update establishment stats for ${establishmentId}:`, error);
      // Don't throw error to avoid breaking the main operation
    }
  }

  /**
   * Increment view count for review
   */
  private async incrementViewCount(reviewId: string): Promise<void> {
    try {
      await this.reviewModel.findByIdAndUpdate(reviewId, { $inc: { 'metrics.viewCount': 1 } });
    } catch (error) {
      this.logger.error(`Failed to increment view count for review ${reviewId}:`, error);
      // Don't throw error to avoid breaking the main operation
    }
  }

  /**
   * Build aggregation pipeline for reviews
   */
  private buildReviewAggregationPipeline(
    filters: Partial<ReviewQueryDto>,
    _skip: number,
    _limit: number,
  ): PipelineStage[] {
    const pipeline: PipelineStage[] = [];

    // Match stage
    const matchStage: FilterQuery<ReviewDocument> = { isDeleted: { $ne: true } };

    if (filters.status !== null && filters.status !== undefined) {
      matchStage.status = filters.status;
    }

    if (filters.establishmentId) {
      matchStage.establishmentId = new Types.ObjectId(filters.establishmentId);
    }

    if (filters.reviewerId) {
      matchStage.reviewerId = new Types.ObjectId(filters.reviewerId);
    }

    if (filters.type !== null && filters.type !== undefined) {
      matchStage.type = filters.type;
    }

    if (filters.minRating || filters.maxRating) {
      const overallRatingFilter: { $gte?: number; $lte?: number } = {};
      if (filters.minRating) {
        overallRatingFilter.$gte = filters.minRating;
      }
      if (filters.maxRating) {
        overallRatingFilter.$lte = filters.maxRating;
      }

      matchStage.overallRating = overallRatingFilter;
    }

    if (filters.verifiedPurchaseOnly === true) {
      matchStage.isVerifiedPurchase = true;
    }

    if (filters.recommendedOnly === true) {
      matchStage.isRecommended = true;
    }

    if (filters.fromDate || filters.toDate) {
      const createdAtFilter: { $gte?: Date; $lte?: Date } = {};
      if (filters.fromDate) {
        createdAtFilter.$gte = new Date(filters.fromDate);
      }
      if (filters.toDate) {
        createdAtFilter.$lte = new Date(filters.toDate);
      }

      matchStage.createdAt = createdAtFilter;
    }

    if (filters.tags) {
      const tagArray = filters.tags.split(',').map(tag => tag.trim());
      matchStage.tags = { $in: tagArray };
    }

    pipeline.push({ $match: matchStage });

    // Sort stage
    const sortField = filters.sortBy ?? 'createdAt';
    const sortOrder = filters.sortOrder === 'asc' ? 1 : -1;

    if (sortField === 'helpfulCount') {
      pipeline.push({ $sort: { 'metrics.helpfulCount': sortOrder } });
    } else if (sortField === 'engagementScore') {
      pipeline.push({ $sort: { engagementScore: sortOrder } });
    } else {
      pipeline.push({ $sort: { [sortField]: sortOrder } });
    }

    return pipeline;
  }

  /**
   * Get date format for grouping based on period
   */
  private getDateFormat(groupBy: string = 'month'): string {
    const formats: Record<'day' | 'week' | 'month' | 'year', string> = {
      day: '%Y-%m-%d',
      week: '%Y-%U',
      month: '%Y-%m',
      year: '%Y',
    };
    return groupBy in formats ? formats[groupBy as keyof typeof formats] : formats.month;
  }

  // ================================
  // CRON JOBS FOR MAINTENANCE
  // ================================
  // NOTE: cleanupDeletedReviews() removed — replaced by centralized
  // ArchiveModule cron (5 AM) that archives + purges all entities.

  /**
   * Re-calculate establishment ratings periodically
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async recalculateEstablishmentRatings(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.REVIEW_CLEANUP, CronLockTtl.HEAVY, async () => {
      await this.runRatingRecalculation();
    });
  }

  private async runRatingRecalculation(): Promise<void> {
    try {
      const establishments = await this.establishmentModel
        .find({
          status: 'active',
        })
        .select('_id')
        .lean();

      let updated = 0;
      for (const establishment of establishments) {
        await this.updateEstablishmentStats(establishment._id.toString());
        updated++;
      }

      this.logger.log(`Recalculated ratings for ${updated} establishments`);
    } catch (error) {
      this.logger.error('Failed to recalculate establishment ratings:', error);
    }
  }
}
