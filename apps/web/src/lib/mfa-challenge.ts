/**
 * The API's answer to a sign-in (password or Google) for an account with
 * two-step verification on: a challenge (`requiresMFA`, `mfaToken`) and no
 * session cookies. The session is issued only by `POST /auth/mfa/verify`,
 * once the code from the authenticator app (or a backup code) is checked.
 *
 * The challenge is short-lived, single-use and useless without the code, so
 * it is held in component state for that one request and never stored.
 *
 * Returns the challenge token, or `null` for a signed-in answer. A challenge
 * without a token cannot be completed and is not a session either, so it
 * throws rather than letting the page navigate as if signed in.
 */
export function mfaChallengeOf(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('requiresMFA' in data)) return null;
  if (data.requiresMFA !== true) return null;
  const token = 'mfaToken' in data ? data.mfaToken : undefined;
  if (typeof token !== 'string' || token === '') {
    throw new Error('Two-step verification challenge without a token');
  }
  return token;
}
