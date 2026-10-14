import { Button, Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';
import { richText } from '../i18n/rich-text';

export interface ResetPasswordEmailProps {
  firstName: string;
  resetUrl: string;
  locale?: EmailLocale;
}

export function ResetPasswordEmail({
  firstName,
  resetUrl,
  locale = DEFAULT_EMAIL_LOCALE,
}: ResetPasswordEmailProps) {
  const m = emailMessages(locale);
  const params = { name: firstName };

  return (
    <EmailBase preview={formatEmailText(m.resetPassword.preview, params)} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>{formatEmailText(m.resetPassword.greeting, params)}</Text>

        <Text style={styles.paragraph}>{m.resetPassword.intro}</Text>

        <Section style={styles.buttonContainer}>
          <Button href={resetUrl} style={styles.button}>
            {m.resetPassword.button}
          </Button>
        </Section>

        <Section style={styles.notice}>
          <Text style={styles.noticeText}>{richText(m.resetPassword.notice)}</Text>
        </Section>

        <Text style={styles.fallbackLabel}>{richText(m.common.fallbackLabel)}</Text>
        <Text style={styles.fallbackUrl}>{resetUrl}</Text>
      </Section>
    </EmailBase>
  );
}

export default ResetPasswordEmail;
