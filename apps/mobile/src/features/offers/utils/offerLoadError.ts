/**
 * Why an offer did not load, and whether asking again can help.
 *
 * The server answering 404 or 410 means the offer is gone - sold out, ended
 * or removed - and no retry brings it back. 400 too: on `GET /offers/:id` it
 * is only ever `INVALID_ID` (a malformed id, e.g. from a broken link), which
 * no retry fixes either. Anything else (no reply, a timeout, a server error)
 * may pass, so it is retried and the user is offered "Retry" rather than told
 * the offer does not exist.
 */

const GONE_STATUSES: ReadonlySet<number> = new Set([400, 404, 410]);

/** How many times a load that may pass is asked again before it shows. */
const MAX_RETRIES = 2;

export function isOfferGone(error: unknown): boolean {
  const status = (error as { httpStatus?: unknown } | null)?.httpStatus;
  return typeof status === 'number' && GONE_STATUSES.has(status);
}

/** TanStack Query `retry`: never for a gone offer, twice for the rest. */
export function retryOfferLoad(failureCount: number, error: unknown): boolean {
  return !isOfferGone(error) && failureCount < MAX_RETRIES;
}
