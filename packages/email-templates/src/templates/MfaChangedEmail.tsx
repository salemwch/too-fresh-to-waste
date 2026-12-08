import * as React from 'react';

import { DEFAULT_EMAIL_LOCALE, type EmailLocale } from '../i18n/locale';
import { emailMessages, type EmailMessages, type MfaChangeCopy } from '../i18n/messages';

import {
  SecurityNoticeEmail,
  securityNoticeText,
  type SecurityNoticeEmailProps,
} from './SecurityNoticeEmail';

/** What changed: two-step turned on, turned off, or the backup codes replaced. */
export type MfaChange = 'enabled' | 'disabled' | 'backup-codes';

export const MFA_CHANGES: readonly MfaChange[] = ['enabled', 'disabled', 'backup-codes'];

export function mfaChangeCopy(m: EmailMessages, change: MfaChange): MfaChangeCopy {
  switch (change) {
    case 'enabled':
      return m.mfaChanged.enabled;
    case 'disabled':
      return m.mfaChanged.disabled;
    case 'backup-codes':
      return m.mfaChanged.backupCodes;
  }
}

/**
 * Turning two-step on or off ends the other sessions; new backup codes do not.
 * Whether any session did end is the email's `signedOut`, which the sender
 * knows only once it tried.
 */
export function mfaChangeSignsOut(change: MfaChange): boolean {
  return change !== 'backup-codes';
}

export interface MfaChangedEmailProps extends Omit<SecurityNoticeEmailProps, 'copy'> {
  change: MfaChange;
}

/** Two-step turned on, off, or new backup codes: a security notice (SecurityNoticeEmail). */
export function MfaChangedEmail({
  change,
  locale = DEFAULT_EMAIL_LOCALE,
  ...notice
}: MfaChangedEmailProps) {
  return (
    <SecurityNoticeEmail
      {...notice}
      copy={mfaChangeCopy(emailMessages(locale), change)}
      locale={locale}
    />
  );
}

/** The plain-text version of MfaChangedEmail, line for line. */
export function mfaChangedText(
  locale: EmailLocale,
  { change, ...notice }: Omit<MfaChangedEmailProps, 'locale'>,
): string {
  return securityNoticeText(locale, {
    ...notice,
    copy: mfaChangeCopy(emailMessages(locale), change),
  });
}

export default MfaChangedEmail;
