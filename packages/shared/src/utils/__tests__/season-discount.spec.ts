import {
  DEFAULT_SEASON_DISCOUNT_PERCENT,
  DEFAULT_SEASON_MINIMUM_BAGS,
  MIN_BAGS_FOR_DISCOUNT,
  isSeasonDiscountPercent,
  resolveSeasonDiscountPercent,
} from '../season-discount';

/**
 * The percent the apps print on the season discount. Every app screen reads it
 * through `resolveSeasonDiscountPercent`, so a value this lets through is a
 * value printed in front of a user.
 */
describe('resolveSeasonDiscountPercent', () => {
  it('is 10 with nothing to read: an API older than the field', () => {
    expect(DEFAULT_SEASON_DISCOUNT_PERCENT).toBe(10);
    expect(resolveSeasonDiscountPercent()).toBe(10);
    expect(resolveSeasonDiscountPercent(undefined)).toBe(10);
    expect(resolveSeasonDiscountPercent(null, undefined)).toBe(10);
  });

  it('reads the season percent the admin set', () => {
    expect(resolveSeasonDiscountPercent(15)).toBe(15);
  });

  it('prefers the first valid source: the claim over its season', () => {
    expect(resolveSeasonDiscountPercent(15, 20)).toBe(15);
    expect(resolveSeasonDiscountPercent(undefined, 20)).toBe(20);
  });

  it.each([10, 100])('accepts the boundary %i', percent => {
    expect(resolveSeasonDiscountPercent(percent)).toBe(percent);
  });

  it.each([
    ['zero', 0],
    ['below the 10% floor', 9],
    ['negative', -5],
    ['over 100', 101],
    ['a fraction', 12.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a numeric string', '15'],
    ['an object', { value: 15 }],
  ])('skips %s and falls back', (_label, bad) => {
    expect(isSeasonDiscountPercent(bad)).toBe(false);
    expect(resolveSeasonDiscountPercent(bad)).toBe(10);
    expect(resolveSeasonDiscountPercent(bad, 20)).toBe(20);
  });
});

/**
 * The two bag bars (owner, 2026-10-26): one bag for the discount, the
 * season's `minimumBags` (18 unless the admin sets another) for the grand
 * prize and the vote. The server stores 18 on a season created without one,
 * and the admin form starts from it, both by importing this constant.
 */
describe('season bag bars', () => {
  it('asks one bag for the discount and 18 that season for the grand prize', () => {
    expect(MIN_BAGS_FOR_DISCOUNT).toBe(1);
    expect(DEFAULT_SEASON_MINIMUM_BAGS).toBe(18);
  });
});
