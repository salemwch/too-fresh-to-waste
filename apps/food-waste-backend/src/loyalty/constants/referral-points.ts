/**
 * Points for a referral (owner, 2026-12-09): a friend who completes their first
 * orders in time pays the referrer and the friend; a shop that completes its
 * first sales in time pays the referrer (a merchant has no points account). No
 * limit per referrer. Paid by `ReferralSettlementService`.
 */
export const REFERRAL_POINTS = {
  friendReferrer: 50,
  friendJoiner: 50,
  shopReferrer: 50,
} as const;

/**
 * What a referral must reach, and in how long (owner, 2026-12-09). Counted in
 * separate completed orders (picked up or delivered): one order of two bags is
 * one. A friend's month starts at sign-up, a shop's at its approval.
 */
export const REFERRAL_TARGET = {
  friendOrders: 2,
  shopSales: 5,
  windowDays: 30,
  /**
   * How long after the month ends an unmet referral stays PENDING before the
   * daily run expires it: an order placed inside the month can still complete
   * (pickup, delivery) after it.
   */
  expiryGraceDays: 2,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The end (exclusive) of a referral's month that starts at `start`. */
export const referralWindowEnd = (start: Date): Date =>
  new Date(start.getTime() + REFERRAL_TARGET.windowDays * DAY_MS);

/** Referrals whose month ended before this, unmet, are expired by the daily run. */
export const referralExpiryCutoff = (now: Date): Date =>
  new Date(now.getTime() - REFERRAL_TARGET.expiryGraceDays * DAY_MS);
