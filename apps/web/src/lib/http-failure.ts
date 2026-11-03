/**
 * What a failed API call says about itself, read from the thrown error
 * (an Axios error, or anything shaped like one).
 */

/** The HTTP status the server answered with, or `undefined` when no answer came. */
export function responseStatus(err: unknown): number | undefined {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

/** The route's throttle refused the call (429). */
export const isRateLimited = (err: unknown): boolean => responseStatus(err) === 429;

/**
 * The same call may well succeed if sent again: no answer at all (offline, a
 * timeout, a dropped connection), the server failing (5xx), or the throttle
 * (429). Anything else is the server's verdict on the request itself.
 */
export function isRetryableFailure(err: unknown): boolean {
  const status = responseStatus(err);
  return status === undefined || status === 429 || status >= 500;
}
