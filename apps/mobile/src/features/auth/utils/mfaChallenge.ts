import type { LoginResponse } from '../types';

/**
 * A sign-in answer that asks for the two-step code instead of granting a
 * session: password login and Google sign-in both answer an account with TOTP
 * on this way (owner decision 2026-11-09 for Google). It carries no `tokens`,
 * only an opaque single-use `mfaToken` for POST /auth/mfa/verify, which nothing
 * on the client may decode.
 *
 * A `requiresMFA` answer without a usable token is not a challenge: the caller
 * must fail closed rather than read the missing `tokens`.
 */
export type MfaChallenge = LoginResponse & {
  readonly requiresMFA: true;
  readonly mfaToken: string;
};

export function isMfaChallenge(
  response: Pick<LoginResponse, 'requiresMFA' | 'mfaToken'>,
): response is MfaChallenge {
  return (
    response.requiresMFA === true &&
    typeof response.mfaToken === 'string' &&
    response.mfaToken.trim() !== ''
  );
}
