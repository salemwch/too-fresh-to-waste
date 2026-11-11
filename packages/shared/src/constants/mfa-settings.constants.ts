/**
 * The codes the two-step settings routes (`/auth/mfa/setup`, `verify-setup`,
 * `disable`, `backup-codes/regenerate`) refuse with, and that the web and
 * mobile settings sections map to their own copy. Each app's `Record` over
 * this list fails its type-check when a code is added here without copy.
 */
export const MFA_SETTINGS_ERROR_CODES = Object.freeze([
  'CURRENT_PASSWORD_INCORRECT',
  'RECENT_SIGN_IN_REQUIRED',
  'MFA_ALREADY_ENABLED',
  'MFA_NOT_ENABLED',
  'MFA_SETUP_NOT_FOUND',
  'VERIFICATION_CODE_INVALID',
  'MFA_TEMPORARILY_LOCKED',
  'REAUTH_TEMPORARILY_LOCKED',
] as const);

export type MfaSettingsErrorCode = (typeof MFA_SETTINGS_ERROR_CODES)[number];
