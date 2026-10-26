/**
 * getRowTier — the cutoff between the grand prize and the discount.
 *
 * The cutoff is a *parameter*, not a constant. How many top ranks win is
 * `VotingCycle.recipientCount`, set by the admin per season. It used to be
 * hardcoded here at 3 while the voting path awarded 5, so ranks 4 and 5 were
 * told they had won by one screen and refused by the other.
 */

import { MIN_BAGS_FOR_DISCOUNT, PrizeType } from '@foodwaste/shared';

import {
  DEFAULT_PRIZE_RANKS,
  firstDiscountRank,
  getRowTier,
  getUserTier,
  tierForEligiblePrize,
  type RowTier,
} from '../prizeTiers';

describe('getRowTier', () => {
  describe('with the season cutoff supplied', () => {
    it('gives the grand prize to the top rank', () => {
      expect(getRowTier(1, 3)).toBe('grandPrize');
    });

    // The boundary, both sides.
    it.each([
      [3, 3, 'grandPrize'],
      [4, 3, 'discount'],
      [5, 5, 'grandPrize'],
      [6, 5, 'discount'],
    ])('rank %i with a cutoff of %i is %s', (rank, cutoff, expected) => {
      expect(getRowTier(rank, cutoff)).toBe(expected);
    });

    /*
     * The case the whole parameter exists for: an admin running a 5-winner
     * season. Hardcoding 3 told rank 4 they had lost while the server paid them.
     */
    it('honours a 5-winner season', () => {
      expect(getRowTier(4, 5)).toBe('grandPrize');
      expect(getRowTier(5, 5)).toBe('grandPrize');
    });

    it('gives the discount to a distant rank', () => {
      expect(getRowTier(500, 3)).toBe('discount');
    });

    // An admin could set 0 — nobody wins the grand prize that season.
    it('awards nothing when the cutoff is zero', () => {
      expect(getRowTier(1, 0)).toBe('discount');
    });
  });

  describe('before the season data has loaded', () => {
    // The cutoff arrives with the claim status; the first paint has neither.
    it('falls back to the default cutoff', () => {
      expect(getRowTier(DEFAULT_PRIZE_RANKS)).toBe('grandPrize');
      expect(getRowTier(DEFAULT_PRIZE_RANKS + 1)).toBe('discount');
    });
  });
});

/*
 * After the close, the server's answer. It sets GRAND_PRIZE only for a top
 * rank of a season that elected a prize (`hasGrandPrize`), not for one that
 * merely met its bag target; and null for an account it does not rank.
 */
describe('tierForEligiblePrize', () => {
  it.each<[string, PrizeType | null, RowTier]>([
    ['the grand prize', PrizeType.GRAND_PRIZE, 'grandPrize'],
    ['the legacy smartphone spelling', PrizeType.SMARTPHONE, 'grandPrize'],
    ['the discount', PrizeType.DISCOUNT, 'discount'],
    ['no prize (not ranked)', null, 'none'],
  ])('maps %s to its tier', (_label, eligible, tier) => {
    expect(tierForEligiblePrize(eligible)).toBe(tier);
  });

  // A type added server-side first must not promise either prize.
  it('marks no tier for a prize type it does not know', () => {
    expect(tierForEligiblePrize('space_trip' as PrizeType)).toBe('none');
  });
});

describe('firstDiscountRank', () => {
  it('starts immediately after the grand-prize tier', () => {
    expect(firstDiscountRank(3)).toBe(4);
    expect(firstDiscountRank(5)).toBe(6);
  });

  it('falls back to the default cutoff', () => {
    expect(firstDiscountRank()).toBe(DEFAULT_PRIZE_RANKS + 1);
  });
});

/*
 * The current user's own tier, for the "your tier" marker on the tier cards.
 *
 * Prizes go to players who earned points: an account with 0 points wins
 * neither the grand prize nor the discount, even ranked in the top places
 * (a young season where fewer players than prize slots have points). The
 * server refuses both claims (PRIZE_NO_POINTS); the card must not promise one.
 */
describe('getUserTier', () => {
  const entry = (rank: number, totalPoints: number) => ({ rank, totalPoints });

  it.each([
    [1, 3, 5],
    [2, 3, 5],
    [5, 3, 5],
    [1, 3, null],
  ])('marks no tier for a 0-point player at rank %i', (rank, cutoff, bags) => {
    expect(getUserTier(entry(rank, 0), cutoff, bags)).toBe('none');
  });

  // The boundary: one point is enough to be in the running.
  it('gives a 1-point top rank the grand prize tier', () => {
    expect(getUserTier(entry(1, 1), 3, 1)).toBe('grandPrize');
  });

  it('follows the rank cutoff for a player with points', () => {
    expect(getUserTier(entry(3, 120), 3, 2)).toBe('grandPrize');
    expect(getUserTier(entry(4, 90), 3, 2)).toBe('discount');
  });

  /*
   * The server's NOT_LISTED: points, but fewer than MIN_BAGS_FOR_DISCOUNT bags.
   * It refuses both claims (LEADERBOARD_NOT_LISTED), so no card may promise one.
   */
  it.each([1, 3, 4, 500])('marks no tier for a rank-%i player that saved no bag', rank => {
    expect(getUserTier(entry(rank, 300), 3, MIN_BAGS_FOR_DISCOUNT - 1)).toBe('none');
  });

  it('keeps the rank tier at exactly the minimum bag count', () => {
    expect(MIN_BAGS_FOR_DISCOUNT).toBe(1);
    expect(getUserTier(entry(1, 300), 3, MIN_BAGS_FOR_DISCOUNT)).toBe('grandPrize');
    expect(getUserTier(entry(4, 300), 3, MIN_BAGS_FOR_DISCOUNT)).toBe('discount');
  });

  // Unknown bag count (account not loaded or failed): the rank decides.
  it('follows the rank while the bag count is unknown', () => {
    expect(getUserTier(entry(1, 300), 3, null)).toBe('grandPrize');
    expect(getUserTier(entry(4, 300), 3)).toBe('discount');
  });

  /*
   * Not on the board (no entry yet, or none before consent): no rank, so no
   * prize to promise. After the close the server's `eligiblePrizeType` decides
   * instead (`tierForEligiblePrize`).
   */
  it.each([null, 0, 5])('marks no tier while the user has no entry (bags %p)', bags => {
    expect(getUserTier(null, 3, bags)).toBe('none');
  });
});
