/**
 * Canonical default token lifetimes.
 *
 * Single source of truth, imported by both the place that ENFORCES these
 * values (`env.validation.ts`, as its Joi defaults) and the place that
 * REPORTS them (`CookieSecurityUtil.getSecurityConfig`).
 *
 * That split is the reason this module exists. The diagnostics used to carry
 * its own copy of the numbers and reported `refreshToken: '365 days'` long
 * after the real default moved to 30 days — the very change made because a
 * 365-day refresh token is a year-long account-takeover window on a bearer
 * credential. A security-reporting surface asserting a lifetime the system
 * does not use is worse than reporting nothing, because it is trusted.
 *
 * Deliberately free of any Joi import so the cookie utility does not drag the
 * validation schema into its module graph.
 */

/** Access token lifetime. Short by design; refresh handles longevity. */
export const JWT_EXPIRES_IN_DEFAULT = '15m';

/** Standard refresh lifetime. Matches the cookie maxAge in auth.controller.ts. */
export const JWT_REFRESH_EXPIRES_IN_DEFAULT = '30d';

/** "Remember me" refresh lifetime. Longer by design - the user opted in. */
export const JWT_REFRESH_REMEMBER_ME_EXPIRES_IN_DEFAULT = '365d';

/** What a token whose configured lifetime does not parse is signed with. */
export const UNPARSEABLE_LIFETIME_SECONDS = 900;

const MULTIPLIERS = { s: 1, m: 60, h: 3_600, d: 86_400 } as const;

/**
 * Seconds in a lifetime written `<integer><s|m|h|d>` (`15m`, `30d`), or null
 * for anything else. TokenService signs every token with exactly this number
 * (falling back to UNPARSEABLE_LIFETIME_SECONDS), so code that has to outlive
 * a token it never sees, such as the ended-session list, must read the same
 * number rather than parse the setting its own way.
 */
export function parseTokenLifetimeSeconds(value: string): number | null {
  const match = /^(\d+)([smhd])$/.exec(value);
  if (match === null) {
    return null;
  }
  const [, amount = '', unit = ''] = match;
  return Number.parseInt(amount, 10) * MULTIPLIERS[unit as keyof typeof MULTIPLIERS];
}
