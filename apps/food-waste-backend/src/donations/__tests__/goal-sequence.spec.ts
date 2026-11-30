import { DonationGoalCategory } from '@foodwaste/shared';

import {
  GOAL_SEQUENCE,
  getGoalIndex,
  getNextGoal,
  isLastGoal,
  getFirstGoal,
  positionAfter,
  roundStart,
} from '../constants/goal-sequence.constant';

describe('Goal sequence', () => {
  it('has exactly 5 categories in the expected order', () => {
    expect(GOAL_SEQUENCE).toEqual([
      DonationGoalCategory.TSHIRTS,
      DonationGoalCategory.PANTS,
      DonationGoalCategory.SHOES,
      DonationGoalCategory.CHILDREN_STUDIES,
      DonationGoalCategory.MEDICINE,
    ]);
  });

  it('covers every DonationGoalCategory exactly once', () => {
    const allCategories = Object.values(DonationGoalCategory);
    expect(GOAL_SEQUENCE).toHaveLength(allCategories.length);
    for (const cat of allCategories) {
      expect(GOAL_SEQUENCE).toContain(cat);
    }
  });

  describe('getGoalIndex', () => {
    it('returns correct index for each category', () => {
      expect(getGoalIndex(DonationGoalCategory.TSHIRTS)).toBe(0);
      expect(getGoalIndex(DonationGoalCategory.PANTS)).toBe(1);
      expect(getGoalIndex(DonationGoalCategory.SHOES)).toBe(2);
      expect(getGoalIndex(DonationGoalCategory.CHILDREN_STUDIES)).toBe(3);
      expect(getGoalIndex(DonationGoalCategory.MEDICINE)).toBe(4);
    });

    it('returns -1 for an unknown category', () => {
      expect(getGoalIndex('UNKNOWN' as DonationGoalCategory)).toBe(-1);
    });
  });

  describe('getNextGoal', () => {
    it('returns PANTS after TSHIRTS', () => {
      expect(getNextGoal(DonationGoalCategory.TSHIRTS)).toBe(DonationGoalCategory.PANTS);
    });

    it('returns SHOES after PANTS', () => {
      expect(getNextGoal(DonationGoalCategory.PANTS)).toBe(DonationGoalCategory.SHOES);
    });

    it('returns CHILDREN_STUDIES after SHOES', () => {
      expect(getNextGoal(DonationGoalCategory.SHOES)).toBe(DonationGoalCategory.CHILDREN_STUDIES);
    });

    it('returns MEDICINE after CHILDREN_STUDIES', () => {
      expect(getNextGoal(DonationGoalCategory.CHILDREN_STUDIES)).toBe(
        DonationGoalCategory.MEDICINE,
      );
    });

    it('returns TSHIRTS after MEDICINE: the next round starts again (owner, 2026-11-18)', () => {
      expect(getNextGoal(DonationGoalCategory.MEDICINE)).toBe(DonationGoalCategory.TSHIRTS);
    });

    it('restarts the sequence after a category outside it', () => {
      expect(getNextGoal('UNKNOWN' as DonationGoalCategory)).toBe(DonationGoalCategory.TSHIRTS);
    });
  });

  describe('positionAfter / roundStart', () => {
    it.each([
      [DonationGoalCategory.TSHIRTS, 2, DonationGoalCategory.PANTS, 2, 1],
      [DonationGoalCategory.PANTS, 2, DonationGoalCategory.SHOES, 2, 2],
      [DonationGoalCategory.SHOES, 2, DonationGoalCategory.CHILDREN_STUDIES, 2, 3],
      [DonationGoalCategory.CHILDREN_STUDIES, 2, DonationGoalCategory.MEDICINE, 2, 4],
      [DonationGoalCategory.MEDICINE, 2, DonationGoalCategory.TSHIRTS, 3, 0],
    ])('after %s of round %i: %s of round %i, at %i', (goal, round, next, nextRound, index) => {
      expect(positionAfter(goal, round)).toEqual({
        activeGoalCategory: next,
        season: nextRound,
        goalIndex: index,
        completedGoals: GOAL_SEQUENCE.slice(0, index),
      });
    });

    it('a round starts at the first goal with nothing completed', () => {
      expect(roundStart(7)).toEqual({
        activeGoalCategory: DonationGoalCategory.TSHIRTS,
        season: 7,
        goalIndex: 0,
        completedGoals: [],
      });
    });
  });

  describe('isLastGoal', () => {
    it('returns false for all goals except MEDICINE', () => {
      expect(isLastGoal(DonationGoalCategory.TSHIRTS)).toBe(false);
      expect(isLastGoal(DonationGoalCategory.PANTS)).toBe(false);
      expect(isLastGoal(DonationGoalCategory.SHOES)).toBe(false);
      expect(isLastGoal(DonationGoalCategory.CHILDREN_STUDIES)).toBe(false);
    });

    it('returns true for MEDICINE', () => {
      expect(isLastGoal(DonationGoalCategory.MEDICINE)).toBe(true);
    });
  });

  describe('getFirstGoal', () => {
    it('returns TSHIRTS', () => {
      expect(getFirstGoal()).toBe(DonationGoalCategory.TSHIRTS);
    });
  });
});
