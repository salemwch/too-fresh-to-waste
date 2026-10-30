import { FSI, PDI } from '../graphemes';
import { centsOf, clockOf, dayLabelOf, isolate } from '../copy-format';

/** 11:00 in Tunis, 29 Oct 2026. */
const NOW = new Date('2026-10-29T10:00:00.000Z');

describe('copy formats', () => {
  it('wraps a value in a first-strong isolate', () => {
    expect(isolate('7.00 TND')).toBe(`${FSI}7.00 TND${PDI}`);
  });

  it.each([
    ['2026-10-29T21:59:00.000Z', '22:59'],
    ['2026-10-29T22:59:00.000Z', '23:59'],
    ['2026-10-29T23:00:00.000Z', '00:00'],
    ['2026-07-01T07:05:00.000Z', '08:05'],
  ])('prints %s as %s on the Tunis clock, all year', (iso, clock) => {
    expect(clockOf(new Date(iso))).toBe(clock);
  });

  it.each([
    ['en', /^30 Oct$/],
    ['fr', /^30 oct\.$/],
  ] as const)('names the Tunis day in %s', (locale, label) => {
    expect(dayLabelOf(new Date('2026-10-30T10:00:00.000Z'), locale, NOW)).toMatch(label);
  });

  it('names the Arabic day with Latin digits, as Tunisia writes them', () => {
    const label = dayLabelOf(new Date('2026-10-30T10:00:00.000Z'), 'ar', NOW);
    expect(label).toContain('30');
    expect(label).not.toMatch(/[٠-٩]/);
  });

  it('takes the day in Tunis, not UTC: 23:30 UTC is already tomorrow', () => {
    expect(dayLabelOf(new Date('2026-10-29T23:30:00.000Z'), 'en', NOW)).toBe('30 Oct');
  });

  it.each([
    ['30 days ahead, this year: no year', '2026-11-28T10:00:00.000Z', NOW, '28 Nov'],
    ['more than 30 days ahead: the year', '2026-11-28T10:00:01.000Z', NOW, '28 Nov 2026'],
    ['two months ahead: the year', '2026-12-30T10:00:00.000Z', NOW, '30 Dec 2026'],
    [
      'next year, a week ahead: the year',
      '2027-01-03T10:00:00.000Z',
      new Date('2026-12-27T10:00:00.000Z'),
      '3 Jan 2027',
    ],
    [
      'next year on the Tunis calendar only (23:30 UTC on 31 Dec): the year',
      '2026-12-31T23:30:00.000Z',
      new Date('2026-12-30T10:00:00.000Z'),
      '1 Jan 2027',
    ],
    [
      'now is already next year in Tunis (23:30 UTC on 31 Dec): a day that year, no year',
      '2027-01-05T10:00:00.000Z',
      new Date('2026-12-31T23:30:00.000Z'),
      '5 Jan',
    ],
    [
      'an earlier year: the year',
      '2025-12-31T10:00:00.000Z',
      new Date('2026-01-02T10:00:00.000Z'),
      '31 Dec 2025',
    ],
  ])('%s', (_label, iso, now, label) => {
    expect(dayLabelOf(new Date(iso), 'en', now)).toBe(label);
  });

  it.each(['fr', 'ar'] as const)('prints the year in %s too', locale => {
    expect(dayLabelOf(new Date('2027-01-03T10:00:00.000Z'), locale, NOW)).toContain('2027');
  });

  it.each([
    [7, 700],
    [12.25, 1225],
    [0.1 + 0.2, 30],
    [999.99, 99999],
    // As formatOfferPrice prints it (toFixed): 1.115 prints "1.11", not "1.12".
    [1.115, 111],
    [2.675, 267],
    [0.125, 13],
  ])('counts %p in whole cents as it prints (%p)', (amount, cents) => {
    expect(centsOf(amount)).toBe(cents);
  });
});
