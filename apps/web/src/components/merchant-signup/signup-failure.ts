import { readApiError } from '@foodwaste/shared';

/**
 * Where a refused merchant sign-up (`POST /auth/register` or
 * `POST /auth/google/merchant-signup`) is shown, and whether the Google
 * credential can be sent again.
 *
 * The API answers in the page's language with a stable code, so the code picks
 * the place and the message is shown as written. A 5xx, or a body with no code
 * (a proxy page, no network), gives `message: null` and the page shows its own
 * sentence: outside production a 5xx message is the raw exception text.
 *
 * - `phone` / `business`: the input was refused before the Google nonce was
 *   used, so the same credential goes with the corrected form.
 * - `reauth`: the credential is spent or expired; a fresh one is needed.
 * - `account`: the Google account or the email already has an account.
 * - `use-email`: Google cannot be used for this sign-up; the email path can.
 * - `paused`: sign-up is switched off since the page loaded.
 */
export type SignupFailure =
  | { kind: 'phone'; message: string | null }
  | { kind: 'business'; message: string | null }
  | { kind: 'reauth' }
  | { kind: 'account'; message: string | null }
  | { kind: 'use-email'; message: string | null; switchesChanged: boolean }
  | { kind: 'paused'; message: string | null }
  | { kind: 'other'; message: string | null };

export function signupFailure(error: unknown): SignupFailure {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  const status = response?.status ?? 0;
  const info = readApiError(response?.data);
  const message = !info.code || status >= 500 ? null : (info.message ?? null);

  switch (info.code) {
    case 'INVALID_PHONE':
    case 'PHONE_ALREADY_REGISTERED':
      return { kind: 'phone', message };
    case 'LOCATION_ALREADY_REGISTERED':
      return { kind: 'business', message };
    case 'GOOGLE_TOKEN_INVALID':
      return { kind: 'reauth' };
    case 'GOOGLE_ACCOUNT_EXISTS':
    case 'EMAIL_ALREADY_REGISTERED':
    case 'USER_ALREADY_EXISTS':
      return { kind: 'account', message };
    case 'GOOGLE_SIGN_IN_UNAVAILABLE':
    case 'GOOGLE_SIGNUP_UNAVAILABLE':
      return { kind: 'use-email', message, switchesChanged: true };
    case 'GOOGLE_EMAIL_UNVERIFIED':
    case 'GOOGLE_EMAIL_MISSING':
      return { kind: 'use-email', message, switchesChanged: false };
    case 'SIGNUPS_PAUSED':
      return { kind: 'paused', message };
    default:
      return { kind: 'other', message };
  }
}
