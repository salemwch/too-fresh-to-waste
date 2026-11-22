import type { Model } from 'mongoose';

import type { LoyaltyAccountDocument } from '../../loyalty/schemas/loyalty-account.schema';
import { ORDER_COMPLETION_ROW_MATCH } from '../../loyalty/utils/order-points-row.util';
import type { VotingCycleDocument } from '../schemas/voting-cycle.schema';

/**
 * The bags already saved in a season that starts in the past (an activation,
 * or a roll-over that runs after the half-year began), to write as its
 * starting progress in the same write that makes it live: a season is never
 * live with its seed still owed, so a failure leaves nothing to retry. Only
 * bags inside the season; 0 for a season not started.
 *
 * Points history records when the points were written, not when the order
 * completed, so the seed's clock is the processing time; the live path uses
 * the completion time. An order whose points row lands just before `now` and
 * whose live count runs just after the write is counted twice, one just
 * after `now` whose live count ran just before it not at all: a bag either
 * way, in a window of milliseconds, on a figure that only says when the
 * target is met (recorded trade-off, 2026-11-22).
 */
export async function seasonBagsSoFar(
  loyaltyModel: Model<LoyaltyAccountDocument>,
  season: Pick<VotingCycleDocument, 'cycleStartDate' | 'cycleEndDate'>,
  now: Date = new Date(),
): Promise<number> {
  if (season.cycleStartDate >= now) {
    return 0;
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
  return counted?.totalBags ?? 0;
}
