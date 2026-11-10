/**
 * The codes two-step verification takes: six digits from the authenticator
 * app, or one of the eight-character backup codes (A-Z and 0-9). The one
 * definition the backend DTOs check (`pattern: ....source` in their OpenAPI
 * docs), and the web and mobile code fields read typed text with.
 */
import { toAsciiDigits } from '../utils/ascii-digits';

export const MFA_APP_CODE_LENGTH = 6;
export const MFA_BACKUP_CODE_LENGTH = 8;

const APP_CODE_BODY = `\\d{${MFA_APP_CODE_LENGTH}}`;
const BACKUP_CODE_BODY = `[A-Z0-9]{${MFA_BACKUP_CODE_LENGTH}}`;

/** Six ASCII digits: `^\d{6}$`. */
export const MFA_APP_CODE_PATTERN = new RegExp(`^${APP_CODE_BODY}$`);

/** Eight upper-case letters or ASCII digits: `^[A-Z0-9]{8}$`. */
export const MFA_BACKUP_CODE_PATTERN = new RegExp(`^${BACKUP_CODE_BODY}$`);

/** Either kind: `^(?:\d{6}|[A-Z0-9]{8})$`. */
export const MFA_CODE_PATTERN = new RegExp(`^(?:${APP_CODE_BODY}|${BACKUP_CODE_BODY})$`);

/**
 * What the user typed, as the server reads it: Arabic-Indic digits (an Arabic
 * keyboard) as ASCII, no spaces or dashes (how codes are copied), upper case
 * (backup codes). Upper-casing cannot turn a non-digit into a digit, so an
 * app code is accepted or refused exactly as without it.
 */
export function normalizeMfaCode(typed: string): string {
  return toAsciiDigits(typed).replace(/[\s-]/gu, '').toUpperCase();
}

/**
 * The predicates take what the server's `@IsString()` sees: anything that is
 * not a string is refused, where `RegExp.test` would coerce it (123456).
 */
export const isMfaAppCode = (code: unknown): boolean =>
  typeof code === 'string' && MFA_APP_CODE_PATTERN.test(code);

export const isMfaBackupCode = (code: unknown): boolean =>
  typeof code === 'string' && MFA_BACKUP_CODE_PATTERN.test(code);

/** A code that proves the owner: either kind (sign in, turn off, new backup codes). */
export const isMfaCode = (code: unknown): boolean =>
  typeof code === 'string' && MFA_CODE_PATTERN.test(code);
