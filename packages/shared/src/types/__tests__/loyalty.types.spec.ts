import { compareTiers, getNextTier, type TierName } from '../loyalty.types';

/**
 * Tier ordering helpers. Not imported by any app yet; tested so that whoever
 * adopts them inherits a pinned order rather than an assumed one.
 */

const ORDER: readonly TierName[] = ['Bronze', 'Silver', 'Gold', 'Platinum'];

describe('getNextTier', () => {
  it.each([
    ['Bronze', 'Silver'],
    ['Silver', 'Gold'],
    ['Gold', 'Platinum'],
  ] as const)('%s is followed by %s', (current, next) => {
    expect(getNextTier(current)).toBe(next);
  });

  it('has nothing after Platinum, the top tier', () => {
    expect(getNextTier('Platinum')).toBeUndefined();
  });

  it('returns Bronze for an unknown tier name', () => {
    // Current behaviour: indexOf gives -1, so tiers[0] is returned. A tier
    // value from a newer backend would be told its "next" tier is Bronze.
    expect(getNextTier('Diamond' as TierName)).toBe('Bronze');
  });
});

describe('compareTiers', () => {
  const pairs = ORDER.flatMap((a, i) => ORDER.map((b, j) => [a, b, Math.sign(i - j)] as const));

  it.each(pairs)('compareTiers(%s, %s) is %p', (a, b, expected) => {
    expect(compareTiers(a, b)).toBe(expected);
  });

  it('is antisymmetric across every pair', () => {
    for (const [a, b] of pairs) {
      expect(compareTiers(a, b) + compareTiers(b, a)).toBe(0);
    }
  });

  it('returns NaN for an unknown tier, which compares as neither lower nor higher', () => {
    // Current behaviour: TIER_ORDER lookup is undefined, so the sign is NaN.
    expect(compareTiers('Diamond' as TierName, 'Bronze')).toBeNaN();
  });
});
