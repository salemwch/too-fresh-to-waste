import type { Model } from 'mongoose';

import type { LoyaltyAccountDocument } from '../../loyalty/schemas/loyalty-account.schema';
import { ORDER_COMPLETION_ROW_MATCH } from '../../loyalty/utils/order-points-row.util';
import type { VotingCycleDocument } from '../schemas/voting-cycle.schema';

/**
 * Counts the bags already saved in a season that starts in the past (an
 * activation, or a roll-over that runs after the half-year began) into its
 * progress, only bags inside the season. Points history records when the
 * points were written, not when the order completed, so the seed's clock is
 * the processing time; the live path uses the completion time.
 */
export async function seedSeasonBagProgress(
  cycleModel: Model<VotingCycleDocument>,
  loyaltyModel: Model<LoyaltyAccountDocument>,
  season: Pick<VotingCycleDocument, '_id' | 'cycleStartDate' | 'cycleEndDate'>,
  now: Date = new Date(),
): Promise<void> {
  if (season.cycleStartDate >= now) {
    return;
  }
  const until = season.cycleEndDate < now ? season.cycleEndDate : now;
  const [counted] = await loyaltyModel.aggregate<{ _id: null; totalBags: number }>([
    { $unwind: '$pointsHistory' },
    {
      $match: {
        ...ORDER_COMPLETION_ROW_MATCH,
        'pointsHistory.createdAt': { $gte: season.cycleStartDate, $lt: until },
      },
    },
    { $group: { _id: null, totalBags: { $sum: { $ifNull: ['$pointsHistory.bagCount', 1] } } } },
  ]);
  const bags = counted?.totalBags ?? 0;
  if (bags > 0) {
    await cycleModel.updateOne({ _id: season._id }, { $inc: { seasonBagProgress: bags } });
  }
}
