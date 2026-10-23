import { TIER_CONFIG, toLoyaltyTier } from '../loyalty';

describe('toLoyaltyTier', () => {
  it.each([
    ['Silver', 'Silver'],
    ['silver', 'Silver'],
    [' GOLD ', 'Gold'],
    ['platinum', 'Platinum'],
  ])('reads %j as %s, a tier the page has colours and thresholds for', (raw, tier) => {
    const result = toLoyaltyTier(raw);
    expect(result).toBe(tier);
    expect(result !== null && TIER_CONFIG[result].threshold).toEqual(expect.any(Number));
  });

  it.each([['Diamond'], [''], [null], [undefined], [3]])(
    'reads %j as no known tier, so the page leaves the tier card out rather than crash',
    raw => {
      expect(toLoyaltyTier(raw)).toBeNull();
    },
  );
});
