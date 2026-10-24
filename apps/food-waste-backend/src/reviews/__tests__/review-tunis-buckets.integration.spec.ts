/**
 * Review trends are drawn on Tunis days and months, against a real MongoDB.
 *
 * Every trend below grouped `createdAt` with `$dateToString` and no timezone,
 * so MongoDB counted in UTC: a review left at 00:30 in Tunis was drawn on the
 * day before, and one left in the first hour of a Tunis month in the month
 * before.
 *
 * - `GET /reviews/analytics` (merchant and admin): `reviewTrends`.
 * - `GET /reviews/user/:userId/stats` (admin): `monthlyActivity`.
 * - `ReviewAnalyticsService.generateEstablishmentInsights` (the
 *   review-analytics queue): the sentiment and rating trends.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import type { ReviewAnalyticsDto } from '../dto/create-review.dto';
import { ReviewAnalyticsService } from '../review-analytics.service';
import { ReviewsService } from '../reviews.service';
import { ReviewSchema, ReviewStatus } from '../schemas/review.schema';

const MONGO_URI = requireMongoTestUri();

function freezeDate(now: string): void {
  jest.useFakeTimers({
    now: new Date(now),
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
}

describe('Review trends are Tunis days and months (real MongoDB)', () => {
  let connection: Connection;
  let reviewModel: Model<never>;
  let reviews: ReviewsService;
  let insights: ReviewAnalyticsService;

  const establishmentId = new Types.ObjectId();
  const reviewerId = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_tunis_buckets_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<never>;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);

    reviews = Object.create(ReviewsService.prototype) as ReviewsService;
    Object.assign(reviews, {
      reviewModel,
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });
    insights = new ReviewAnalyticsService(
      reviewModel as never,
      establishmentModel as never,
      {} as never,
      {} as never,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await reviewModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function reviewedAt(...instants: string[]): Promise<void> {
    for (const createdAt of instants) {
      await reviewModel.collection.insertOne({
        establishmentId,
        reviewerId,
        orderId: new Types.ObjectId(),
        status: ReviewStatus.APPROVED,
        overallRating: 4,
        isDeleted: false,
        isVerifiedPurchase: true,
        sentimentAnalysis: { sentiment: 'positive', keywords: [] },
        metrics: { helpfulCount: 0, shareCount: 0, viewCount: 0 },
        responses: [],
        createdAt: new Date(createdAt),
      } as never);
    }
  }

  const analytics = async (groupBy: 'day' | 'month') => {
    const result = await reviews.getAnalytics(
      { establishmentId: establishmentId.toHexString(), groupBy } as ReviewAnalyticsDto,
      [establishmentId.toHexString()],
    );
    return result;
  };

  describe('GET /reviews/analytics', () => {
    it('draws a review left at 00:30 in Tunis on its Tunis day', async () => {
      await reviewedAt(
        '2026-03-01T12:00:00.000Z', // 1 March 13:00 in Tunis
        '2026-03-01T23:30:00.000Z', // 2 March 00:30 in Tunis
      );

      const { reviewTrends } = await analytics('day');

      expect(reviewTrends.map(t => [t.date, t.count])).toEqual([
        ['2026-03-01', 1],
        ['2026-03-02', 1],
      ]);
    });

    it('puts a review left at 00:30 on 1 March in Tunis in March', async () => {
      await reviewedAt('2026-02-15T12:00:00.000Z', '2026-02-28T23:30:00.000Z');

      const { reviewTrends } = await analytics('month');

      expect(reviewTrends.map(t => [t.date, t.count])).toEqual([
        ['2026-02', 1],
        ['2026-03', 1],
      ]);
    });
  });

  describe('GET /reviews/user/:userId/stats', () => {
    it('counts each review in its Tunis month', async () => {
      await reviewedAt('2026-02-15T12:00:00.000Z', '2026-02-28T23:30:00.000Z');

      const stats = await reviews.getUserReviewStats(reviewerId.toHexString());

      expect(stats['monthlyActivity']).toEqual({ '2026-02': 1, '2026-03': 1 });
    });
  });

  describe('establishment insights', () => {
    it('draws sentiment and rating trends on Tunis days', async () => {
      await reviewedAt('2026-03-01T12:00:00.000Z', '2026-03-01T23:30:00.000Z');

      freezeDate('2026-03-05T12:00:00.000Z');
      const result = await insights.generateEstablishmentInsights(
        establishmentId.toHexString(),
        90,
      );

      expect(result.sentimentAnalysis.trends.map(t => [t.date, t.positive])).toEqual([
        ['2026-03-01', 1],
        ['2026-03-02', 1],
      ]);
      expect(result.ratingAnalysis.trends.map(t => [t.date, t.reviewCount])).toEqual([
        ['2026-03-01', 1],
        ['2026-03-02', 1],
      ]);
    });
  });
});
