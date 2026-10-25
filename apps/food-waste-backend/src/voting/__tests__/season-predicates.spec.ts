/**
 * The two questions every reader of a closed season asks first: did it elect
 * a grand prize, and were its standings frozen at the close. A season stored
 * by older code can carry either field as `null` or leave it out entirely, and
 * both mean "no".
 */
import { Types } from 'mongoose';

import { hasFrozenStandings, winnerNoticeRanks } from '../services/season-standings.service';
import { hasGrandPrize } from '../utils/claimable-season.util';

describe('hasGrandPrize', () => {
  it.each([
    ['left out', {}],
    ['undefined', { winnerPrizeId: undefined }],
    ['null', { winnerPrizeId: null }],
  ])('is false when the winning prize is %s', (_label, season) => {
    expect(hasGrandPrize(season as never)).toBe(false);
  });

  it('is true when the tally elected a prize', () => {
    expect(hasGrandPrize({ winnerPrizeId: new Types.ObjectId() })).toBe(true);
  });
});

describe('hasFrozenStandings', () => {
  it.each([
    ['left out', {}],
    ['undefined', { standingsFrozenAt: undefined }],
    ['null', { standingsFrozenAt: null }],
  ])('is false when standingsFrozenAt is %s', (_label, season) => {
    expect(hasFrozenStandings(season)).toBe(false);
  });

  it('is true when the close froze the standings', () => {
    expect(hasFrozenStandings({ standingsFrozenAt: new Date() })).toBe(true);
  });
});

describe('winnerNoticeRanks', () => {
  const prize = new Types.ObjectId();

  it.each([
    ['a prize and 3 slots', { winnerPrizeId: prize, recipientCount: 3 }, 3],
    ['a prize and a negative slot count', { winnerPrizeId: prize, recipientCount: -2 }, 0],
    ['no prize', { recipientCount: 3 }, 0],
    ['a null prize', { winnerPrizeId: null, recipientCount: 3 }, 0],
  ])('owes the push to the right number of ranks with %s', (_label, closed, expected) => {
    expect(winnerNoticeRanks(closed as never)).toBe(expected);
  });
});
