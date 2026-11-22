import type { LocalisedText } from '@foodwaste/shared';

export interface PrizeOption {
  _id: string;
  /** The default, and the English copy. Always present. */
  name: string;
  /**
   * Optional French and Arabic variants an admin supplied.
   *
   * Absent on every cycle created before the field existed, and on any prize
   * whose admin did not bother - which is why nothing may read this directly.
   * Resolve through `resolveLocalisedText` so a missing variant falls back to
   * `name` rather than rendering a gap where the prize should be.
   */
  nameI18n?: LocalisedText;
  description: string;
  descriptionI18n?: LocalisedText;
  imageUrl: string;
  category: string;
  value: string;
}

interface VotingWinner {
  prizeId: string;
  name: string;
  /**
   * Still sent for installed apps; one person, one vote, so it equals
   * `voterCount`. Show `voterCount`, never this as a weight.
   */
  totalWeightedVotes: number;
  voterCount: number;
  announcedAt: string;
}

export interface VotingCycleData {
  _id: string;
  name: string;
  status: string;
  cycleStartDate: string;
  cycleEndDate: string;
  seasonBagTarget: number;
  seasonBagProgress: number;
  ballotOpensAt: string | null;
  /**
   * The instant the server refuses votes from (excluded). Equal to
   * `cycleEndDate` (00:00 Tunis on the next half-year's first day) for seasons
   * opened from the half-year seasons on, and for open seasons a migration
   * moved; an older season can carry an earlier one, or none. Read it through
   * `ballotCloseInstant` (falls back to `cycleEndDate`), name its day with
   * `votingOpenUntilDay`, never as an hours countdown.
   */
  ballotClosesAt: string | null;
  prizes: PrizeOption[];
  winner: VotingWinner | null;
  recipientCount: number;
  minimumBags: number;
  /**
   * The season's discount in percent, set by the admin (10 unless set).
   * Optional: an API older than the field omits it; read it through
   * `resolveSeasonDiscountPercent`, which falls back to 10.
   */
  discountPercent?: number;
}

/** Why `canVote` is false. Eligibility is live: bags counted up to now. */
export type VotingIneligibleReason = 'ALREADY_VOTED' | 'NOT_ENOUGH_BAGS' | 'BALLOT_NOT_OPEN';

export interface VotingEligibilityData {
  canVote: boolean;
  /**
   * A reason a newer server adds is still a string: the card branches on
   * `canVote` and the bag counts only, so an unknown reason shows the locked
   * state. (`SNAPSHOT_NOT_READY` is no longer sent.)
   */
  reason?: VotingIneligibleReason | (string & {});
  userBagsInCycle: number;
  requiredBags: number;
  /**
   * The account's `availablePoints` now: spendable points, not a season score
   * and not a rank. One person, one vote: it does not weight the vote.
   */
  pointsSnapshot: number;
}

export interface MyVoteData {
  prizeId: string;
  /**
   * 0 on every vote cast from the half-year seasons on (one person, one vote);
   * an older vote may still carry the points it was weighted by.
   */
  pointsSnapshot: number;
  votedAt: string;
}

export interface ActiveVotingResponse {
  cycle: VotingCycleData | null;
  eligibility: VotingEligibilityData | null;
  myVote: MyVoteData | null;
}

interface VotingResultItem {
  prizeId: string;
  name: string;
  /** Equals `voterCount` (one person, one vote); show `voterCount`. */
  totalWeightedVotes: number;
  voterCount: number;
}

export interface VotingResultsResponse {
  results: VotingResultItem[];
  totalVoters: number;
  totalEligible: number;
}

export interface VotingHistoryItem {
  _id: string;
  name: string;
  cycleStartDate: string;
  cycleEndDate: string;
  winner: VotingWinner | null;
  status: string;
  cycleNumber: number;
}
