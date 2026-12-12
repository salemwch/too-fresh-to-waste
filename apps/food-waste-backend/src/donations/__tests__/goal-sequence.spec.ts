import { DonationGoalCategory, GOAL_SEQUENCE } from '@foodwaste/shared';

import { getGoalIndex } from '../constants/goal-sequence.constant';
import {
  activeRounds,
  goalItemPrice,
  goalTarget,
  itemsAt,
  nextItemPercent,
  openingRound,
  toMillimes,
} from '../utils/goal-pools.util';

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

  // The sequence's other use, the rule for an unchosen gift: auto-rotation.spec.ts.

  describe('openingRound: a goal with no ACTIVE pool opens the round after its newest', () => {
    it('a goal that never had a pool opens round 1', () => {
      expect(openingRound(null)).toBe(1);
      expect(openingRound(undefined)).toBe(1);
    });

    it.each([1, 2, 7])('newest pool of round %i: the next round', season => {
      expect(openingRound({ season })).toBe(season + 1);
    });

    it('a pool stored with no round number counts as round 1', () => {
      expect(openingRound({})).toBe(2);
      expect(openingRound({ season: null })).toBe(2);
    });
  });

  describe("goalTarget: a goal's target from its price", () => {
    it('price x count from the snapshot', () => {
      expect(goalTarget(DonationGoalCategory.PANTS, { itemPrice: 2.5, targetCount: 3 })).toBe(7.5);
    });

    it('to the millime, never a float tail', () => {
      expect(goalTarget(DonationGoalCategory.PANTS, { itemPrice: 0.1, targetCount: 3 })).toBe(0.3);
    });

    it('each missing field falls back to its default', () => {
      expect(goalTarget(DonationGoalCategory.TSHIRTS, null)).toBe(3000);
      expect(goalTarget(DonationGoalCategory.TSHIRTS, { itemPrice: 2 })).toBe(600);
      expect(goalTarget(DonationGoalCategory.TSHIRTS, { targetCount: 2 })).toBe(20);
    });

    it.each([
      ['a zero price', { itemPrice: 0, targetCount: 10 }],
      ['a negative count', { itemPrice: 1, targetCount: -1 }],
      ['a price that is not a number', { itemPrice: Number.NaN, targetCount: 1 }],
    ])('%s: null, the goal is not opened', (_, stored) => {
      expect(goalTarget(DonationGoalCategory.SHOES, stored)).toBeNull();
    });
  });

  it('toMillimes keeps three decimals', () => {
    expect(toMillimes(0.1 + 0.2)).toBe(0.3);
    expect(toMillimes(1.23456)).toBe(1.235);
  });

  describe('goalItemPrice: the admin price, the default for a goal with none', () => {
    it.each([
      ['the stored price', { itemPrice: 6 }, 6],
      ['no snapshot: the default', null, 15],
      ['a snapshot with no price: the default', { itemPrice: null }, 15],
    ])('%s', (_, stored, expected) => {
      expect(goalItemPrice(DonationGoalCategory.PANTS, stored)).toBe(expected);
    });
  });

  describe('itemsAt: whole items, in whole millimes', () => {
    it.each([
      [0.3, 0.1, 3],
      [9.99, 10, 0],
      [10, 10, 1],
      [30, 6, 5],
      [5, 0, 0],
      [5, -1, 0],
    ])('%s TND at %s: %s', (amount, price, expected) => {
      expect(itemsAt(amount, price)).toBe(expected);
    });
  });

  describe('nextItemPercent: toward the next item, 0-99', () => {
    it.each([
      [6, 15, 40],
      [6, 10, 60],
      [10, 10, 0],
      [9.999, 10, 99],
      [0.35, 0.1, 50],
      [5, 0, 0],
      [5, -2, 0],
    ])('%s TND at %s: %s%%', (amount, price, expected) => {
      expect(nextItemPercent(amount, price)).toBe(expected);
    });
  });

  it('activeRounds: each goal at its ACTIVE pool round, round 1 when none is stored', () => {
    const rounds = activeRounds([
      { activeGoalCategory: DonationGoalCategory.TSHIRTS, season: 3 },
      { activeGoalCategory: DonationGoalCategory.SHOES },
      { activeGoalCategory: DonationGoalCategory.PANTS, season: null },
    ]);

    expect([...rounds.entries()]).toEqual([
      [DonationGoalCategory.TSHIRTS, 3],
      [DonationGoalCategory.SHOES, 1],
      [DonationGoalCategory.PANTS, 1],
    ]);
  });
});
