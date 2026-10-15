import { Model, Types, ClientSession } from 'mongoose';

import { EstablishmentDocument } from '../../establishments/schemas/establishment.schema';
import { ReviewDocument, ReviewStatus } from '../schemas/review.schema';

interface EstablishmentStatsAggregationResult {
  averageRating: number | null;
  totalReviews: number;
}

/**
 * Recomputes a shop's `averageRating` and `totalReviews` from its approved,
 * live reviews and stores them on the establishment.
 *
 * One definition for every path that changes which reviews count: writing,
 * moderating or deleting a review (`ReviewsService`), and the admin-deletion
 * cascade that soft-deletes or restores all of one reviewer's reviews at once
 * (`AdminUserEventsListener`). Throws on a database error; callers decide
 * whether that may break their own operation.
 */
export async function recomputeEstablishmentReviewStats(
  reviewModel: Model<ReviewDocument>,
  establishmentModel: Model<EstablishmentDocument>,
  establishmentId: string,
  session?: ClientSession,
): Promise<void> {
  const stats = await reviewModel
    .aggregate<EstablishmentStatsAggregationResult>([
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
          averageRating: { $avg: '$overallRating' },
          totalReviews: { $sum: 1 },
        },
      },
    ])
    .session(session ?? null);

  const summary: EstablishmentStatsAggregationResult = stats[0] ?? {
    averageRating: 0,
    totalReviews: 0,
  };

  await establishmentModel.findByIdAndUpdate(
    establishmentId,
    {
      averageRating: Math.round((summary.averageRating ?? 0) * 100) / 100,
      totalReviews: summary.totalReviews,
    },
    { session: session ?? null },
  );
}
