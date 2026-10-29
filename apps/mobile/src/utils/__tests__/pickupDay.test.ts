/**
 * pickupDay - the day every label names: the offer card, the offer details
 * and checkout. It has to agree with the backend's split into Pickup Today and
 * Pickup Tomorrow (OffersService.getPickupTodayOffers /
 * getPickupTomorrowOffers), or a card in Pickup Tomorrow says "today" - which
 * it did on an OPPO CPH1937 on 2026-10-29 ("Pick up today : 00:00 - 15:00").
 */

import { pickupDateLabel, pickupDay, relativeDay } from '../pickupDay';

// The Tunis day of 2026-10-28T09:00Z (10:00 in Tunis, UTC+1 all year).
const TODAY = '2026-10-28';
const NOW = new Date('2026-10-28T09:00:00.000Z');
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();

// The backend's day bounds for TODAY, in Tunis time (TimezoneUtil.getEndOfDay).
const TODAY_START = '2026-10-27T23:00:00.000Z';
const TODAY_END = '2026-10-28T22:59:59.999Z';
const TOMORROW_END = '2026-10-29T22:59:59.999Z';
const ms = (iso: string, delta: number): string => new Date(Date.parse(iso) + delta).toISOString();

describe('pickupDay', () => {
  it.each([
    ['opens later today', at(120), at(300)],
    ['is open now', at(-60), at(240)],
    ['opened yesterday and is still open', at(-24 * 60), at(60)],
    ['closed earlier today (an expired favourite)', at(-300), at(-60)],
    ['opens at the last millisecond of the Tunis day', TODAY_END, ms(TODAY_END, 3_600_000)],
    ['ends at the first millisecond of the Tunis day', ms(TODAY_START, -3_600_000), TODAY_START],
  ])('is today when the window %s', (_case, from, until) => {
    expect(pickupDay(from, until, TODAY)).toEqual({ kind: 'today' });
  });

  it.each([
    // The backend's Pickup Tomorrow: availableFrom in (todayEnd, tomorrowEnd].
    ['just after today ends', ms(TODAY_END, 1)],
    ['tomorrow afternoon', '2026-10-29T15:00:00.000Z'],
    ['at the last millisecond of tomorrow', TOMORROW_END],
  ])('is tomorrow when the window opens %s', (_case, from) => {
    expect(pickupDay(from, ms(from, 3_600_000), TODAY)).toEqual({ kind: 'tomorrow' });
  });

  it('turns the same window from tomorrow to today when the day moves on', () => {
    const from = '2026-10-29T09:00:00.000Z';
    const until = '2026-10-29T14:00:00.000Z';

    expect(pickupDay(from, until, TODAY)).toEqual({ kind: 'tomorrow' });
    expect(pickupDay(from, until, '2026-10-29')).toEqual({ kind: 'today' });
    expect(pickupDay(from, until, '2026-10-30')).toEqual({ kind: 'date', date: new Date(until) });
  });

  it('uses the Tunis day, not UTC: 23:30 UTC is already tomorrow in Tunis', () => {
    expect(pickupDay('2026-10-28T23:30:00.000Z', '2026-10-29T03:00:00.000Z', TODAY)).toEqual({
      kind: 'tomorrow',
    });
  });

  it('is a date for a window that opens after tomorrow (offers can be scheduled any day ahead)', () => {
    const from = ms(TOMORROW_END, 1);
    expect(pickupDay(from, ms(from, 3_600_000), TODAY)).toEqual({
      kind: 'date',
      date: new Date(from),
    });
  });

  it('is the day it ended for a window that closed before today', () => {
    const until = '2026-10-26T15:00:00.000Z';
    expect(pickupDay('2026-10-26T10:00:00.000Z', until, TODAY)).toEqual({
      kind: 'date',
      date: new Date(until),
    });
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['unparseable', 'garbage'],
  ])('reads a %s start as today rather than throwing', (_case, from) => {
    expect(pickupDay(from, at(60), TODAY)).toEqual({ kind: 'today' });
  });

  it.each([
    ['unparseable', 'garbage'],
    ['missing', undefined],
  ])('reads a window that has opened with an %s end as today', (_case, until) => {
    expect(pickupDay(at(-60), until, TODAY)).toEqual({ kind: 'today' });
  });
});

describe('relativeDay', () => {
  it.each([
    ['today', '2026-10-28T09:00:00.000Z', TODAY, 'today'],
    ['tomorrow', '2026-10-29T17:00:00.000Z', TODAY, 'tomorrow'],
    ['tomorrow across a month end', '2026-11-01T10:00:00.000Z', '2026-10-31', 'tomorrow'],
    ['tomorrow across a year end', '2027-01-01T10:00:00.000Z', '2026-12-31', 'tomorrow'],
    ['tomorrow in Tunis while still today in UTC', '2026-10-28T23:30:00.000Z', TODAY, 'tomorrow'],
    ['yesterday', '2026-10-27T10:00:00.000Z', TODAY, 'date'],
    ['the day after tomorrow', '2026-10-30T10:00:00.000Z', TODAY, 'date'],
  ])('is %s', (_case, iso, today, kind) => {
    expect(relativeDay(new Date(iso), today).kind).toBe(kind);
  });

  it('carries the instant for a date, for the label to print', () => {
    const instant = new Date('2026-10-27T10:00:00.000Z');
    expect(relativeDay(instant, TODAY)).toEqual({ kind: 'date', date: instant });
  });
});

describe('pickupDateLabel', () => {
  it('names the Tunis day, not the UTC one', () => {
    // 30 Oct 23:30 UTC is 31 Oct 00:30 in Tunis.
    const label = pickupDateLabel(new Date('2026-10-30T23:30:00.000Z'), 'fr', TODAY);

    expect(label).toContain('31');
    expect(label).not.toContain('30');
  });

  it("falls back to the app's fallback language for a tag Intl rejects, rather than throwing", () => {
    const label = pickupDateLabel(new Date('2026-10-31T10:00:00.000Z'), 'not a language!', TODAY);

    expect(label).toContain('31');
  });

  it("leaves out this year's year", () => {
    expect(pickupDateLabel(new Date('2026-08-15T10:00:00.000Z'), 'en', TODAY)).not.toMatch(/2026/u);
  });

  it.each([
    ['last year', '2025-08-15T10:00:00.000Z', /2025/u],
    ['next year', '2027-01-10T10:00:00.000Z', /2027/u],
    // 31 Dec 23:30 UTC is already 1 Jan in Tunis: the Tunis year decides.
    ['the Tunis new year', '2026-12-31T23:30:00.000Z', /2027/u],
  ])('prints the year of a date in %s', (_case, iso, year) => {
    expect(pickupDateLabel(new Date(iso), 'en', TODAY)).toMatch(year);
  });
});
