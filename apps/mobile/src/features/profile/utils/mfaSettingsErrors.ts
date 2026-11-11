/**
 * Why a two-step settings route refused, as the copy the Security screen
 * shows. What the client accepts as a code is
 * `normalizeMfaCode` / `isMfaCode` in `@foodwaste/shared`.
 *
 * The codes are declared once, in `@foodwaste/shared`
 * (`MFA_SETTINGS_ERROR_CODES`); the map below is typed over that list, so a
 * code added there does not compile here until it has copy. The backend
 * message is never shown: its wording belongs to the API.
 */

import { MFA_SETTINGS_ERROR_CODES, type MfaSettingsErrorCode } from '@foodwaste/shared';

import { apiErrorCodeOf } from '@/utils/errorChain';

export const MFA_SETTINGS_ERROR_KEYS: Readonly<Record<MfaSettingsErrorCode, string>> =
  Object.freeze({
    CURRENT_PASSWORD_INCORRECT: 'profile.twoStep.errors.currentPasswordIncorrect',
    RECENT_SIGN_IN_REQUIRED: 'profile.twoStep.errors.recentSignInRequired',
    MFA_ALREADY_ENABLED: 'profile.twoStep.errors.alreadyEnabled',
    MFA_NOT_ENABLED: 'profile.twoStep.errors.notEnabled',
    MFA_SETUP_NOT_FOUND: 'profile.twoStep.errors.setupExpired',
    VERIFICATION_CODE_INVALID: 'profile.twoStep.errors.codeInvalid',
    MFA_TEMPORARILY_LOCKED: 'profile.twoStep.errors.locked',
    REAUTH_TEMPORARILY_LOCKED: 'profile.twoStep.errors.passwordLocked',
  });

/** Anything else: no connection, a 5xx, a code this app does not know. */
export const MFA_SETTINGS_GENERIC_ERROR_KEY = 'profile.twoStep.errors.generic';

/** The refusal's code when it is one of the two-step settings codes, else undefined. */
export function mfaSettingsErrorCode(error: unknown): MfaSettingsErrorCode | undefined {
  const code = apiErrorCodeOf(error);
  return (MFA_SETTINGS_ERROR_CODES as readonly string[]).includes(code ?? '')
    ? (code as MfaSettingsErrorCode)
    : undefined;
}

/** Translation key for a refused two-step settings request. */
export function mfaSettingsErrorKey(error: unknown): string {
  const code = mfaSettingsErrorCode(error);
  return code === undefined ? MFA_SETTINGS_GENERIC_ERROR_KEY : MFA_SETTINGS_ERROR_KEYS[code];
}
