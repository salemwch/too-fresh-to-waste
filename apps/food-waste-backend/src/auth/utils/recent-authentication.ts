import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { appError } from '../../common/errors';

import { verifyUserPassword } from './password-hash';

/**
 * How recent a sign-in must be for an account without a password to pass
 * re-authentication: the sign-in time its session's refresh token carries
 * (authTime) is less than ten minutes ago.
 */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

/** What re-authentication reads of the account: whether it has a password, and its hash. */
export interface ReauthAccount {
  password?: string | null | undefined;
}

/** Whether the account re-authenticates with its password (it has one), not a recent sign-in. */
export function hasPassword(
  account: ReauthAccount,
): account is ReauthAccount & { password: string } {
  return typeof account.password === 'string' && account.password !== '';
}

/** Where a session's sign-in time is read (TokenService.sessionAuthTime). */
export interface SessionSignInTimes {
  sessionAuthTime(userId: string, familyId: string): Promise<Date | null>;
}

/**
 * Re-authentication before a sensitive change (OWASP ASVS 4.0.3 2.5 and
 * 3.3.4): two-step setup, signing another device out, signing every other
 * device out or every device out, closing the account. The one rule all of
 * them use, through ReauthenticationService, which adds the per-account limit
 * on wrong passwords.
 *
 * - An account with a password sends it: 400 CURRENT_PASSWORD_INCORRECT when
 *   it is missing or does not match.
 * - An account without one (Google, Facebook, Apple) needs the session the
 *   access token names to have signed in less than ten minutes ago, by the
 *   sign-in time its refresh token carries (copied through every refresh, so
 *   a refresh does not make it younger; a token without one is not recent):
 *   403 RECENT_SIGN_IN_REQUIRED otherwise. A password sent for such an
 *   account is ignored.
 *
 * Writes nothing: a caller that throws here has changed nothing yet.
 */
export async function assertRecentAuthentication(
  account: ReauthAccount,
  signInTimes: SessionSignInTimes,
  userId: string,
  sessionId: string | undefined,
  currentPassword: string | undefined,
): Promise<void> {
  if (hasPassword(account)) {
    const matches =
      currentPassword !== undefined &&
      (await verifyUserPassword(account.password, currentPassword));
    if (!matches) {
      throw new BadRequestException(appError('CURRENT_PASSWORD_INCORRECT'));
    }
    return;
  }
  const signedInAt =
    sessionId !== undefined ? await signInTimes.sessionAuthTime(userId, sessionId) : null;
  if (signedInAt === null || Date.now() - signedInAt.getTime() >= RECENT_SIGN_IN_MS) {
    throw new ForbiddenException(appError('RECENT_SIGN_IN_REQUIRED'));
  }
}
