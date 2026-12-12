import { DonationGoalCategory, type DonationGoalProgress } from '@foodwaste/shared';

import type { InkGoalName } from '@/components/handdrawn';

/**
 * The drawing each goal's card carries. A `Record` over the enum, so a goal
 * added to `DonationGoalCategory` fails the type-check here until it has one.
 */
export const GOAL_DRAWING: Readonly<Record<DonationGoalCategory, InkGoalName>> = {
  [DonationGoalCategory.TSHIRTS]: 'tshirt',
  [DonationGoalCategory.PANTS]: 'pants',
  [DonationGoalCategory.SHOES]: 'shoes',
  [DonationGoalCategory.CHILDREN_STUDIES]: 'schoolbag',
  [DonationGoalCategory.MEDICINE]: 'medicine',
};

/**
 * The goals in the sequence order the server fills them by (the enum's order,
 * the backend's GOAL_SEQUENCE; the app reads it the same way), so the cards
 * keep their order whether or not the API answered.
 */
export const GOAL_ORDER: readonly DonationGoalCategory[] = Object.values(DonationGoalCategory);

/** One card: its goal, and the live round when the API gave one. */
export interface GoalCardModel {
  category: DonationGoalCategory;
  progress: DonationGoalProgress | null;
}

/**
 * The five cards in sequence order, each with its live round, or `null`
 * progress when the API failed (`goals` is null) or sent no round for it.
 */
export function goalCards(goals: readonly DonationGoalProgress[] | null): GoalCardModel[] {
  return GOAL_ORDER.map(category => ({
    category,
    progress: goals?.find(goal => goal.category === category) ?? null,
  }));
}

/**
 * The narrowest bar a goal that has received anything is drawn at, in percent
 * of the track: under it the fill is thinner than its own rounded end and
 * reads as empty, which would say no one gave.
 */
export const MIN_VISIBLE_BAR_PERCENT = 1.5;

/**
 * The fill width of a goal's bar, in percent: the round's own percent, held
 * to 0-100, and raised to a visible sliver when it is above 0 but under
 * `MIN_VISIBLE_BAR_PERCENT`. Zero and a value that is not a number draw no fill.
 */
export function barWidthPercent(percent: number): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  if (percent >= 100) return 100;
  return Math.max(percent, MIN_VISIBLE_BAR_PERCENT);
}
