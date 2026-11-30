import { CycleStatus } from '@foodwaste/shared';
import type { Model, Types } from 'mongoose';

import type { VotingCycleDocument } from '../schemas/voting-cycle.schema';

import { CLOSED_SEASON_STATUSES } from './claimable-season.util';

/**
 * Does `[start, end)` overlap another season? Two seasons overlap when each
 * starts before the other ends; one may start the moment the other ends.
 * Another season ends at its end date, or at its close when it closed
 * earlier (a goal met early once closed a season before its end date).
 *
 * Drafts count for a create or a date edit (they are the planned order).
 * The roll-over and a draft's activation leave them out (owner, 2026-11-22:
 * a prepared draft stays a draft while the copy runs, and is refused
 * activation over a season that has started).
 */
export async function overlapsAnotherSeason(
  cycleModel: Model<VotingCycleDocument>,
  start: Date,
  end: Date,
  opts: { except?: Types.ObjectId; ignoreDrafts?: boolean } = {},
): Promise<boolean> {
  const others = await cycleModel
    .find({
      ...(opts.except ? { _id: { $ne: opts.except } } : {}),
      ...(opts.ignoreDrafts ? { status: { $ne: CycleStatus.DRAFT } } : {}),
      cycleStartDate: { $lt: end },
      cycleEndDate: { $gt: start },
    })
    .select('status cycleEndDate standingsFrozenAt')
    .lean<{ status: string; cycleEndDate: Date; standingsFrozenAt?: Date | null }[]>();
  return others.some(other => {
    const closedAt = CLOSED_SEASON_STATUSES.includes(other.status)
      ? (other.standingsFrozenAt ?? null)
      : null;
    const endsAt =
      closedAt !== null && closedAt < other.cycleEndDate ? closedAt : other.cycleEndDate;
    return endsAt > start;
  });
}
