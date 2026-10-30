import { FSI, PDI } from '../graphemes';
import { centsOf, clockOf, dayLabelOf, isolate } from '../copy-format';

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
    expect(dayLabelOf(new Date('2026-10-30T10:00:00.000Z'), locale)).toMatch(label);
  });

  it('names the Arabic day with Latin digits, as Tunisia writes them', () => {
    const label = dayLabelOf(new Date('2026-10-30T10:00:00.000Z'), 'ar');
    expect(label).toContain('30');
    expect(label).not.toMatch(/[٠-٩]/);
  });

  it('takes the day in Tunis, not UTC: 23:30 UTC is already tomorrow', () => {
    expect(dayLabelOf(new Date('2026-10-29T23:30:00.000Z'), 'en')).toBe('30 Oct');
  });

  it.each([
    [7, 700],
    [12.25, 1225],
    [0.1 + 0.2, 30],
    [999.99, 99999],
  ])('counts %p in whole cents (%p)', (amount, cents) => {
    expect(centsOf(amount)).toBe(cents);
  });
});
