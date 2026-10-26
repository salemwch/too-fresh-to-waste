import { DEFAULT_SEASON_MINIMUM_BAGS } from '@foodwaste/shared';

import { orderCompletionRowExpr } from '../../loyalty/utils/order-points-row.util';
import type { VotingCycle } from '../schemas/voting-cycle.schema';

/** What a season's bag count reads from it. */
export type BagSeason = Pick<VotingCycle, 'cycleStartDate' | 'cycleEndDate'> & {
  /** Absent on a lean read of a season stored before the field existed. */
  minimumBags?: number | null | undefined;
};

/**
 * The season's bar for its grand prize (and its vote): `minimumBags`, or the
 * default for a season stored without it.
 */
export const grandPrizeBagBar = (season: Pick<BagSeason, 'minimumBags'>): number =>
  season.minimumBags ?? DEFAULT_SEASON_MINIMUM_BAGS;

/**
 * An aggregation expression over one loyalty account: the bags it saved in
 * the season up to `until`. Counted as the vote's eligibility counts them
 * (`VotingService.getEligibleUsersForCycle`): the order-completion rows of
 * `pointsHistory` from `cycleStartDate`, a row without `bagCount` worth one
 * bag. A review row carries the order's id too and does not count.
 */
export function seasonBagsExpr(season: BagSeason, until: Date): Record<string, unknown> {
  return {
    $sum: {
      $map: {
        input: {
          $filter: {
            input: { $ifNull: ['$pointsHistory', []] },
            as: 'row',
            cond: {
              $and: [
                { $ne: [{ $ifNull: ['$$row.orderId', null] }, null] },
                orderCompletionRowExpr('$$row'),
                { $gte: ['$$row.createdAt', season.cycleStartDate] },
                { $lt: ['$$row.createdAt', until] },
              ],
            },
          },
        },
        as: 'row',
        in: { $ifNull: ['$$row.bagCount', 1] },
      },
    },
  };
}
