import {
  ESTABLISHMENT_LOCATION_ERROR_CODES,
  readApiError,
  type EstablishmentLocationErrorCode,
} from '@foodwaste/shared';

import { manualFieldOf, type ManualBusinessErrors } from './manual-business';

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
 * - `location`: a hand-placed pin the API refuses (outside Tunisia); the page
 *   shows its own copy for the code on the pin. Checked before the Google
 *   nonce is used, like `business`.
 * - `business-fields`: `VALIDATION_FAILED` naming fields of the business form
 *   (`businessInfo.name`, `.formattedAddress`, `.addressComponents.city`, the
 *   coordinates), each with the API's message for it. Refused by the
 *   validation pipe, before the nonce is used.
 */
export type SignupFailure =
  | { kind: 'phone'; message: string | null }
  | { kind: 'business'; message: string | null }
  | { kind: 'reauth' }
  | { kind: 'account'; message: string | null }
  | { kind: 'use-email'; message: string | null; switchesChanged: boolean }
  | { kind: 'paused'; message: string | null }
  | { kind: 'location'; code: EstablishmentLocationErrorCode }
  | { kind: 'business-fields'; fields: ManualBusinessErrors }
  | { kind: 'other'; message: string | null };

const BUSINESS_INFO_PREFIX = 'businessInfo.';

const isLocationCode = (code: string | undefined): code is EstablishmentLocationErrorCode =>
  (ESTABLISHMENT_LOCATION_ERROR_CODES as readonly (string | undefined)[]).includes(code);

/** The business-form fields a validation refusal names, with the API's message for each. */
function businessFieldErrors(fieldErrors: Readonly<Record<string, string>>): ManualBusinessErrors {
  const fields: ManualBusinessErrors = {};
  for (const [path, message] of Object.entries(fieldErrors)) {
    if (!path.startsWith(BUSINESS_INFO_PREFIX)) continue;
    const field = manualFieldOf(path.slice(BUSINESS_INFO_PREFIX.length));
    if (field && fields[field] === undefined) fields[field] = message;
  }
  return fields;
}

export function signupFailure(error: unknown): SignupFailure {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  const status = response?.status ?? 0;
  const info = readApiError(response?.data);
  const message = !info.code || status >= 500 ? null : (info.message ?? null);

  if (status < 500 && isLocationCode(info.code)) return { kind: 'location', code: info.code };
  if (status < 500 && info.code === 'VALIDATION_FAILED') {
    const fields = businessFieldErrors(info.fieldErrors);
    if (Object.keys(fields).length > 0) return { kind: 'business-fields', fields };
  }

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
