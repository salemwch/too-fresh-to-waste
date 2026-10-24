/**
 * Loyalty tiers, by `totalPoints`. One definition for `LoyaltyService` (which
 * sets `currentTier` on every credit) and for the data migrations that credit
 * points outside it, so a backfilled account lands in the tier the live path
 * would have put it in.
 *
 * Tiers give an earning multiplier, no discount.
 */
export const LOYALTY_TIERS = Object.freeze([
  { name: 'Bronze', minPoints: 0, multiplier: 1.0 },
  { name: 'Silver', minPoints: 400, multiplier: 1.2 },
  { name: 'Gold', minPoints: 1200, multiplier: 1.5 },
  { name: 'Platinum', minPoints: 2700, multiplier: 2.0 },
] as const);

export type LoyaltyTier = (typeof LOYALTY_TIERS)[number];

/** The highest tier `totalPoints` reaches; Bronze below every threshold. */
export function loyaltyTierFor(totalPoints: number): LoyaltyTier {
  let tier: LoyaltyTier = LOYALTY_TIERS[0];
  for (const candidate of LOYALTY_TIERS) {
    if (totalPoints >= candidate.minPoints) {
      tier = candidate;
    }
  }
  return tier;
}
