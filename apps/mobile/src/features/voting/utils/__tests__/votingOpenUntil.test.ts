/**
 * votingOpenUntilDay - the day voting closes, named on the Tunis calendar.
 *
 * A season ends at 00:00 Tunis on the next half-year's first day, and that
 * instant is excluded. 2027-06-30T23:00:00.000Z is 1 July 00:00 in Tunis
 * (UTC+1), so the last day of voting is 30 June: reading the end itself, or
 * reading it in UTC, would both name the wrong day at one end of the year.
 */

import { votingOpenUntilDay } from '../votingOpenUntil';

const END_OF_JUNE = '2027-06-30T23:00:00.000Z';
const END_OF_DECEMBER = '2027-12-31T23:00:00.000Z';

/** Arabic digits as this ICU writes them (Latin in Node, Arabic-Indic on some phones). */
const arDigits = (n: number): string => n.toLocaleString('ar');

describe('votingOpenUntilDay', () => {
  describe.each([
    ['en', END_OF_JUNE, '30 June'],
    ['en', END_OF_DECEMBER, '31 December'],
    ['fr', END_OF_JUNE, '30 juin'],
    ['fr', END_OF_DECEMBER, '31 décembre'],
    ['ar', END_OF_JUNE, `${arDigits(30)} يونيو`],
    ['ar', END_OF_DECEMBER, `${arDigits(31)} ديسمبر`],
  ])('in %s, a season ending %s', (language, end, expected) => {
    it(`names ${expected}, the last day of the season`, () => {
      expect(votingOpenUntilDay(end, language)).toBe(expected);
    });
  });

  // The end itself is the next season's first instant: formatted as is, it
  // would read "1 July" and "1 January".
  it('never names the next half-year first day', () => {
    expect(votingOpenUntilDay(END_OF_JUNE, 'en')).not.toMatch(/July/u);
    expect(votingOpenUntilDay(END_OF_DECEMBER, 'en')).not.toMatch(/January/u);
  });

  // An end half an hour past a Tunis midnight: its last instant is 30 June
  // 23:29:59 in UTC but 1 July 00:29:59 in Tunis, so only the Tunis reading
  // names 1 July.
  it('reads the day in Tunis, not in UTC', () => {
    expect(votingOpenUntilDay('2027-06-30T23:30:00.000Z', 'en')).toBe('1 July');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['unreadable', 'not-a-date'],
  ])('is null for a %s end, so the card shows no date', (_label, end) => {
    expect(votingOpenUntilDay(end, 'en')).toBeNull();
  });

  it('builds one formatter per language, not one per render', () => {
    jest.isolateModules(() => {
      const spy = jest.spyOn(Intl, 'DateTimeFormat');
      const { votingOpenUntilDay: fresh } =
        jest.requireActual<typeof import('../votingOpenUntil')>('../votingOpenUntil');

      fresh(END_OF_JUNE, 'fr');
      fresh(END_OF_DECEMBER, 'fr');
      fresh(END_OF_JUNE, 'fr');

      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    });
  });

  it('falls back to English for a language tag Intl rejects', () => {
    expect(votingOpenUntilDay(END_OF_JUNE, 'not a tag!')).toBe('30 June');
  });

  /*
   * Hermes built without time zone data throws a RangeError for a zone it does
   * not know. The day is then read at a fixed UTC+1 (Tunis has kept no summer
   * time since 2009), never in the phone's own zone. Jest runs in UTC, so an
   * end half an hour past a Tunis midnight tells the two apart: its last
   * instant is 30 June 23:29:59 UTC, 1 July 00:29:59 at UTC+1.
   */
  const LATE_END = '2027-06-30T23:30:00.000Z';

  const withoutZones = (
    allowed: ReadonlySet<string>,
    run: (day: typeof votingOpenUntilDay) => void,
  ) => {
    const RealFormat = Intl.DateTimeFormat;
    const spy = jest
      .spyOn(Intl, 'DateTimeFormat')
      .mockImplementation(
        (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => {
          if (options?.timeZone !== undefined && !allowed.has(options.timeZone)) {
            throw new RangeError('Unsupported time zone');
          }
          return new RealFormat(locales, options);
        },
      );
    try {
      jest.isolateModules(() => {
        run(
          jest.requireActual<typeof import('../votingOpenUntil')>('../votingOpenUntil')
            .votingOpenUntilDay,
        );
      });
    } finally {
      spy.mockRestore();
    }
  };

  it('reads the day at UTC+1, not the phone zone, when Intl knows only UTC', () => {
    withoutZones(new Set(['UTC']), day => {
      expect(day(LATE_END, 'en')).toBe('1 July');
      expect(day(END_OF_JUNE, 'en')).toBe('30 June');
      expect(day(END_OF_DECEMBER, 'fr')).toBe('31 décembre');
    });
  });

  it('still reads the day at UTC+1 when Intl knows no zone at all', () => {
    withoutZones(new Set(), day => {
      expect(day(LATE_END, 'en')).toBe('1 July');
      expect(day(END_OF_JUNE, 'en')).toBe('30 June');
    });
  });
});
