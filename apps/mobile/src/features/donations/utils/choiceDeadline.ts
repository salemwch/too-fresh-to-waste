const HOUR_MS = 60 * 60 * 1000;

/**
 * Whole hours left before the waiting gifts are given their goal by the
 * sequence rule (`earliestDeadline` from `GET /donations/me/pending`),
 * rounded up so the last minutes still read "1 h".
 *
 * - null: no deadline (nothing waits) or one that does not parse, so the
 *   caller says nothing about time rather than "NaN h";
 * - 0: the deadline has passed and the 5-minute sweep has not run yet; the
 *   choice still works until it does.
 */
export function hoursLeft(deadline: string | null, now: number): number | null {
  if (deadline === null) return null;
  const at = Date.parse(deadline);
  if (Number.isNaN(at)) return null;
  const left = at - now;
  return left <= 0 ? 0 : Math.ceil(left / HOUR_MS);
}
