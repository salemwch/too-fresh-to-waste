import type { DonationGoalCategory, DonationPoolStatus } from '../enums';

/**
 * Pre-aggregated category progress — one entry per DonationGoalCategory.
 * Frontend renders this directly, no client-side aggregation.
 */
export interface CategoryProgress {
  category: DonationGoalCategory;
  percent: number;
  totalItems: number;
  totalAmount: number;
  targetAmount: number;
  itemPrice: number;
  targetCount: number;
}

/** One goal's current round, as the fund shows it (`DonationGoalsOverview.goals`). */
export interface DonationGoalProgress {
  category: DonationGoalCategory;
  /** The goal's current round (each goal counts its own). */
  round: number;
  currentAmount: number;
  targetAmount: number;
  itemPrice: number;
  targetCount: number;
  /** Whole items the current round's money buys at the goal's price. */
  itemsFunded: number;
  /** 0-100, two decimals. */
  percent: number;
  contributorCount: number;
  /** The goal's rounds that reached their target. */
  roundsCompleted: number;
}

/**
 * The five goals, open at once (owner, 2026-12-11), in sequence order; the
 * money still waiting for its goal; where an unchosen gift would go now; and
 * the all-time totals. `GET /admin/donations/pool` answers exactly this.
 */
export interface DonationGoalsOverview {
  goals: DonationGoalProgress[];
  pendingAmount: number;
  autoGoalCategory: DonationGoalCategory;
  totalGivenToGoals: number;
  totalContributors: number;
  currency: string;
}

/**
 * `GET /donations/stats`: the overview, plus the single-pool fields, read from
 * the ACTIVE pool of the goal an unchosen gift would go to now, for the app
 * versions already installed.
 */
export interface DonationStats extends DonationGoalsOverview {
  totalDonations: number;
  targetAmount: number;
  mealCount: number;
  contributorCount: number;
  progressPercentage: number;
  status: DonationPoolStatus;
  cause: string;
  activeGoalCategory: DonationGoalCategory;
  targetDate?: string;
  categoryProgress: CategoryProgress[];
  season: number;
  goalIndex: number;
  completedGoals: DonationGoalCategory[];
}

/**
 * User-specific donation statistics
 */
export interface UserDonationStats {
  totalDonated: number;
  contributionCount: number;
  badgesEarned: string[];
  mealsContributed: number;
  rank: number;
  currency: string;
}

/**
 * Order with donation information
 * Uses _id to match MongoDB backend responses
 */
export interface OrderWithDonation {
  _id: string;
  orderNumber: string;
  donationAmount: number;
  pricing: {
    total: number;
    currency: string;
  };
}
