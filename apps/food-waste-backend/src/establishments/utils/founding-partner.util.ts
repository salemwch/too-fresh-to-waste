/**
 * Founding Partner: every store approved on or before 31 December 2026, Tunis
 * time (owner, 2026-09-05; `.claude/work/merchant-impact-social-proof.md`).
 * Exclusive: the first instant of 1 January 2027 in Tunis (UTC+1, no summer
 * time). Fixed, never a rank: a status that depended on other records would
 * move when they do.
 */
export const FOUNDING_PARTNER_CUTOFF = new Date('2027-01-01T00:00:00+01:00');

/** Whether an approval at `at` makes the store a Founding Partner. */
export function isFoundingPartnerApproval(at: Date): boolean {
  // NaN < cutoff is false: an unparseable date never qualifies.
  return at.getTime() < FOUNDING_PARTNER_CUTOFF.getTime();
}

/**
 * The date stored as `foundingPartnerAt` for a store approved before this
 * field existed: its approval (`verifiedAt`), else the day it signed up.
 * Null when that date is past the cutoff, or the store has neither.
 */
export function foundingPartnerDateFor(store: {
  verifiedAt?: Date | null | undefined;
  createdAt?: Date | null | undefined;
}): Date | null {
  const at = store.verifiedAt ?? store.createdAt ?? null;
  return at && isFoundingPartnerApproval(at) ? at : null;
}
