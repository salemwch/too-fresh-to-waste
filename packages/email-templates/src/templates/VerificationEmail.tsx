import { Button, Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';
import { richText } from '../i18n/rich-text';

export interface VerificationEmailProps {
  firstName: string;
  verificationUrl: string;
  locale?: EmailLocale;
}

export function VerificationEmail({
  firstName,
  verificationUrl,
  locale = DEFAULT_EMAIL_LOCALE,
}: VerificationEmailProps) {
  const m = emailMessages(locale);
  const params = { name: firstName };

  return (
    <EmailBase preview={formatEmailText(m.verification.preview, params)} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>{formatEmailText(m.verification.greeting, params)}</Text>

        <Text style={styles.paragraph}>{m.verification.intro}</Text>

        <Section style={styles.buttonContainer}>
          <Button href={verificationUrl} style={styles.button}>
            {m.verification.button}
          </Button>
        </Section>

        <Section style={styles.notice}>
          <Text style={styles.noticeText}>{richText(m.verification.notice)}</Text>
        </Section>

        <Text style={styles.paragraph}>{m.verification.ignore}</Text>

        <Text style={styles.fallbackLabel}>{richText(m.common.fallbackLabel)}</Text>
        <Text style={styles.fallbackUrl}>{verificationUrl}</Text>
      </Section>
    </EmailBase>
  );
}

export default VerificationEmail;
