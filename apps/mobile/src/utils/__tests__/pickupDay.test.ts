/**
 * pickupDay - the day every label names: the offer card, the offer details
 * and checkout. It has to agree with the backend's split into Pickup Today and
 * Pickup Tomorrow (OffersService.getPickupTodayOffers /
 * getPickupTomorrowOffers), or a card in Pickup Tomorrow says "today" - which
 * it did on an OPPO CPH1937 on 2026-10-29 ("Pick up today : 00:00 - 15:00").
 */

import { pickupDateLabel, pickupDay } from '../pickupDay';

// 10:00 in Tunis (UTC+1 all year), so today and tomorrow are unambiguous.
const NOW = new Date('2026-10-28T09:00:00.000Z');
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();

// The backend's day bounds for NOW, in Tunis time (TimezoneUtil.getEndOfDay).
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
  ])('is today when the window %s', (_case, from, until) => {
    expect(pickupDay(from, until, NOW)).toEqual({ kind: 'today' });
  });

  it.each([
    // The backend's Pickup Tomorrow: availableFrom in (todayEnd, tomorrowEnd].
    ['just after today ends', ms(TODAY_END, 1)],
    ['tomorrow afternoon', '2026-10-29T15:00:00.000Z'],
    ['at the last millisecond of tomorrow', TOMORROW_END],
  ])('is tomorrow when the window opens %s', (_case, from) => {
    expect(pickupDay(from, ms(from, 3_600_000), NOW)).toEqual({ kind: 'tomorrow' });
  });

  it('uses the Tunis day, not UTC: 23:30 UTC is already tomorrow in Tunis', () => {
    expect(pickupDay('2026-10-28T23:30:00.000Z', '2026-10-29T03:00:00.000Z', NOW)).toEqual({
      kind: 'tomorrow',
    });
  });

  it('is a date for a window that opens after tomorrow (offers can be scheduled any day ahead)', () => {
    const from = ms(TOMORROW_END, 1);
    expect(pickupDay(from, ms(from, 3_600_000), NOW)).toEqual({
      kind: 'date',
      date: new Date(from),
    });
  });

  it('is the day it ended for a window that closed before today', () => {
    const until = '2026-10-26T15:00:00.000Z';
    expect(pickupDay('2026-10-26T10:00:00.000Z', until, NOW)).toEqual({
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
    expect(pickupDay(from, at(60), NOW)).toEqual({ kind: 'today' });
  });

  it('reads an open window with an unparseable end as open now', () => {
    expect(pickupDay(at(-60), 'garbage', NOW)).toEqual({ kind: 'today' });
  });

  it('defaults to the current time', () => {
    expect(pickupDay(new Date().toISOString(), undefined)).toEqual({ kind: 'today' });
  });
});

describe('pickupDateLabel', () => {
  it('names the Tunis day, not the UTC one', () => {
    // 30 Oct 23:30 UTC is 31 Oct 00:30 in Tunis.
    const label = pickupDateLabel(new Date('2026-10-30T23:30:00.000Z'), 'fr');

    expect(label).toContain('31');
    expect(label).not.toContain('30');
  });
});
