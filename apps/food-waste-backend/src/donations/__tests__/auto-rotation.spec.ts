/**
 * The sequence rule for a gift nobody chose a goal for (owner, 2026-12-11):
 * the first goal, in GOAL_SEQUENCE order, among those in the lowest round.
 * The credit loop applying it against a real replica set is
 * donation-pool-rounds.integration.spec.ts.
 */
import { DonationGoalCategory, GOAL_SEQUENCE } from '@foodwaste/shared';

import { autoGoalOf } from '../constants/goal-sequence.constant';

const { TSHIRTS, PANTS, SHOES, CHILDREN_STUDIES, MEDICINE } = DonationGoalCategory;

const rounds = (entries: Array<[DonationGoalCategory, number]>) =>
  new Map<DonationGoalCategory, number>(entries);

/** Every goal in round `round`, except the ones `over` sets. */
const allAt = (round: number, over: Array<[DonationGoalCategory, number]> = []) =>
  rounds([...GOAL_SEQUENCE.map(c => [c, round] as [DonationGoalCategory, number]), ...over]);

describe('autoGoalOf: where an unchosen gift goes', () => {
  it('every goal in the same round: the first of the sequence', () => {
    expect(autoGoalOf(allAt(1))).toBe(TSHIRTS);
  });

  it.each([
    [[TSHIRTS], PANTS],
    [[TSHIRTS, PANTS], SHOES],
    [[TSHIRTS, PANTS, SHOES], CHILDREN_STUDIES],
    [[TSHIRTS, PANTS, SHOES, CHILDREN_STUDIES], MEDICINE],
  ])('goals %j finished round 1: %s, the first still in it', (finished, expected) => {
    expect(
      autoGoalOf(
        allAt(
          1,
          finished.map(c => [c, 2]),
        ),
      ),
    ).toBe(expected);
  });

  it('every goal finished round 1: the next round starts again at the first', () => {
    expect(autoGoalOf(allAt(2))).toBe(TSHIRTS);
  });

  it('a goal chosen two rounds ahead never makes the rule skip the others', () => {
    expect(autoGoalOf(allAt(1, [[TSHIRTS, 3]]))).toBe(PANTS);
  });

  it('a goal left behind is filled first, wherever it is in the sequence', () => {
    expect(
      autoGoalOf(
        allAt(4, [
          [MEDICINE, 2],
          [SHOES, 3],
        ]),
      ),
    ).toBe(MEDICINE);
  });

  it('two goals share the lowest round: the earlier in the sequence wins', () => {
    expect(
      autoGoalOf(
        allAt(5, [
          [CHILDREN_STUDIES, 2],
          [PANTS, 2],
        ]),
      ),
    ).toBe(PANTS);
  });

  it('a goal missing from the map is not considered', () => {
    expect(
      autoGoalOf(
        rounds([
          [SHOES, 3],
          [MEDICINE, 2],
        ]),
      ),
    ).toBe(MEDICINE);
  });

  it('no goal at all: null', () => {
    expect(autoGoalOf(rounds([]))).toBeNull();
  });
});
