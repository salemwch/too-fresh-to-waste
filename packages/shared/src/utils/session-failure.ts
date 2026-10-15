/**
 * What a failed session request means for the session, decided in one place
 * for every client.
 *
 * The backend's answers, pinned against a real server by
 * `apps/food-waste-backend/src/auth/__tests__/access-token-revocation.integration.spec.ts`
 * ("what the session's failures mean to a client"):
 *
 * | Request                         | Answer                         | Meaning        |
 * | ------------------------------- | ------------------------------ | -------------- |
 * | GET /auth/me, no or bad cookie  | 401                            | `session-over` |
 * | POST /auth/refresh, no cookie   | 400 `REFRESH_TOKEN_MISSING`    | `session-over` |
 * | POST /auth/refresh, bad cookie  | 400 `SESSION_EXPIRED`          | `session-over` |
 * | POST /auth/refresh, revoked     | 401 `SESSION_EXPIRED`          | `session-over` |
 * | POST /auth/refresh, not ACTIVE  | 403 `ACCOUNT_INACTIVE`         | `suspended`    |
 *
 * Everything else is `transient`: no answer at all (the server is down, the
 * network is gone), 5xx, 429, or any other code. A transient failure says
 * nothing about the session, so it must never end one: treating "could not
 * check" as "signed out" is what bounced a merchant between the dashboard and
 * the login page whenever the backend was down.
 */
export type SessionFailure = 'session-over' | 'suspended' | 'transient';

/** Codes a 400 may carry that mean the refresh can never succeed. */
const SESSION_OVER_CODES: ReadonlySet<string> = new Set([
  'SESSION_EXPIRED',
  'REFRESH_TOKEN_MISSING',
]);

/** Codes a 403 may carry that mean the account was disabled. */
const SUSPENDED_CODES: ReadonlySet<string> = new Set(['ACCOUNT_INACTIVE', 'ACCOUNT_SUSPENDED']);

/**
 * @param status The HTTP status, or undefined when no response arrived.
 * @param code The error body's stable `code` (see `readApiError`), if any.
 */
export function classifySessionFailure(
  status: number | undefined,
  code: string | undefined,
): SessionFailure {
  if (status === 401) return 'session-over';
  if (status === 400 && code !== undefined && SESSION_OVER_CODES.has(code)) return 'session-over';
  if (status === 403 && code !== undefined && SUSPENDED_CODES.has(code)) return 'suspended';
  return 'transient';
}
