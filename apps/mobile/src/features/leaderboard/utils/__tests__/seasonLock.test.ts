import {
  bagMeterFill,
  daysLeftUntil,
  seasonLockState,
  shouldShowLockedIn,
  type SeasonLockInput,
  type SeasonLockState,
} from '../seasonLock';

const base: SeasonLockInput = {
  bagsThisSeason: 5,
  qualified: false,
  prizeNow: false,
  winsOnceQualified: false,
  rank: 4,
};

describe('seasonLockState', () => {
  // Every combination the server can send, so a state added later fails here.
  const cases: [string, Partial<SeasonLockInput>, SeasonLockState][] = [
    ['no bag yet, whatever else', { bagsThisSeason: 0, qualified: false }, 'firstBag'],
    [
      'no bag yet even with a 0 bar',
      { bagsThisSeason: 0, qualified: true, prizeNow: true },
      'firstBag',
    ],
    [
      'qualified and winning now',
      { qualified: true, prizeNow: true, winsOnceQualified: true },
      'locked',
    ],
    [
      'qualified, not winning yet',
      { qualified: true, prizeNow: false, winsOnceQualified: false },
      'qualified',
    ],
    [
      'qualified, prize zone not known',
      { qualified: true, prizeNow: false, winsOnceQualified: null },
      'qualified',
    ],
    ['short of the bar, in the prize zone', { winsOnceQualified: true }, 'inZone'],
    ['short of the bar, out of the prize zone', { winsOnceQualified: false }, 'qualify'],
    ['short of the bar, prize zone not known', { winsOnceQualified: null }, 'qualify'],
    ['short of the bar, unranked', { rank: null, winsOnceQualified: true }, 'qualify'],
  ];

  it.each(cases)('%s', (_name, over, expected) => {
    expect(seasonLockState({ ...base, ...over })).toBe(expected);
  });
});

describe('shouldShowLockedIn', () => {
  it('opens once a qualified player is among the winners and has not seen it', () => {
    expect(shouldShowLockedIn({ qualified: true, prizeNow: true, lockedInSeen: false })).toBe(true);
  });

  it.each([
    ['seen already this season', { qualified: true, prizeNow: true, lockedInSeen: true }],
    ['qualified but not winning', { qualified: true, prizeNow: false, lockedInSeen: false }],
    ['winning slot but not qualified', { qualified: false, prizeNow: true, lockedInSeen: false }],
  ])('stays closed when %s', (_name, progress) => {
    expect(shouldShowLockedIn(progress)).toBe(false);
  });

  it('stays closed with no season (null) and while loading (undefined)', () => {
    expect(shouldShowLockedIn(null)).toBe(false);
    expect(shouldShowLockedIn(undefined)).toBe(false);
  });
});

describe('daysLeftUntil', () => {
  const now = Date.UTC(2026, 9, 26, 12, 0, 0);

  it('rounds a part day up', () => {
    expect(daysLeftUntil(new Date(now + 36 * 3_600_000).toISOString(), now)).toBe(2);
  });

  it('is 0 exactly at the end and after it, never negative', () => {
    expect(daysLeftUntil(new Date(now).toISOString(), now)).toBe(0);
    expect(daysLeftUntil(new Date(now - 5 * 86_400_000).toISOString(), now)).toBe(0);
  });

  it('is 1 one millisecond before the end', () => {
    expect(daysLeftUntil(new Date(now + 1).toISOString(), now)).toBe(1);
  });

  it('is null for a date that does not parse, not NaN', () => {
    expect(daysLeftUntil('not a date', now)).toBeNull();
  });
});

describe('bagMeterFill', () => {
  it.each([
    [0, 18, 0],
    [9, 18, 0.5],
    [18, 18, 1],
    [30, 18, 1],
    [-1, 18, 0],
    [0, 0, 1],
  ])('%i of %i bags fills %f', (bags, minimum, fill) => {
    expect(bagMeterFill(bags, minimum)).toBe(fill);
  });
});
