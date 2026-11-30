import {
  ballotCloseInstant,
  halfYearContaining,
  hasBallotClosed,
  halfYearStartingAtOrAfter,
  isHalfYearSeason,
  seasonLastInstant,
  upcomingHalfYears,
} from '../season-calendar';

import type * as SeasonCalendar from '../season-calendar';

/**
 * Tunis is UTC+1 all year (no summer time since 2009), so its midnight on
 * 1 July is 23:00 UTC on 30 June. Jest runs in UTC (global-setup-tz), so a
 * test that passed only by reading the host's zone would fail here.
 */
const H1_2027 = { start: '2026-12-31T23:00:00.000Z', end: '2027-06-30T23:00:00.000Z' };
const H2_2027 = { start: '2027-06-30T23:00:00.000Z', end: '2027-12-31T23:00:00.000Z' };

const iso = (h: { start: Date; end: Date }) => ({
  start: h.start.toISOString(),
  end: h.end.toISOString(),
});

describe('halfYearContaining', () => {
  it.each([
    ['30 June 23:59:59 Tunis is the first half', '2027-06-30T22:59:59.000Z', H1_2027],
    ['30 June 23:59:59.999 Tunis is the first half', '2027-06-30T22:59:59.999Z', H1_2027],
    ['1 July 00:00 Tunis is the second half', '2027-06-30T23:00:00.000Z', H2_2027],
    ['31 December 23:59:59 Tunis is the second half', '2027-12-31T22:59:59.000Z', H2_2027],
    ['1 January 00:00 Tunis is the first half', '2026-12-31T23:00:00.000Z', H1_2027],
    ['31 December 23:30 UTC is already 1 January in Tunis', '2026-12-31T23:30:00.000Z', H1_2027],
    ['mid-May', '2027-05-10T12:00:00.000Z', H1_2027],
  ])('%s', (_label, at, expected) => {
    expect(iso(halfYearContaining(new Date(at)))).toEqual(expected);
  });
});

describe('halfYearStartingAtOrAfter', () => {
  it('is the half-year itself at its first instant', () => {
    expect(iso(halfYearStartingAtOrAfter(new Date(H2_2027.start)))).toEqual(H2_2027);
  });

  it('is the next half-year one millisecond later', () => {
    const later = new Date(new Date(H1_2027.start).getTime() + 1);
    expect(iso(halfYearStartingAtOrAfter(later))).toEqual(H2_2027);
  });

  it('is the next half-year for a season stored with an end in the middle of one', () => {
    expect(iso(halfYearStartingAtOrAfter(new Date('2027-05-15T00:00:00.000Z')))).toEqual(H2_2027);
  });
});

describe('isHalfYearSeason', () => {
  it.each([
    ['1 January to 1 July, Tunis midnights', H1_2027.start, H1_2027.end, true],
    ['1 July to 1 January, Tunis midnights', H2_2027.start, H2_2027.end, true],
    ['UTC midnights', '2027-01-01T00:00:00.000Z', '2027-07-01T00:00:00.000Z', false],
    ['a start one second late', '2026-12-31T23:00:01.000Z', H1_2027.end, false],
    ['an end one second early', H1_2027.start, '2027-06-30T22:59:59.000Z', false],
    ['a whole year', H1_2027.start, H2_2027.end, false],
    ['a season that ends where it starts', H1_2027.start, H1_2027.start, false],
    ['the end before the start', H1_2027.end, H1_2027.start, false],
    ['three months', H1_2027.start, '2027-03-31T23:00:00.000Z', false],
    ['an unreadable start', 'not a date', H1_2027.end, false],
    ['an unreadable end', H1_2027.start, 'not a date', false],
  ])('%s: %s', (_label, start, end, expected) => {
    expect(isHalfYearSeason(new Date(start), new Date(end))).toBe(expected);
  });
});

describe('upcomingHalfYears', () => {
  it('starts with the half-year containing now and follows on without a gap', () => {
    const list = upcomingHalfYears(new Date('2027-05-10T12:00:00.000Z'), 3).map(iso);

    expect(list).toEqual([
      H1_2027,
      H2_2027,
      { start: '2027-12-31T23:00:00.000Z', end: '2028-06-30T23:00:00.000Z' },
    ]);
  });

  it('is empty for a count of zero', () => {
    expect(upcomingHalfYears(new Date(), 0)).toEqual([]);
  });
});

describe('seasonLastInstant', () => {
  it('is one millisecond before the end, which reads 30 June in Tunis', () => {
    const last = seasonLastInstant(H1_2027.end);

    expect(last?.toISOString()).toBe('2027-06-30T22:59:59.999Z');
    expect(
      new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Tunis', dateStyle: 'long' }).format(
        last as Date,
      ),
    ).toBe('30 June 2027');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an unreadable string', 'soon'],
  ])('is null for %s', (_label, end) => {
    expect(seasonLastInstant(end)).toBeNull();
  });

  it('reads a Date as well as a string', () => {
    expect(seasonLastInstant(new Date(H2_2027.end))?.toISOString()).toBe(
      '2027-12-31T22:59:59.999Z',
    );
  });
});

/*
 * A Hermes build without time zone data throws a RangeError for `timeZone`.
 * The calendar then reads Tunis as a fixed UTC+1, never the runtime's own
 * zone: Jest runs in UTC, where 31 December 23:30 UTC is still December, while
 * in Tunis it is already 1 January.
 */
describe('without time zone data', () => {
  type Calendar = typeof SeasonCalendar;

  const withoutZoneData = (run: (calendar: Calendar) => void): void => {
    const RealFormat = Intl.DateTimeFormat;
    const spy = jest
      .spyOn(Intl, 'DateTimeFormat')
      .mockImplementation(
        (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => {
          if (options?.timeZone !== undefined) throw new RangeError('Unsupported time zone');
          return new RealFormat(locales, options);
        },
      );
    try {
      jest.isolateModules(() => {
        run(jest.requireActual<Calendar>('../season-calendar'));
      });
    } finally {
      spy.mockRestore();
    }
  };

  it.each([
    ['31 December 23:30 UTC is already 1 January in Tunis', '2026-12-31T23:30:00.000Z', H1_2027],
    ['1 July 00:00 Tunis is the second half', '2027-06-30T23:00:00.000Z', H2_2027],
    ['30 June 23:59:59 Tunis is the first half', '2027-06-30T22:59:59.000Z', H1_2027],
  ])('%s', (_label, at, expected) => {
    withoutZoneData(calendar => {
      expect(iso(calendar.halfYearContaining(new Date(at)))).toEqual(expected);
    });
  });

  it('still accepts a half-year stored at Tunis midnights', () => {
    withoutZoneData(calendar => {
      expect(calendar.isHalfYearSeason(new Date(H1_2027.start), new Date(H1_2027.end))).toBe(true);
    });
  });
});

describe('ballotCloseInstant', () => {
  const END = '2027-06-30T23:00:00.000Z';
  const EARLIER = '2027-06-20T10:00:00.000Z';

  it('is ballotClosesAt when the season carries one', () => {
    expect(ballotCloseInstant({ ballotClosesAt: EARLIER, cycleEndDate: END })?.toISOString()).toBe(
      EARLIER,
    );
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['unreadable', 'soon'],
  ])('falls back to the season end when ballotClosesAt is %s', (_label, ballotClosesAt) => {
    expect(ballotCloseInstant({ ballotClosesAt, cycleEndDate: END })?.toISOString()).toBe(END);
  });

  it('is null when neither date is readable', () => {
    expect(ballotCloseInstant({ ballotClosesAt: null, cycleEndDate: 'soon' })).toBeNull();
  });

  it('reads Dates as well as strings', () => {
    expect(ballotCloseInstant({ ballotClosesAt: new Date(EARLIER) })?.toISOString()).toBe(EARLIER);
  });
});

describe('hasBallotClosed', () => {
  const season = { ballotClosesAt: '2027-06-30T23:00:00.000Z', cycleEndDate: null };

  it('is false one millisecond before the close', () => {
    expect(hasBallotClosed(season, new Date('2027-06-30T22:59:59.999Z'))).toBe(false);
  });

  // The server refuses votes from the close instant itself.
  it('is true at the close instant', () => {
    expect(hasBallotClosed(season, new Date('2027-06-30T23:00:00.000Z'))).toBe(true);
  });

  it('is true after the close', () => {
    expect(hasBallotClosed(season, new Date('2027-07-02T08:00:00.000Z'))).toBe(true);
  });

  it('is false when no close date is readable', () => {
    expect(hasBallotClosed({ ballotClosesAt: null, cycleEndDate: null }, new Date())).toBe(false);
  });
});
