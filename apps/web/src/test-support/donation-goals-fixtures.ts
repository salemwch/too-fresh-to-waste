import { DonationGoalCategory, type DonationGoalProgress } from '@foodwaste/shared';

/**
 * The five goals as `GET /donations/stats` answers them, in sequence order,
 * with the figures the owner's preview showed (2026-12-11): only the T-shirts
 * have received money, 1.16 DT of 3,000.
 */
export function donationGoalsFixture(): DonationGoalProgress[] {
  const goal = (
    category: DonationGoalCategory,
    itemPrice: number,
    targetCount: number,
    currentAmount = 0,
  ): DonationGoalProgress => {
    const targetAmount = itemPrice * targetCount;
    return {
      category,
      round: 1,
      currentAmount,
      targetAmount,
      itemPrice,
      targetCount,
      itemsFunded: Math.floor(currentAmount / itemPrice),
      percent: Math.round((currentAmount / targetAmount) * 10_000) / 100,
      contributorCount: currentAmount > 0 ? 1 : 0,
      roundsCompleted: 0,
    };
  };

  return [
    goal(DonationGoalCategory.TSHIRTS, 10, 300, 1.16),
    goal(DonationGoalCategory.PANTS, 15, 300),
    goal(DonationGoalCategory.SHOES, 20, 200),
    goal(DonationGoalCategory.CHILDREN_STUDIES, 25, 150),
    goal(DonationGoalCategory.MEDICINE, 5, 500),
  ];
}

/** The stats envelope's `data` around the goals, as the API sends it. */
export function donationStatsFixture(goals: unknown[] = donationGoalsFixture()) {
  return {
    goals,
    pendingAmount: 0,
    autoGoalCategory: DonationGoalCategory.TSHIRTS,
    totalGivenToGoals: 1.16,
    totalContributors: 1,
    currency: 'TND',
  };
}
