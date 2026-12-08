/**
 * Points for a referral, paid when the person invited joins (owner,
 * 2026-12-08): a friend whose account is confirmed pays the referrer and the
 * friend; a shop an admin approves pays the referrer (a merchant has no points
 * account). No limit per referrer. Paid by `ReferralSettlementService`.
 */
export const REFERRAL_POINTS = {
  friendReferrer: 50,
  friendJoiner: 50,
  shopReferrer: 50,
} as const;
