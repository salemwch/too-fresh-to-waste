/**
 * The codes closing one's own account (`DELETE /auth/me`) refuses with, and
 * that the web and mobile delete-account steps map to their own copy: a failed
 * re-authentication (OWASP ASVS 4.0.3 3.3.4; the account is not closed) and
 * REAUTH_TEMPORARILY_LOCKED (429, ten wrong passwords on the account in 15
 * minutes). A throttled request (429 TOO_MANY_REQUESTS) is mapped by status,
 * not here. Each app's `Record` over this list fails its type-check when a
 * code is added here without copy.
 */
export const ACCOUNT_DELETION_ERROR_CODES = Object.freeze([
  'CURRENT_PASSWORD_INCORRECT',
  'RECENT_SIGN_IN_REQUIRED',
  'REAUTH_TEMPORARILY_LOCKED',
] as const);

export type AccountDeletionErrorCode = (typeof ACCOUNT_DELETION_ERROR_CODES)[number];
