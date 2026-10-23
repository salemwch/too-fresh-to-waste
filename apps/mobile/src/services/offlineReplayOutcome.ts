/**
 * What the offline queue does with a write whose replay failed.
 *
 * Read from what services/apiClient rejects with: categorizeError's plain
 * object for a request that got no reply or a 5xx, the raw AxiosError for every
 * other status (utils/errorChain finds the status and code in either).
 *
 *   retry      no reply (no connection, a timeout, the server unreachable), a
 *              5xx, 408, 429, or 401; also anything with no HTTP status (an
 *              error thrown in the app, a reply that was not the API's
 *              envelope). Kept, sent again on the next flush.
 *   delivered  a 4xx whose code says the write is already in (a review answered
 *              REVIEW_ALREADY_EXISTS after its first reply was lost). Removed.
 *   refused    any other 4xx: the server will never take it. Removed, reported,
 *              and the user is told.
 *
 * 401 is kept although it is a 4xx: it says the session failed, not the write.
 * apiClient has already tried a refresh; if the session is gone the app signs
 * out, and the item waits for its account to sign in again (the queue is
 * owner-scoped). Dropping it would discard what the user did over a token.
 */

import { apiErrorCodeOf, httpStatusOf } from '@/utils/errorChain';

export type ReplayOutcome = 'retry' | 'delivered' | 'refused';

/** 4xx answers about the moment or the session, not the write. */
const RETRY_LATER: ReadonlySet<number> = new Set([401, 408, 429]);

/**
 * @param alreadyDone the backend codes that mean this operation's write is
 *   already in (declared per operation at registration).
 */
export function replayOutcome(error: unknown, alreadyDone: readonly string[]): ReplayOutcome {
  const status = httpStatusOf(error);
  if (status === undefined || status < 400 || status >= 500 || RETRY_LATER.has(status)) {
    return 'retry';
  }
  const code = apiErrorCodeOf(error);
  if (code !== undefined && alreadyDone.includes(code)) return 'delivered';
  return 'refused';
}
