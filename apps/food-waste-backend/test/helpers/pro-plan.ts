/**
 * The subscription fields of an establishment on a Pro plan in force, as the
 * Konnect webhook and the admin "mark as paid" leave it: the Pro tier on a paid
 * period that has not ended. `ProSubscriptionGuard` reads all three; the tier
 * alone no longer lets anyone in. Spread it into a seeded establishment.
 */
export const LIVE_PRO_PLAN = Object.freeze({
  subscriptionTier: 'pro',
  subscriptionStatus: 'paid',
  subscriptionExpiresAt: new Date('2099-01-01T00:00:00.000Z'),
});
