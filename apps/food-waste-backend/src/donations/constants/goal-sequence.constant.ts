import { DonationGoalCategory } from '@foodwaste/shared';

export const GOAL_SEQUENCE: readonly DonationGoalCategory[] = [
  DonationGoalCategory.TSHIRTS,
  DonationGoalCategory.PANTS,
  DonationGoalCategory.SHOES,
  DonationGoalCategory.CHILDREN_STUDIES,
  DonationGoalCategory.MEDICINE,
] as const;

export function getGoalIndex(category: DonationGoalCategory): number {
  return GOAL_SEQUENCE.indexOf(category);
}

/**
 * The goal after `current`. The pool never ends (owner, 2026-11-18): after the
 * last goal the next round starts again at the first. A category outside the
 * sequence (unreachable: the schema enum is the sequence) restarts it too.
 */
export function getNextGoal(current: DonationGoalCategory): DonationGoalCategory {
  const idx = getGoalIndex(current);
  return GOAL_SEQUENCE[(idx + 1) % GOAL_SEQUENCE.length] as DonationGoalCategory;
}

export function isLastGoal(category: DonationGoalCategory): boolean {
  return getGoalIndex(category) === GOAL_SEQUENCE.length - 1;
}

export function getFirstGoal(): DonationGoalCategory {
  // GOAL_SEQUENCE is a compile-time constant with at least one element
  return GOAL_SEQUENCE[0] as DonationGoalCategory;
}

/**
 * Where a pool stands in the never-ending sequence. `season` is the stored
 * name of the round (expand/contract: the field keeps its name); it is not a
 * big prize season. `goalIndex` and `completedGoals` follow from the goal's
 * place in the round, so they cannot drift from the category.
 */
export interface GoalPosition {
  activeGoalCategory: DonationGoalCategory;
  season: number;
  goalIndex: number;
  completedGoals: DonationGoalCategory[];
}

/** The first goal of round `round`. */
export function roundStart(round: number): GoalPosition {
  return { activeGoalCategory: getFirstGoal(), season: round, goalIndex: 0, completedGoals: [] };
}

/** The position after a goal of round `round`: the next goal, or the next round's first. */
export function positionAfter(category: DonationGoalCategory, round: number): GoalPosition {
  const next = getNextGoal(category);
  const goalIndex = getGoalIndex(next);
  return {
    activeGoalCategory: next,
    season: isLastGoal(category) ? round + 1 : round,
    goalIndex,
    completedGoals: GOAL_SEQUENCE.slice(0, goalIndex),
  };
}

/** Who a goal helps, in the fund's own words (owner, 2026-11-23). */
export type GoalBeneficiary = 'children' | 'elderly';

/**
 * Clothes (t-shirts, trousers, shoes) for children with nothing to wear, and
 * school kits, go to children; medicine goes to the elderly who cannot afford
 * treatment. A `Record` over the enum: a goal added later does not compile
 * until it is given its beneficiary.
 */
export const GOAL_BENEFICIARY: Readonly<Record<DonationGoalCategory, GoalBeneficiary>> = {
  [DonationGoalCategory.TSHIRTS]: 'children',
  [DonationGoalCategory.PANTS]: 'children',
  [DonationGoalCategory.SHOES]: 'children',
  [DonationGoalCategory.CHILDREN_STUDIES]: 'children',
  [DonationGoalCategory.MEDICINE]: 'elderly',
};
