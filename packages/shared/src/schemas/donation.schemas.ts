/**
 * Donation Domain Zod Schemas
 *
 * Converted from backend class-validator DTOs (donation-stats, update-donation-goals).
 *
 * @module shared/schemas/donation
 */
import { z } from 'zod';

import { DonationGoalCategory, DonationPoolStatus } from '../enums';

// ============================================================================
// Update Donation Goals (admin)
// ============================================================================

export const CategoryPricingInputSchema = z.object({
  category: z.nativeEnum(DonationGoalCategory),
  itemPrice: z.number().min(0.1).max(100_000),
  targetCount: z.number().int().min(1).max(1_000_000),
});

export type CategoryPricingInput = z.infer<typeof CategoryPricingInputSchema>;

/**
 * The admin's donation settings: each goal's item price and count, nothing
 * else. Five goals are open at once (owner, 2026-12-11), so there is no single
 * "active goal" to move, no single target, cause or date to set.
 */
export const UpdateDonationGoalsSchema = z.object({
  categoryPricing: z
    .array(CategoryPricingInputSchema)
    .min(1)
    .max(5)
    .refine(
      pricing => new Set(pricing.map(p => p.category)).size === pricing.length,
      'Each goal at most once',
    ),
});

export type UpdateDonationGoalsInput = z.infer<typeof UpdateDonationGoalsSchema>;

// ============================================================================
// Donation Stats (read-only response)
// ============================================================================

export const CategoryProgressSchema = z.object({
  category: z.nativeEnum(DonationGoalCategory),
  percent: z.number().min(0).max(100),
  totalItems: z.number().min(0),
  totalAmount: z.number().min(0),
  targetAmount: z.number().min(0),
  itemPrice: z.number().min(0.1),
  targetCount: z.number().int().min(1),
});

/** One goal's current round, as the fund shows it. */
export const DonationGoalProgressSchema = z.object({
  category: z.nativeEnum(DonationGoalCategory),
  round: z.number().int().min(1),
  currentAmount: z.number().min(0),
  targetAmount: z.number().min(0),
  itemPrice: z.number().min(0),
  targetCount: z.number().int().min(0),
  itemsFunded: z.number().int().min(0),
  percent: z.number().min(0).max(100),
  contributorCount: z.number().int().min(0),
  roundsCompleted: z.number().int().min(0),
});

/** The five goals, the money waiting for its goal, and the all-time totals. */
export const DonationGoalsOverviewSchema = z.object({
  goals: z.array(DonationGoalProgressSchema),
  pendingAmount: z.number().min(0),
  autoGoalCategory: z.nativeEnum(DonationGoalCategory),
  totalGivenToGoals: z.number().min(0),
  totalContributors: z.number().int().min(0),
  currency: z.string(),
});

/**
 * `GET /donations/stats`: the overview, plus the single-pool fields (read from
 * the pool of the goal an unchosen gift would go to now) for the app versions
 * already installed.
 */
export const DonationStatsResponseSchema = DonationGoalsOverviewSchema.extend({
  totalDonations: z.number().min(0),
  targetAmount: z.number().min(0),
  mealCount: z.number().min(0),
  contributorCount: z.number().min(0),
  progressPercentage: z.number().min(0),
  status: z.nativeEnum(DonationPoolStatus),
  cause: z.string(),
  activeGoalCategory: z.nativeEnum(DonationGoalCategory),
  targetDate: z.string().datetime().optional(),
  categoryProgress: z.array(CategoryProgressSchema),
  season: z.number().min(1),
  goalIndex: z.number().min(0),
  completedGoals: z.array(z.nativeEnum(DonationGoalCategory)),
});

export type DonationGoalProgressResponse = z.infer<typeof DonationGoalProgressSchema>;
export type DonationGoalsOverviewResponse = z.infer<typeof DonationGoalsOverviewSchema>;
export type DonationStatsResponse = z.infer<typeof DonationStatsResponseSchema>;

// ============================================================================
// User Donation Stats (read-only response)
// ============================================================================

export const UserDonationStatsResponseSchema = z.object({
  totalDonated: z.number().min(0),
  contributionCount: z.number().min(0),
  badgesEarned: z.array(z.string()),
  mealsContributed: z.number().min(0),
  rank: z.number().min(1),
  currency: z.string(),
});

export type UserDonationStatsResponse = z.infer<typeof UserDonationStatsResponseSchema>;

// ============================================================================
// Donation History Query
// ============================================================================

export const DonationHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  status: z.nativeEnum(DonationPoolStatus).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
});

export type DonationHistoryQueryInput = z.infer<typeof DonationHistoryQuerySchema>;
