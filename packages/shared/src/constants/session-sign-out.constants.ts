/**
 * The codes signing a device out refuses with (`POST /auth/terminate-session/:id`,
 * `POST /auth/sessions/end-others`, `POST /auth/logout-all`), and that the
 * web and mobile signed-in-devices sections act on: SESSION_NOT_FOUND reads
 * the list again (the device was already gone); the next two are a failed
 * re-authentication (OWASP ASVS 4.0.3 3.3.4), after which nothing was ended;
 * REAUTH_TEMPORARILY_LOCKED (429) is ten wrong passwords on the account in 15
 * minutes. A throttled request (429 TOO_MANY_REQUESTS) is mapped by status,
 * not here. Typing a client's code or `Record` over this list fails its
 * type-check when a code is added, removed or renamed here.
 */
export const SESSION_SIGN_OUT_ERROR_CODES = Object.freeze([
  'SESSION_NOT_FOUND',
  'CURRENT_PASSWORD_INCORRECT',
  'RECENT_SIGN_IN_REQUIRED',
  'REAUTH_TEMPORARILY_LOCKED',
] as const);

export type SessionSignOutErrorCode = (typeof SESSION_SIGN_OUT_ERROR_CODES)[number];

/** The device to sign out had already been signed out: the client reads its list again. */
export const SESSION_GONE_ERROR_CODE = 'SESSION_NOT_FOUND' satisfies SessionSignOutErrorCode;
