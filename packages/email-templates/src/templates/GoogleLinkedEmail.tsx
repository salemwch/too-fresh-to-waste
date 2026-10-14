import { Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';

export interface GoogleLinkedEmailProps {
  firstName: string;
  locale?: EmailLocale;
}

export function GoogleLinkedEmail({
  firstName,
  locale = DEFAULT_EMAIL_LOCALE,
}: GoogleLinkedEmailProps) {
  const m = emailMessages(locale);

  return (
    <EmailBase preview={m.googleLinked.preview} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>
          {formatEmailText(m.googleLinked.greeting, { name: firstName })}
        </Text>

        <Text style={styles.paragraph}>{m.googleLinked.body}</Text>

        <Section style={{ ...styles.notice, backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }}>
          <Text style={{ ...styles.noticeText, color: '#166534' }}>{m.googleLinked.notice}</Text>
        </Section>

        <Text style={styles.paragraph}>
          {m.common.signOff}
          <br />
          {m.common.team}
        </Text>
      </Section>
    </EmailBase>
  );
}

export default GoogleLinkedEmail;
