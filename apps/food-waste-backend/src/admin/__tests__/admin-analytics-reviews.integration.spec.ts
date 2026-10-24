/**
 * The admin dashboard's review figures, against a real MongoDB.
 *
 * Merchants cannot reply to a review and no sentiment is computed any more
 * (owner, 2026-10-24). Stored reviews keep their old `responses` and
 * `sentimentAnalysis`, so a response rate or sentiment breakdown built on them
 * could only shrink toward zero. Neither is reported. The moderation queue
 * stays: three reports still flag a review for a moderator. Nor are the top
 * reviewed establishments computed: no response ever carried them.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { ReviewSchema, ReviewStatus } from '../../reviews/schemas/review.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { AnalyticsPeriodType } from '../dto/admin-analytics.dto';
import { AdminAnalyticsService } from '../services/admin-analytics.service';

const MONGO_URI = requireMongoTestUri();

/** Every review figure the dashboard gets, with or without details. */
const REMAINING_FIGURES = {
  totalReviews: 3,
  averageRating: 4,
  ratingDistribution: { '4': 3 },
  flaggedReviews: 1,
  reviewsModerationQueue: 1,
};

describe('AdminAnalyticsService - review figures against a real MongoDB', () => {
  let connection: Connection;
  let service: AdminAnalyticsService;

  const establishmentId = new Types.ObjectId();

  const review = (status: ReviewStatus, extra: Record<string, unknown> = {}) => ({
    _id: new Types.ObjectId(),
    establishmentId,
    reviewerId: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    status,
    overallRating: 4,
    isDeleted: false,
    sentimentAnalysis: { sentiment: 'positive', confidence: 0.9, keywords: [] },
    metrics: { helpfulCount: 0, shareCount: 0, viewCount: 0, reportCount: 0 },
    responses: [],
    moderationInfo: { isModerated: false, manualModerationRequired: false },
    createdAt: new Date(Date.now() - 60 * 60 * 1000),
    ...extra,
  });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_analytics_reviews_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const reviewModel = connection.model('Review', ReviewSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);

    service = Object.create(AdminAnalyticsService.prototype) as AdminAnalyticsService;
    Object.assign(service, {
      userModel: connection.model('User', UserSchema),
      establishmentModel,
      orderModel: connection.model('Order', OrderSchema),
      offerModel: connection.model('Offer', OfferSchema),
      reviewModel,
      redisCache: {
        getOrSet: async (_k: string, factory: () => Promise<unknown>) => {
          const fresh = await factory();
          return fresh;
        },
      },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });

    await establishmentModel.collection.insertOne({
      _id: establishmentId,
      name: 'Reviewed Shop',
      type: 'restaurant',
      status: 'active',
      createdAt: new Date(),
    } as never);

    await reviewModel.collection.insertMany([
      // A stored review from before 2026-10-24, with a merchant reply.
      review(ReviewStatus.APPROVED, {
        responses: [
          {
            responseText: 'Thank you',
            respondedBy: new Types.ObjectId(),
            respondedAt: new Date(),
          },
        ],
      }),
      review(ReviewStatus.APPROVED),
      // Flagged by three reports: still waiting for a moderator.
      review(ReviewStatus.FLAGGED, {
        reports: [1, 2, 3].map(() => ({
          reportedBy: new Types.ObjectId(),
          reason: 'spam',
          reportedAt: new Date(),
          isResolved: false,
        })),
        moderationInfo: { isModerated: false, manualModerationRequired: true },
      }),
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it.each([false, true])(
    'reports no response rate or sentiment (includeDetails %s)',
    async includeDetails => {
      const { reviews } = await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.ALL_TIME,
        includeDetails,
      });

      expect(reviews).not.toHaveProperty('responseRate');
      expect(reviews).not.toHaveProperty('sentimentTrends');
      expect(reviews).not.toHaveProperty('totalResponseCount');
    },
  );

  it.each([false, true])(
    'keeps the figures that remain, the moderation queue among them (includeDetails %s)',
    async includeDetails => {
      const { reviews } = await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.ALL_TIME,
        includeDetails,
      });

      expect(reviews).toEqual(REMAINING_FIGURES);
    },
  );

  it('runs one review aggregation, with no establishment lookup, even with details', async () => {
    // The top reviewed establishments were a $lookup per admin call that the
    // controller never returned (mapToResponseDto drops them).
    const aggregate = jest.spyOn(service['reviewModel'], 'aggregate');
    try {
      await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.ALL_TIME,
        includeDetails: true,
      });

      expect(aggregate).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(aggregate.mock.calls)).not.toContain('$lookup');
    } finally {
      aggregate.mockRestore();
    }
  });

  it('a half star from the old DTO counts in the whole-star bar it rounds to (4.5 to 5, 4.4 to 4)', async () => {
    const reviews = connection.collection('reviews');
    const halves = [
      review(ReviewStatus.APPROVED, { overallRating: 4.5 }),
      review(ReviewStatus.APPROVED, { overallRating: 4.4 }),
    ];
    await reviews.insertMany(halves);
    try {
      const { reviews: figures } = await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.ALL_TIME,
        includeDetails: false,
      });

      expect(figures.ratingDistribution).toEqual({ '4': 4, '5': 1 });
    } finally {
      await reviews.deleteMany({ _id: { $in: halves.map(h => h._id) } });
    }
  });
});
