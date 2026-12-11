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
 * Where an unchosen gift goes (owner, 2026-12-11): the first goal, in
 * GOAL_SEQUENCE order, among those in the lowest round. A goal that finished
 * its round waits until the others finish theirs, so chosen gifts may run one
 * goal ahead without making this rule skip the others forever. Overflow
 * re-applies the rule to the rounds as they stand after the funding.
 *
 * `rounds` holds each goal's current round; a goal missing from it is not
 * considered. Null when it holds none of the sequence.
 */
export function autoGoalOf(
  rounds: ReadonlyMap<DonationGoalCategory, number>,
): DonationGoalCategory | null {
  let chosen: DonationGoalCategory | null = null;
  let lowest = Number.POSITIVE_INFINITY;
  for (const category of GOAL_SEQUENCE) {
    const round = rounds.get(category);
    if (round !== undefined && round < lowest) {
      lowest = round;
      chosen = category;
    }
  }
  return chosen;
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
