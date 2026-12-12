/**
 * `GET /donations/stats` as the backend answers it since the five goals open
 * together (owner, 2026-12-11): `goals[]` in sequence order, the money still
 * waiting for its goal, the all-time totals, and the single-pool fields of
 * the AUTO goal's pool for app versions already installed.
 *
 * The single-pool fields carry numbers no goal or total shares, so a test
 * that finds one on screen knows a reader still uses the old shape.
 */

import { DonationGoalCategory, DonationPoolStatus } from '@foodwaste/shared';

import type { DonationGoalProgress, DonationStats } from '@foodwaste/shared';

/** One goal's current round; a test overrides what it is about. */
const goalProgress = (
  category: DonationGoalCategory,
  overrides: Partial<DonationGoalProgress> = {},
): DonationGoalProgress => ({
  category,
  round: 1,
  currentAmount: 0,
  targetAmount: 400,
  itemPrice: 10,
  targetCount: 40,
  itemsFunded: 0,
  percent: 0,
  contributorCount: 0,
  roundsCompleted: 0,
  ...overrides,
});

/** Five goals, each with its own distinct figures (sequence order). */
export const FIVE_GOALS: readonly DonationGoalProgress[] = [
  goalProgress(DonationGoalCategory.TSHIRTS, {
    round: 2,
    currentAmount: 120,
    targetAmount: 400,
    itemPrice: 10,
    targetCount: 40,
    itemsFunded: 12,
    percent: 30,
    contributorCount: 7,
    roundsCompleted: 1,
  }),
  goalProgress(DonationGoalCategory.PANTS, {
    currentAmount: 45,
    targetAmount: 600,
    itemPrice: 15,
    targetCount: 40,
    itemsFunded: 3,
    percent: 7.5,
    contributorCount: 3,
  }),
  goalProgress(DonationGoalCategory.SHOES, {
    currentAmount: 0.3,
    targetAmount: 800,
    itemPrice: 40,
    targetCount: 20,
    itemsFunded: 0,
    percent: 0.04,
    contributorCount: 1,
  }),
  goalProgress(DonationGoalCategory.CHILDREN_STUDIES, {
    currentAmount: 0,
    targetAmount: 1000,
    itemPrice: 50,
    targetCount: 20,
  }),
  goalProgress(DonationGoalCategory.MEDICINE, {
    currentAmount: 250,
    targetAmount: 500,
    itemPrice: 25,
    targetCount: 20,
    itemsFunded: 10,
    percent: 50,
    contributorCount: 6,
  }),
];

export const donationStats = (overrides: Partial<DonationStats> = {}): DonationStats => ({
  goals: [...FIVE_GOALS],
  pendingAmount: 0,
  autoGoalCategory: DonationGoalCategory.CHILDREN_STUDIES,
  totalGivenToGoals: 815.3,
  totalContributors: 42,
  currency: 'TND',
  // The legacy single-pool fields: the AUTO goal's pool, numbers nothing else has.
  totalDonations: 987.65,
  targetAmount: 1000,
  mealCount: 329,
  contributorCount: 99,
  progressPercentage: 98.77,
  status: DonationPoolStatus.ACTIVE,
  cause: 'Legacy single-pool cause',
  activeGoalCategory: DonationGoalCategory.CHILDREN_STUDIES,
  categoryProgress: [],
  season: 1,
  goalIndex: 3,
  completedGoals: [],
  ...overrides,
});
