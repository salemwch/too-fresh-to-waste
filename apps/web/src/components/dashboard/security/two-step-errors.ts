import {
  MFA_SETTINGS_ERROR_CODES,
  apiErrorCode,
  type MfaSettingsErrorCode,
} from '@foodwaste/shared';

/**
 * The section's own copy (under `dashboard.twoStep`) for each code the two-step
 * settings routes refuse with. Typed over the shared list, so a code added
 * there fails the type-check until it has copy here.
 */
export const MFA_ERROR_COPY = {
  CURRENT_PASSWORD_INCORRECT: 'errors.currentPasswordIncorrect',
  RECENT_SIGN_IN_REQUIRED: 'errors.recentSignInRequired',
  MFA_ALREADY_ENABLED: 'errors.alreadyEnabled',
  MFA_NOT_ENABLED: 'errors.notEnabled',
  MFA_SETUP_NOT_FOUND: 'errors.setupExpired',
  VERIFICATION_CODE_INVALID: 'errors.codeInvalid',
  MFA_TEMPORARILY_LOCKED: 'errors.locked',
  REAUTH_TEMPORARILY_LOCKED: 'errors.reauthLocked',
} as const satisfies Record<MfaSettingsErrorCode, string>;

/** The settings code a failed request carries, or `null` (no answer, a 5xx, another code). */
export function mfaSettingsErrorOf(error: unknown): MfaSettingsErrorCode | null {
  const code = apiErrorCode(error);
  return MFA_SETTINGS_ERROR_CODES.find(known => known === code) ?? null;
}
