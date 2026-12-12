/**
 * Donation enums — single source of truth
 * Source: apps/food-waste-backend/src/donations/schemas/donation-pool.schema.ts
 */

export enum DonationPoolStatus {
  ACTIVE = 'active',
  FUNDED = 'funded',
  DISTRIBUTED = 'distributed',
  ARCHIVED = 'archived',
  SEASON_COMPLETE = 'season_complete',
}

/** Fixed categories for the donation pool goal system. Admin selects from this list only. */
export enum DonationGoalCategory {
  TSHIRTS = 'TSHIRTS',
  PANTS = 'PANTS',
  SHOES = 'SHOES',
  CHILDREN_STUDIES = 'CHILDREN_STUDIES',
  MEDICINE = 'MEDICINE',
}

/**
 * The five goals in the fund's own order (owner, 2026-12-11): the order every
 * app lists them in, and the order the sequence rule fills them for a gift
 * nobody chose a goal for (the first goal of the lowest round). One list for
 * the backend, web and mobile.
 */
export const GOAL_SEQUENCE: readonly DonationGoalCategory[] = Object.freeze([
  DonationGoalCategory.TSHIRTS,
  DonationGoalCategory.PANTS,
  DonationGoalCategory.SHOES,
  DonationGoalCategory.CHILDREN_STUDIES,
  DonationGoalCategory.MEDICINE,
]);
