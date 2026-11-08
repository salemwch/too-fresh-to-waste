import type * as Clock from '@/lib/tunis-clock';

/**
 * The Tunis clock's cases, as one table run twice: in the Jest process (pinned
 * to UTC by `global-setup-tz.js`) and in child Node processes started under
 * other zones (`tunis-clock.test.ts`). Nothing here may import a value, only
 * types: the child runs this file transpiled on its own.
 *
 * Tunisia is UTC+1 all year, so an instant written in UTC below sits one hour
 * earlier than the Tunisia wall time its case names.
 */

type ClockModule = typeof Clock;

export interface ClockCase {
  name: string;
  run: (clock: ClockModule) => unknown;
  expected: unknown;
}

const at = (iso: string): Date => new Date(iso);

export const CLOCK_CASES: readonly ClockCase[] = [
  {
    name: 'Tunisia 23:59 is still today, at minute 1439',
    run: c => c.tunisNow(at('2026-01-15T22:59:00Z')),
    expected: { day: '2026-01-15', minutes: 1439 },
  },
  {
    name: 'Tunisia 00:00 is the next day, at minute 0',
    run: c => c.tunisNow(at('2026-01-15T23:00:00Z')),
    expected: { day: '2026-01-16', minutes: 0 },
  },
  {
    name: '23:30Z is 00:30 the next day in Tunisia',
    run: c => c.tunisNow(at('2026-01-15T23:30:00Z')),
    expected: { day: '2026-01-16', minutes: 30 },
  },
  {
    name: '23:30Z in summer is 00:30 the next day too (no daylight saving)',
    run: c => c.tunisNow(at('2026-07-31T23:30:00Z')),
    expected: { day: '2026-08-01', minutes: 30 },
  },
  {
    name: 'today at 00:30 Tunisia is the Tunisia day, not the UTC one',
    run: c => c.tunisWallTime('today', '12:00', false, at('2026-01-15T23:30:00Z')),
    expected: '2026-01-16T12:00:00',
  },
  {
    name: 'New York still on the previous day: today is the Tunisia day',
    // 03:00Z: 22:00 on the 15th in New York, 04:00 on the 16th in Tunis.
    run: c => [
      c.tunisNow(at('2026-01-16T03:00:00Z')),
      c.tunisWallTime('today', '12:00', false, at('2026-01-16T03:00:00Z')),
    ],
    expected: [{ day: '2026-01-16', minutes: 240 }, '2026-01-16T12:00:00'],
  },
  {
    name: 'Tokyo already on the next day: today is the Tunisia day',
    // 16:00Z: 01:00 on the 16th in Tokyo, 17:00 on the 15th in Tunis.
    run: c => c.tunisWallTime('today', '21:00', false, at('2026-01-15T16:00:00Z')),
    expected: '2026-01-15T21:00:00',
  },
  {
    name: 'a 22:00 to 00:00 window closes at midnight the next day',
    run: c => [
      c.tunisWallTime('today', '22:00', false, at('2026-03-10T20:00:00Z')),
      c.tunisWallTime('today', '00:00', true, at('2026-03-10T20:00:00Z')),
    ],
    expected: ['2026-03-10T22:00:00', '2026-03-11T00:00:00'],
  },
  {
    name: 'tomorrow rolls over the end of a month',
    run: c => [
      c.tunisWallTime('tomorrow', '09:30', false, at('2026-01-31T22:30:00Z')),
      c.tunisWallTime('tomorrow', '00:00', true, at('2026-01-31T22:30:00Z')),
    ],
    expected: ['2026-02-01T09:30:00', '2026-02-02T00:00:00'],
  },
  {
    name: 'midnight on the 31st of December closes on the 1st of January',
    run: c => c.tunisWallTime('today', '00:00', true, at('2026-12-31T22:00:00Z')),
    expected: '2027-01-01T00:00:00',
  },
  {
    name: 'the new year starts at 23:00Z in Tunisia',
    run: c => c.tunisNow(at('2026-12-31T23:30:00Z')),
    expected: { day: '2027-01-01', minutes: 30 },
  },
  {
    name: 'calendar days add across a leap day and a year',
    run: c => [c.addDays('2028-02-28', 1), c.addDays('2027-01-01', -1), c.addDays('bad', 1)],
    expected: ['2028-02-29', '2026-12-31', 'bad'],
  },
  {
    name: 'the wall time of an instant is its Tunisia date and time',
    run: c => [
      c.tunisWallTimeOf('2026-01-15T23:30:00.000Z'),
      c.tunisWallTimeOf(at('2026-03-10T20:00:00Z')),
      c.tunisWallTimeOf('2026-12-31T23:00:00.000Z'),
    ],
    expected: ['2026-01-16T00:30:00', '2026-03-10T21:00:00', '2027-01-01T00:00:00'],
  },
  {
    name: 'an instant sent as a Tunisia wall time reads back as the same wall time',
    // 2026-03-11T00:00 in Tunis is 2026-03-10T23:00Z.
    run: c => c.tunisWallTimeOf('2026-03-10T23:00:00.000Z'),
    expected: '2026-03-11T00:00:00',
  },
  {
    name: 'a missing or unparseable instant has no wall time',
    run: c => [
      c.tunisWallTimeOf(null),
      c.tunisWallTimeOf(undefined),
      c.tunisWallTimeOf(''),
      c.tunisWallTimeOf('not a date'),
    ],
    expected: [null, null, null, null],
  },
  {
    name: 'a minute of the day reads as HH:MM',
    run: c => [c.clockTime(0), c.clockTime(30), c.clockTime(1439), c.clockTime(1440)],
    expected: ['00:00', '00:30', '23:59', '00:00'],
  },
];

/** Every case's result, by name: what the child process sends back. */
export function runCases(clock: ClockModule): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of CLOCK_CASES) out[c.name] = c.run(clock);
  return out;
}
