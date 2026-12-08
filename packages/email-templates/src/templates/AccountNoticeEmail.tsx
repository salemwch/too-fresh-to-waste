import * as React from 'react';

import { DEFAULT_EMAIL_LOCALE, type EmailLocale } from '../i18n/locale';
import { emailMessages, type EmailMessages, type MfaChangeCopy } from '../i18n/messages';

import {
  SecurityNoticeEmail,
  securityNoticeText,
  type SecurityNoticeEmailProps,
} from './SecurityNoticeEmail';

/**
 * What happened to the account: its password was changed (in the app or by a
 * reset link), it was restored after being closed, or someone signed in to it
 * sent ten wrong passwords to a sensitive change (the re-authentication lock).
 */
export type AccountNotice = 'password-changed' | 'restored' | 'reauth-locked';

export const ACCOUNT_NOTICES: readonly AccountNotice[] = [
  'password-changed',
  'restored',
  'reauth-locked',
];

export function accountNoticeCopy(m: EmailMessages, notice: AccountNotice): MfaChangeCopy {
  switch (notice) {
    case 'password-changed':
      return m.accountNotice.passwordChanged;
    case 'restored':
      return m.accountNotice.restored;
    case 'reauth-locked':
      return m.accountNotice.reauthLocked;
  }
}

export interface AccountNoticeEmailProps extends Omit<SecurityNoticeEmailProps, 'copy'> {
  notice: AccountNotice;
}

/** An account notice: a security notice (SecurityNoticeEmail) with this notice's copy. */
export function AccountNoticeEmail({
  notice,
  locale = DEFAULT_EMAIL_LOCALE,
  ...props
}: AccountNoticeEmailProps) {
  return (
    <SecurityNoticeEmail
      {...props}
      copy={accountNoticeCopy(emailMessages(locale), notice)}
      locale={locale}
    />
  );
}

/** The plain-text version of AccountNoticeEmail, line for line. */
export function accountNoticeText(
  locale: EmailLocale,
  { notice, ...props }: Omit<AccountNoticeEmailProps, 'locale'>,
): string {
  return securityNoticeText(locale, {
    ...props,
    copy: accountNoticeCopy(emailMessages(locale), notice),
  });
}

export default AccountNoticeEmail;
