import { Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';
import { plainTextEmail, richText } from '../i18n/rich-text';

/**
 * The account was closed: when, that only support can restore it, and until
 * which day (after it, the closed account is anonymised). No button: nothing
 * the reader can open restores it.
 */
export interface AccountClosedEmailProps {
  firstName: string;
  /** The closure's time, already formatted (formatEmailDateTime). */
  time: string;
  /** The last day it can be restored, already formatted (formatEmailDate). */
  restoreUntil: string;
  supportEmail: string;
  locale?: EmailLocale;
}

export function AccountClosedEmail({
  firstName,
  time,
  restoreUntil,
  supportEmail,
  locale = DEFAULT_EMAIL_LOCALE,
}: AccountClosedEmailProps) {
  const m = emailMessages(locale).accountClosed;
  const params = { email: supportEmail, date: restoreUntil };

  return (
    <EmailBase preview={formatEmailText(m.preview, params)} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>{formatEmailText(m.greeting, { name: firstName })}</Text>
        <Text style={styles.paragraph}>{formatEmailText(m.body, { time })}</Text>
        <Text style={styles.paragraph}>{richText(m.restore, params)}</Text>
        <Section style={styles.notice}>
          <Text style={styles.noticeText}>{richText(m.notice, params)}</Text>
        </Section>
      </Section>
    </EmailBase>
  );
}

/** The plain-text version of AccountClosedEmail, line for line. */
export function accountClosedText(
  locale: EmailLocale,
  props: Omit<AccountClosedEmailProps, 'locale'>,
): string {
  const common = emailMessages(locale).common;
  const m = emailMessages(locale).accountClosed;
  return plainTextEmail(
    [m.greeting, '', m.body, '', m.restore, '', m.notice, '', common.signOff, common.team],
    {
      name: props.firstName,
      time: props.time,
      date: props.restoreUntil,
      email: props.supportEmail,
    },
  );
}

export default AccountClosedEmail;
