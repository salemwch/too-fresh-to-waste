/**
 * tunisCalendar - the day and the time of day at the shops, whatever zone the
 * phone is in. Jest runs in the machine's zone; every expectation here is the
 * Tunis reading, so a helper that slipped back to the phone's zone fails on
 * any machine not set to UTC+1 at the boundary cases.
 */

import { DAY_MS, addDays, tunisDay, tunisMsIntoDay } from '../tunisCalendar';

describe('tunisDay', () => {
  it.each([
    ['10:00 in Tunis', '2026-10-28T09:00:00.000Z', '2026-10-28'],
    ['the first millisecond of the Tunis day', '2026-10-27T23:00:00.000Z', '2026-10-28'],
    ['the last millisecond of the Tunis day', '2026-10-28T22:59:59.999Z', '2026-10-28'],
    ['23:30 UTC, already tomorrow in Tunis', '2026-10-28T23:30:00.000Z', '2026-10-29'],
    ['the Tunis new year', '2026-12-31T23:00:00.000Z', '2027-01-01'],
  ])('reads %s', (_case, iso, day) => {
    expect(tunisDay(new Date(iso))).toBe(day);
  });

  it('is null for an invalid date rather than a key that compares wrongly', () => {
    expect(tunisDay(new Date('garbage'))).toBeNull();
  });

  it('gives keys that sort in calendar order as plain strings', () => {
    const days = ['2026-12-31T12:00:00Z', '2026-02-01T12:00:00Z', '2027-01-01T12:00:00Z'].map(
      iso => tunisDay(new Date(iso)) ?? '',
    );
    expect([...days].sort()).toEqual(['2026-02-01', '2026-12-31', '2027-01-01']);
  });
});

describe('tunisMsIntoDay', () => {
  it.each([
    ['Tunis midnight', '2026-10-27T23:00:00.000Z', 0],
    ['10:00:00.250 in Tunis', '2026-10-28T09:00:00.250Z', 10 * 3_600_000 + 250],
    ['the last millisecond of the Tunis day', '2026-10-28T22:59:59.999Z', DAY_MS - 1],
  ])('reads %s', (_case, iso, ms) => {
    expect(tunisMsIntoDay(new Date(iso))).toBe(ms);
  });

  it('is null for an invalid date', () => {
    expect(tunisMsIntoDay(new Date(Number.NaN))).toBeNull();
  });
});

describe('addDays', () => {
  it.each([
    ['2026-10-28', 1, '2026-10-29'],
    ['2026-10-31', 1, '2026-11-01'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2026-03-01', -1, '2026-02-28'],
  ])('%s + %i is %s', (day, days, next) => {
    expect(addDays(day, days)).toBe(next);
  });

  it('hands back a malformed key unchanged rather than throwing', () => {
    expect(addDays('29/10/2026', 1)).toBe('29/10/2026');
  });
});
