/**
 * Which prize a leaderboard rank qualifies for.
 *
 * The cutoff is **not** a constant here. How many top ranks win is
 * `VotingCycle.recipientCount`, set by the admin per season and returned on the
 * claim status. Hardcoding it meant the leaderboard drew the line at 3 while
 * the voting path awarded 5, so ranks 4 and 5 were told they had won by one
 * screen and refused by the other.
 */

import { PrizeType } from '@foodwaste/shared';

/** Used only until the season's real cutoff has loaded. */
export const DEFAULT_PRIZE_RANKS = 3;

/**
 * Bags an account must have saved to place for a prize at all. The server's
 * `MIN_BAGS_FOR_DISCOUNT` (`loyalty/services/prize-claim.service.ts`): an
 * account with points but fewer bags is NOT_LISTED there, and both claims are
 * refused (`LEADERBOARD_NOT_LISTED`). Mirrored, not imported: the server keeps
 * it private and `@foodwaste/shared` does not export it.
 */
export const MIN_BAGS_FOR_PRIZE = 1;

/**
 * The prize tier a rank is on track for. `none`: no prize at all, for an
 * account the server would not rank (see `getUserTier`).
 */
export type RowTier = 'grandPrize' | 'discount' | 'none';

/**
 * The tier a rank is on track for while its season is still running.
 *
 * Whether the season will have a grand prize is decided at its close (it must
 * elect one), so until then the top ranks are shown the prize they are
 * playing for. After the close the server's answer replaces this projection:
 * see `tierForEligiblePrize`.
 *
 * @param rank the user's leaderboard position
 * @param recipientCount how many top ranks win the grand prize this season
 */
export function getRowTier(rank: number, recipientCount: number = DEFAULT_PRIZE_RANKS): RowTier {
  return rank <= recipientCount ? 'grandPrize' : 'discount';
}

/**
 * The current user's tier in the running season, for the "your tier" marker.
 *
 * Prizes go to players the server ranks for them. An account with 0 points
 * wins neither the grand prize nor the discount, wherever it ranks (the server
 * refuses both claims with PRIZE_NO_POINTS); it can rank in the top places only
 * while fewer players than prize slots have points, since 0 points sorts last.
 * An account with points that has saved fewer than `MIN_BAGS_FOR_PRIZE` bags is
 * not listed either (LEADERBOARD_NOT_LISTED).
 *
 * With no entry (not loaded yet, or none before the leaderboard consent), no
 * tier: there is no rank to promise a prize on. After the close the screen
 * reads the server's `eligiblePrizeType` instead (`tierForEligiblePrize`).
 *
 * @param totalBagsSaved the account's bag count, or null while it is unknown
 * (not loaded, or failed): the rank decides then, rather than a guess.
 */
export function getUserTier(
  entry: { rank: number; totalPoints: number } | null,
  recipientCount: number = DEFAULT_PRIZE_RANKS,
  totalBagsSaved: number | null = null,
): RowTier {
  if (entry === null) {
    return 'none';
  }
  if (entry.totalPoints <= 0) {
    return 'none';
  }
  if (totalBagsSaved !== null && totalBagsSaved < MIN_BAGS_FOR_PRIZE) {
    return 'none';
  }
  return getRowTier(entry.rank, recipientCount);
}

/**
 * The tier the server decided for a closed season, from the claim status's
 * `eligiblePrizeType`. The server sets GRAND_PRIZE only for a top rank of a
 * season that elected a prize (`hasGrandPrize`), so a season that met its
 * target but that nobody voted in pays its top ranks the discount; and it
 * sends null for an account it does not rank (0 points, or no bag saved).
 */
export function tierForEligiblePrize(eligiblePrizeType: PrizeType | null): RowTier {
  switch (eligiblePrizeType) {
    // SMARTPHONE: the legacy spelling, still on claims written before the paths merged.
    case PrizeType.GRAND_PRIZE:
    case PrizeType.SMARTPHONE:
      return 'grandPrize';
    case PrizeType.DISCOUNT:
      return 'discount';
    default:
      return 'none';
  }
}

/** The first rank that wins a discount rather than the grand prize. */
export function firstDiscountRank(recipientCount: number = DEFAULT_PRIZE_RANKS): number {
  return recipientCount + 1;
}
