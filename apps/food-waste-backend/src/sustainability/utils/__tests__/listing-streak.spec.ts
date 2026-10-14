/**
 * The listing streak as pure functions of the stored state and the day.
 *
 * The invariant that matters: the outcome must not depend on whether the
 * nightly job ran. Settling a gap at once must equal settling it one night at
 * a time, for every gap and every freeze count.
 */
import {
  FREEZE_EVERY_N_DAYS,
  MAX_FREEZES,
  previousCalendarDay,
  recordListingOn,
  settleMissedDays,
  type ListingStreakState,
} from '../listing-streak';

const state = (fields: Partial<ListingStreakState> = {}): ListingStreakState => ({
  listingStreak: 5,
  longestStreak: 9,
  lastListedDate: '2026-10-10',
  streakFreezeCount: 0,
  ...fields,
});

/** The day `n` days after `day`. */
const plus = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('previousCalendarDay', () => {
  it.each([
    ['2026-10-14', '2026-10-13'],
    ['2026-10-01', '2026-09-30'],
    ['2026-01-01', '2025-12-31'],
    ['2028-03-01', '2028-02-29'],
    ['2026-03-01', '2026-02-28'],
  ])('the day before %s is %s', (day, expected) => {
    expect(previousCalendarDay(day)).toBe(expected);
  });
});

describe('settleMissedDays', () => {
  it('changes nothing when the last listing was yesterday', () => {
    const s = state({ lastListedDate: '2026-10-13', streakFreezeCount: 2 });
    expect(settleMissedDays(s, '2026-10-14')).toBe(s);
  });

  it('changes nothing when the last listing was today', () => {
    const s = state({ lastListedDate: '2026-10-14', streakFreezeCount: 2 });
    expect(settleMissedDays(s, '2026-10-14')).toBe(s);
  });

  it('changes nothing without a streak, and keeps the freezes', () => {
    const s = state({ listingStreak: 0, lastListedDate: '2026-10-01', streakFreezeCount: 2 });
    expect(settleMissedDays(s, '2026-10-14')).toBe(s);
  });

  it('spends one freeze per missed day and covers through yesterday', () => {
    const s = state({ lastListedDate: '2026-10-11', streakFreezeCount: 3 });
    // Missed the 12th and the 13th.
    expect(settleMissedDays(s, '2026-10-14')).toEqual({
      ...s,
      streakFreezeCount: 1,
      lastListedDate: '2026-10-13',
    });
  });

  it('spends every freeze when they exactly cover the gap', () => {
    const s = state({ lastListedDate: '2026-10-10', streakFreezeCount: 3 });
    expect(settleMissedDays(s, '2026-10-14')).toEqual({
      ...s,
      streakFreezeCount: 0,
      lastListedDate: '2026-10-13',
    });
  });

  it('breaks the streak and spends the freezes when the gap is one day longer', () => {
    const s = state({ lastListedDate: '2026-10-09', streakFreezeCount: 3 });
    expect(settleMissedDays(s, '2026-10-14')).toEqual({
      ...s,
      listingStreak: 0,
      streakFreezeCount: 0,
      // The three freezes covered the 10th to the 12th; the 13th broke it.
      lastListedDate: '2026-10-12',
    });
  });

  it('breaks a streak with no freezes after one missed day', () => {
    const s = state({ lastListedDate: '2026-10-12' });
    expect(settleMissedDays(s, '2026-10-14')).toMatchObject({ listingStreak: 0 });
  });

  it('keeps the longest streak when the streak breaks', () => {
    const s = state({ lastListedDate: '2026-10-01' });
    expect(settleMissedDays(s, '2026-10-14').longestStreak).toBe(9);
  });

  it.each([null, 'not-a-day', '14/10/2026', ''])(
    'ends a streak whose last day is %p, without spending freezes',
    lastListedDate => {
      const s = state({ lastListedDate, streakFreezeCount: 2 });
      expect(settleMissedDays(s, '2026-10-14')).toEqual({ ...s, listingStreak: 0 });
    },
  );

  it('settles across a month and a year boundary', () => {
    const s = state({ lastListedDate: '2025-12-30', streakFreezeCount: 3 });
    // Missed the 31st and the 1st.
    expect(settleMissedDays(s, '2026-01-02')).toMatchObject({
      streakFreezeCount: 1,
      lastListedDate: '2026-01-01',
    });
  });

  it('is idempotent: settling the settled state again changes nothing', () => {
    const today = '2026-10-14';
    const once = settleMissedDays(
      state({ lastListedDate: '2026-10-11', streakFreezeCount: 3 }),
      today,
    );
    expect(settleMissedDays(once, today)).toEqual(once);
  });

  /**
   * The nightly job as it ran before this module existed, written out
   * independently: a merchant who did not list yesterday spends one freeze and
   * is covered through yesterday, or loses the streak.
   */
  const oldNightlyRun = (s: ListingStreakState, runDay: string): ListingStreakState => {
    const yesterday = plus(runDay, -1);
    const atRisk =
      s.listingStreak > 0 && (s.lastListedDate === null || s.lastListedDate < yesterday);
    if (!atRisk) {
      return s;
    }
    return s.streakFreezeCount > 0
      ? { ...s, streakFreezeCount: s.streakFreezeCount - 1, lastListedDate: yesterday }
      : { ...s, listingStreak: 0 };
  };

  describe('equals the old nightly job run every night', () => {
    const cases: Array<[number, number]> = [];
    for (let missed = 1; missed <= 10; missed++) {
      for (let freezes = 0; freezes <= MAX_FREEZES; freezes++) {
        cases.push([missed, freezes]);
      }
    }

    it.each(cases)('%i missed day(s) with %i freeze(s)', (missed, freezes) => {
      const last = '2026-10-01';
      const today = plus(last, missed + 1);
      const start = state({ lastListedDate: last, streakFreezeCount: freezes });

      let nightly = start;
      for (let night = 2; night <= missed + 1; night++) {
        nightly = oldNightlyRun(nightly, plus(last, night));
      }

      // Freezes spent and the streak's fate match exactly. When the streak
      // broke, the old job left the last day where the freezes ran out.
      expect(settleMissedDays(start, today)).toEqual(nightly);
    });
  });
});

describe('recordListingOn', () => {
  it('starts a streak at 1 for a first listing', () => {
    const next = recordListingOn(
      { listingStreak: 0, longestStreak: 0, lastListedDate: null, streakFreezeCount: 0 },
      '2026-10-14',
    );
    expect(next).toEqual({
      listingStreak: 1,
      longestStreak: 1,
      lastListedDate: '2026-10-14',
      streakFreezeCount: 0,
    });
  });

  it('extends a streak listed yesterday', () => {
    const next = recordListingOn(state({ lastListedDate: '2026-10-13' }), '2026-10-14');
    expect(next).toMatchObject({ listingStreak: 6, lastListedDate: '2026-10-14' });
  });

  it('records nothing twice on the same day', () => {
    expect(recordListingOn(state({ lastListedDate: '2026-10-14' }), '2026-10-14')).toBeNull();
  });

  it('records nothing when the stored day is later than today', () => {
    expect(recordListingOn(state({ lastListedDate: '2026-10-15' }), '2026-10-14')).toBeNull();
  });

  it('spends freezes on missed days the nightly job never settled, and extends', () => {
    // Listed on the 10th; the job slept through the 12th and 13th.
    const next = recordListingOn(
      state({ lastListedDate: '2026-10-10', streakFreezeCount: 3 }),
      '2026-10-14',
    );
    expect(next).toEqual({
      listingStreak: 6,
      longestStreak: 9,
      lastListedDate: '2026-10-14',
      streakFreezeCount: 0,
    });
  });

  it('restarts at 1 when the freezes do not cover the gap', () => {
    const next = recordListingOn(
      state({ lastListedDate: '2026-10-09', streakFreezeCount: 3 }),
      '2026-10-14',
    );
    expect(next).toEqual({
      listingStreak: 1,
      longestStreak: 9,
      lastListedDate: '2026-10-14',
      streakFreezeCount: 0,
    });
  });

  it('restarts a broken streak without spending freezes it kept', () => {
    // Already broken (streak 0) by an earlier settle; freezes are not spent again.
    const next = recordListingOn(
      state({ listingStreak: 0, lastListedDate: '2026-10-01', streakFreezeCount: 2 }),
      '2026-10-14',
    );
    expect(next).toMatchObject({ listingStreak: 1, streakFreezeCount: 2 });
  });

  it('raises the longest streak when the current one passes it', () => {
    const next = recordListingOn(
      state({ listingStreak: 9, longestStreak: 9, lastListedDate: '2026-10-13' }),
      '2026-10-14',
    );
    expect(next).toMatchObject({ listingStreak: 10, longestStreak: 10 });
  });

  it.each([FREEZE_EVERY_N_DAYS, FREEZE_EVERY_N_DAYS * 2])('earns a freeze on day %i', day => {
    const next = recordListingOn(
      state({ listingStreak: day - 1, lastListedDate: '2026-10-13', streakFreezeCount: 0 }),
      '2026-10-14',
    );
    expect(next).toMatchObject({ listingStreak: day, streakFreezeCount: 1 });
  });

  it.each([FREEZE_EVERY_N_DAYS - 1, FREEZE_EVERY_N_DAYS + 1])('earns nothing on day %i', day => {
    const next = recordListingOn(
      state({ listingStreak: day - 1, lastListedDate: '2026-10-13', streakFreezeCount: 0 }),
      '2026-10-14',
    );
    expect(next).toMatchObject({ streakFreezeCount: 0 });
  });

  it('never holds more than the maximum freezes', () => {
    const next = recordListingOn(
      state({
        listingStreak: FREEZE_EVERY_N_DAYS - 1,
        lastListedDate: '2026-10-13',
        streakFreezeCount: MAX_FREEZES,
      }),
      '2026-10-14',
    );
    expect(next?.streakFreezeCount).toBe(MAX_FREEZES);
  });

  it('earns a freeze on day 7 even when freezes covered the gap that reached it', () => {
    const next = recordListingOn(
      state({
        listingStreak: FREEZE_EVERY_N_DAYS - 1,
        lastListedDate: '2026-10-12',
        streakFreezeCount: 1,
      }),
      '2026-10-14',
    );
    // One freeze spent on the 13th, one earned on day 7.
    expect(next).toMatchObject({ listingStreak: FREEZE_EVERY_N_DAYS, streakFreezeCount: 1 });
  });
});
