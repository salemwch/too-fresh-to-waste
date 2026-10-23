import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { TimezoneUtil } from '../timezone.util';

/**
 * Business days are counted in Africa/Tunis, whatever zone the server runs
 * in. The API runs in UTC, so a day built with `setHours(0, 0, 0, 0)` started
 * an hour late: between 00:00 and 01:00 in Tunis it was still "yesterday".
 *
 * Tunisia keeps UTC+1 all year; the Europe/Paris cases prove the offset comes
 * from the zone database, not from a constant.
 */
const iso = (date: Date): string => date.toISOString();

describe('TimezoneUtil calendar helpers', () => {
  describe('getStartOfDay (Tunis by default)', () => {
    it.each([
      // 23:30Z is 00:30 in Tunis: already the next day there.
      ['23:30 UTC, 00:30 in Tunis', '2026-10-23T23:30:00.000Z', '2026-10-23T23:00:00.000Z'],
      ['exactly midnight in Tunis', '2026-10-23T23:00:00.000Z', '2026-10-23T23:00:00.000Z'],
      [
        'the last millisecond before midnight in Tunis',
        '2026-10-23T22:59:59.999Z',
        '2026-10-22T23:00:00.000Z',
      ],
      ['00:30 UTC, 01:30 in Tunis', '2026-10-24T00:30:00.000Z', '2026-10-23T23:00:00.000Z'],
      ['midday', '2026-10-24T11:00:00.000Z', '2026-10-23T23:00:00.000Z'],
      ['a summer date (no DST in Tunisia)', '2026-07-15T23:30:00.000Z', '2026-07-15T23:00:00.000Z'],
    ])('%s', (_case, instant, expected) => {
      expect(iso(TimezoneUtil.getStartOfDay(new Date(instant)))).toBe(expected);
    });

    it('reads the offset from the zone it is given, DST included', () => {
      expect(
        iso(TimezoneUtil.getStartOfDay(new Date('2026-07-15T12:00:00Z'), 'Europe/Paris')),
      ).toBe('2026-07-14T22:00:00.000Z');
      expect(
        iso(TimezoneUtil.getStartOfDay(new Date('2026-01-15T12:00:00Z'), 'Europe/Paris')),
      ).toBe('2026-01-14T23:00:00.000Z');
    });

    // Twilio counts usage days in UTC: the same helper, asked for UTC.
    it('gives the UTC day when asked for UTC', () => {
      expect(iso(TimezoneUtil.getStartOfDay(new Date('2026-10-23T23:30:00Z'), 'UTC'))).toBe(
        '2026-10-23T00:00:00.000Z',
      );
    });

    it('gives an invalid date for an invalid date', () => {
      expect(Number.isNaN(TimezoneUtil.getStartOfDay(new Date(Number.NaN)).getTime())).toBe(true);
    });
  });

  describe('getEndOfDay', () => {
    it.each([
      ['00:30 in Tunis', '2026-10-23T23:30:00.000Z', '2026-10-24T22:59:59.999Z'],
      ['23:30 in Tunis', '2026-10-23T22:30:00.000Z', '2026-10-23T22:59:59.999Z'],
    ])('%s', (_case, instant, expected) => {
      expect(iso(TimezoneUtil.getEndOfDay(new Date(instant)))).toBe(expected);
    });
  });

  describe('getStartOfWeek (Monday, the Tunisian working week)', () => {
    it.each([
      // Sunday 23:30Z is Monday 00:30 in Tunis: a new week there.
      ['Monday 00:30 in Tunis', '2026-10-25T23:30:00.000Z', '2026-10-25T23:00:00.000Z'],
      ['Sunday 23:30 in Tunis', '2026-10-25T22:30:00.000Z', '2026-10-18T23:00:00.000Z'],
      ['a Saturday', '2026-10-24T12:00:00.000Z', '2026-10-18T23:00:00.000Z'],
      ['exactly Monday midnight in Tunis', '2026-10-25T23:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    ])('%s', (_case, instant, expected) => {
      expect(iso(TimezoneUtil.getStartOfWeek(new Date(instant)))).toBe(expected);
    });
  });

  describe('getStartOfMonth', () => {
    it.each([
      ['1 November 00:30 in Tunis', '2026-10-31T23:30:00.000Z', '2026-10-31T23:00:00.000Z'],
      ['31 October 23:30 in Tunis', '2026-10-31T22:30:00.000Z', '2026-09-30T23:00:00.000Z'],
      ['1 January 00:30 in Tunis', '2025-12-31T23:30:00.000Z', '2025-12-31T23:00:00.000Z'],
    ])('%s', (_case, instant, expected) => {
      expect(iso(TimezoneUtil.getStartOfMonth(new Date(instant)))).toBe(expected);
    });

    it('gives the UTC month when asked for UTC', () => {
      expect(iso(TimezoneUtil.getStartOfMonth(new Date('2026-10-31T23:30:00Z'), 'UTC'))).toBe(
        '2026-10-01T00:00:00.000Z',
      );
    });
  });

  describe('addDays', () => {
    it('moves by calendar days in the zone', () => {
      expect(iso(TimezoneUtil.addDays(new Date('2026-10-23T23:00:00Z'), -1))).toBe(
        '2026-10-22T23:00:00.000Z',
      );
    });

    it('keeps the wall-clock time across a DST change', () => {
      // Paris moves to summer time on 29 March 2026: midnight to midnight is 23 hours.
      expect(iso(TimezoneUtil.addDays(new Date('2026-03-28T23:00:00Z'), 1, 'Europe/Paris'))).toBe(
        '2026-03-29T22:00:00.000Z',
      );
    });
  });

  describe('getCalendarDay', () => {
    it.each([
      ['00:30 in Tunis', '2026-10-23T23:30:00.000Z', '2026-10-24'],
      ['23:30 in Tunis', '2026-10-23T22:30:00.000Z', '2026-10-23'],
      ['midnight in Tunis', '2026-10-23T23:00:00.000Z', '2026-10-24'],
    ])('%s', (_case, instant, expected) => {
      expect(TimezoneUtil.getCalendarDay(new Date(instant))).toBe(expected);
    });

    it('gives null for an invalid date rather than a guessed day', () => {
      expect(TimezoneUtil.getCalendarDay(new Date(Number.NaN))).toBeNull();
    });
  });

  /*
   * Jest pins every run to UTC (global-setup-tz.js), the zone production runs
   * in, and a test cannot move it: the sandbox's `process.env` is a copy, so
   * assigning TZ there changes nothing. A helper that read the host zone
   * (`setHours`, `DateTime.local()`) would pass every case above. So the same
   * calls run once more in a child Node process per zone, and must give the
   * same instants as in UTC.
   */
  describe('the host zone', () => {
    const helperPath = path.join(__dirname, '..', 'timezone.util.ts');
    const script = `
      const { TimezoneUtil: t } = require(${JSON.stringify(helperPath)});
      const at = s => new Date(s);
      process.stdout.write(JSON.stringify({
        hostHour: at('2026-10-23T23:30:00Z').getHours(),
        day: t.getStartOfDay(at('2026-10-23T23:30:00Z')).toISOString(),
        end: t.getEndOfDay(at('2026-10-23T23:30:00Z')).toISOString(),
        week: t.getStartOfWeek(at('2026-10-25T23:30:00Z')).toISOString(),
        month: t.getStartOfMonth(at('2026-10-31T23:30:00Z')).toISOString(),
        yesterday: t.addDays(at('2026-10-23T23:00:00Z'), -1).toISOString(),
        calendarDay: t.getCalendarDay(at('2026-10-23T23:30:00Z')),
        utcDay: t.getStartOfDay(at('2026-10-23T23:30:00Z'), 'UTC').toISOString(),
        utcMonth: t.getStartOfMonth(at('2026-10-31T23:30:00Z'), 'UTC').toISOString(),
      }));
    `;

    it.each([
      ['Africa/Tunis', 0],
      ['Asia/Tokyo', 8],
      ['America/Los_Angeles', 16],
    ])(
      'gives the same instants with the process in %s',
      (zone, hostHour) => {
        const output = execFileSync(
          process.execPath,
          ['-r', 'ts-node/register/transpile-only', '-e', script],
          { env: { ...process.env, TZ: zone }, encoding: 'utf8' },
        );

        expect(JSON.parse(output)).toEqual({
          // Proves the child really ran in that zone, so the rest means something.
          hostHour,
          day: '2026-10-23T23:00:00.000Z',
          end: '2026-10-24T22:59:59.999Z',
          week: '2026-10-25T23:00:00.000Z',
          month: '2026-10-31T23:00:00.000Z',
          yesterday: '2026-10-22T23:00:00.000Z',
          calendarDay: '2026-10-24',
          utcDay: '2026-10-23T00:00:00.000Z',
          utcMonth: '2026-10-01T00:00:00.000Z',
        });
      },
      30_000,
    );
  });
});
