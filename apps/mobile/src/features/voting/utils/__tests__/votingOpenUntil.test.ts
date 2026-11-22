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
   * Hermes built without time zone data throws a RangeError for `timeZone`.
   * The card must still name a day (the phone's own zone, Tunis on nearly every
   * phone that runs the app) rather than throw into the render.
   */
  it('still names a day when Intl has no time zone data', () => {
    const RealFormat = Intl.DateTimeFormat;
    const spy = jest
      .spyOn(Intl, 'DateTimeFormat')
      .mockImplementation(
        (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => {
          if (options?.timeZone !== undefined) throw new RangeError('Unsupported time zone');
          return new RealFormat(locales, options);
        },
      );

    jest.isolateModules(() => {
      const { votingOpenUntilDay: fresh } =
        jest.requireActual<typeof import('../votingOpenUntil')>('../votingOpenUntil');
      const day = fresh(END_OF_JUNE, 'en');
      // The process zone decides the day here; any zone from UTC-11 to UTC+1
      // reads 30 June, and none may read a raw instant or "Invalid Date".
      expect(day).toMatch(/^\d{1,2} (June|July)$/u);
    });

    spy.mockRestore();
  });
});
