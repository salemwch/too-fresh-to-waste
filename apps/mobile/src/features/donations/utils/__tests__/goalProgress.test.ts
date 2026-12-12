import { DonationGoalCategory } from '@foodwaste/shared';

import { donationStats, FIVE_GOALS } from '@/test-utils/donationStatsFixture';

import { goalBarWidth, goalProgressOf, MIN_VISIBLE_BAR_PERCENT } from '../goalProgress';

describe('goalBarWidth', () => {
  it.each([
    // [what, currentAmount, percent, width]
    ['no money: empty', 0, 0, 0],
    ['no money, a stray percent: still empty', 0, 12, 0],
    ['a negative amount (a refund past zero): empty', -1, 0, 0],
    ['an unparseable amount: empty', Number.NaN, 5, 0],
    ['a few millimes the server rounds to 0%: the sliver', 0.003, 0, MIN_VISIBLE_BAR_PERCENT],
    ['money with an unparseable percent: the sliver', 1, Number.NaN, MIN_VISIBLE_BAR_PERCENT],
    ['just under the sliver: the sliver', 6, 1.49, MIN_VISIBLE_BAR_PERCENT],
    ['exactly the sliver', 6, 1.5, 1.5],
    ['just over the sliver: its own width', 6.04, 1.51, 1.51],
    ['half way', 200, 50, 50],
    ['exactly full', 400, 100, 100],
    ['past full: never past the track', 520, 130, 100],
  ])('%s', (_what, currentAmount, percent, width) => {
    expect(goalBarWidth({ currentAmount, percent })).toBe(width);
  });
});

describe('goalProgressOf', () => {
  it('finds each goal by its category', () => {
    const stats = donationStats();
    for (const goal of FIVE_GOALS) {
      expect(goalProgressOf(stats, goal.category)).toEqual(goal);
    }
  });

  it('answers undefined for a goal the answer left out', () => {
    const stats = donationStats({
      goals: FIVE_GOALS.filter(goal => goal.category !== DonationGoalCategory.SHOES),
    });
    expect(goalProgressOf(stats, DonationGoalCategory.SHOES)).toBeUndefined();
    expect(goalProgressOf(stats, DonationGoalCategory.PANTS)).toBeDefined();
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['an object', {}],
  ])('answers undefined for every goal when goals is %s', (_what, goals) => {
    const stats = donationStats({ goals: goals as never });
    expect(goalProgressOf(stats, DonationGoalCategory.TSHIRTS)).toBeUndefined();
  });
});
