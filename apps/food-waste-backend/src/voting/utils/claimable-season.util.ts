import { CycleStatus } from '@foodwaste/shared';
import type { Model } from 'mongoose';

import type { VotingCycle, VotingCycleDocument } from '../schemas/voting-cycle.schema';

/**
 * The statuses of a season that is over and whose prizes are final: closed
 * with its goal met and a tally (COMPLETED), closed short of it (EXPIRED), or
 * either of those archived by an admin (ARCHIVED). A season closes in the same
 * transaction that freezes its standings, so every season frozen since
 * standings existed is in one of these.
 */
export const CLOSED_SEASON_STATUSES: readonly string[] = [
  CycleStatus.COMPLETED,
  CycleStatus.EXPIRED,
  CycleStatus.ARCHIVED,
];

/**
 * The one season whose prizes can be claimed: the latest closed season.
 *
 * Both prizes read this, so the grand prize and the discount always talk
 * about the same season. They used to pick it two ways: the grand prize took
 * the latest COMPLETED season *that had a winning prize*, the discount the
 * latest season *past its end date*. A season that met its goal early closes
 * before its end date, so the two pointed at different seasons; and a season
 * nobody voted in has no winning prize, so the grand prize fell back to an
 * older season while the discount sent this one's top ranks to claim a grand
 * prize that did not exist.
 *
 * "Closed" is the status, not the end date: a season past its end is not over
 * until it has closed (its ballot may still be open or being tallied, or the
 * cron has not expired it), and one that met its goal early is over at its
 * close. A season still in play (DRAFT, ACTIVE, BALLOT_OPEN, TALLYING) never
 * is.
 */
export async function findClaimableSeason(
  seasons: Model<VotingCycleDocument>,
): Promise<VotingCycleDocument | null> {
  const season = await seasons
    .findOne({ status: { $in: CLOSED_SEASON_STATUSES } })
    .sort({ cycleNumber: -1 });
  return season;
}

/**
 * Did the season elect a grand prize? Only a tally that counted votes sets
 * `winnerPrizeId`: an expired season, and a completed one nobody voted in,
 * have none, and their top ranks get the discount like everyone else.
 */
export const hasGrandPrize = (season: Pick<VotingCycle, 'winnerPrizeId'>): boolean =>
  season.winnerPrizeId !== null && season.winnerPrizeId !== undefined;
