/**
 * The establishment review summary reports no reply figure, against a real
 * MongoDB.
 *
 * A review is stars plus highlights (owner, 2026-10-24): merchants cannot
 * reply. Stored reviews keep their old `responses` (expand/contract), so a
 * response rate built on them would only ever shrink toward zero as new
 * reviews arrive. `GET /reviews/establishment/:id/summary` no longer reports
 * one, and the figures that remain are unchanged.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ReviewsService } from '../reviews.service';
import { ReviewSchema, ReviewStatus } from '../schemas/review.schema';

const MONGO_URI = requireMongoTestUri();

describe('Establishment review summary without replies (real MongoDB)', () => {
  let connection: Connection;
  let reviewModel: Model<never>;
  let reviews: ReviewsService;

  const replied = new Types.ObjectId();
  const empty = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_retired_metrics_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<never>;

    reviews = Object.create(ReviewsService.prototype) as ReviewsService;
    Object.assign(reviews, {
      reviewModel,
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });

    for (const sentiment of ['positive', 'negative']) {
      const createdAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
      await reviewModel.collection.insertOne({
        establishmentId: replied,
        reviewerId: new Types.ObjectId(),
        orderId: new Types.ObjectId(),
        status: ReviewStatus.APPROVED,
        overallRating: 4,
        isDeleted: false,
        isVerifiedPurchase: true,
        // A stored review from before 2026-10-24: sentiment and a reply.
        sentimentAnalysis: { sentiment, confidence: 0.9, keywords: ['tasty'] },
        metrics: { helpfulCount: 1, shareCount: 0, viewCount: 10 },
        responses: [
          {
            responseText: 'Thank you',
            respondedBy: new Types.ObjectId(),
            respondedAt: new Date(createdAt.getTime() + 60 * 60 * 1000),
          },
        ],
        createdAt,
      } as never);
    }
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('reports no response rate, and keeps the figures that remain', async () => {
    const summary = await reviews.getEstablishmentReviewSummary(replied.toHexString());

    expect(summary).not.toHaveProperty('responseRate');
    expect(summary).toMatchObject({
      totalReviews: 2,
      averageRating: 4,
      ratingBreakdown: { 4: 2 },
      averageHelpfulness: 1,
    });
  });

  it('reports no response rate for an establishment with no reviews', async () => {
    const summary = await reviews.getEstablishmentReviewSummary(empty.toHexString());

    expect(summary).not.toHaveProperty('responseRate');
    expect(summary).toMatchObject({ totalReviews: 0, averageRating: 0 });
  });
});
