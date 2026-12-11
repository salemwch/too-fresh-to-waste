import { DonationGoalCategory } from '@foodwaste/shared';

import type { DonationGoal } from '../services/donationsApi';

/**
 * The five donation goals as the app draws them: one icon, one label key and
 * one identity colour each. One module for every screen that shows a goal
 * (DonationImpact, the goal choice in its three places), so a goal cannot get
 * a second icon or name.
 *
 * The colours are category identity only (DESIGN.md: chart series, category
 * chips), never a state colour, and they are the values DonationImpact drew
 * before this module existed.
 */
interface GoalCategoryConfig {
  readonly icon: string;
  readonly labelKey: string;
  readonly color: string;
}

export const GOAL_CATEGORY_CONFIG: Readonly<Record<DonationGoal, GoalCategoryConfig>> = {
  [DonationGoalCategory.TSHIRTS]: {
    icon: 'shirt-outline',
    labelKey: 'donations.categories.TSHIRTS',
    color: '#E88D67',
  },
  [DonationGoalCategory.PANTS]: {
    icon: 'accessibility-outline',
    labelKey: 'donations.categories.PANTS',
    color: '#7B8CDE',
  },
  [DonationGoalCategory.SHOES]: {
    icon: 'footsteps-outline',
    labelKey: 'donations.categories.SHOES',
    color: '#6BBF8A',
  },
  [DonationGoalCategory.CHILDREN_STUDIES]: {
    icon: 'book-outline',
    labelKey: 'donations.categories.CHILDREN_STUDIES',
    color: '#D4A259',
  },
  [DonationGoalCategory.MEDICINE]: {
    icon: 'medkit-outline',
    labelKey: 'donations.categories.MEDICINE',
    color: '#E07B7B',
  },
};

/**
 * The goals in the sequence order the server fills them by (the enum's order,
 * the backend's GOAL_SEQUENCE), so every list of goals reads the same way.
 */
export const GOAL_CATEGORIES: readonly DonationGoal[] = Object.values(DonationGoalCategory);
