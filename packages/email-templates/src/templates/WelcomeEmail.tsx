import { Button, Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';

export interface WelcomeEmailProps {
  firstName: string;
  appUrl: string;
  locale?: EmailLocale;
}

export function WelcomeEmail({
  firstName,
  appUrl,
  locale = DEFAULT_EMAIL_LOCALE,
}: WelcomeEmailProps) {
  const m = emailMessages(locale);
  const params = { name: firstName };

  return (
    <EmailBase preview={formatEmailText(m.welcome.preview, params)} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>{formatEmailText(m.welcome.greeting, params)}</Text>

        <Text style={styles.paragraph}>{m.welcome.intro}</Text>

        <Text style={styles.paragraph}>{m.welcome.listIntro}</Text>

        <Section style={{ ...styles.notice, backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }}>
          <Text style={{ ...styles.noticeText, color: '#166534' }}>
            {m.welcome.items.map((item, index) => (
              <React.Fragment key={item}>
                {index > 0 ? <br /> : null}
                {item}
              </React.Fragment>
            ))}
          </Text>
        </Section>

        <Section style={styles.buttonContainer}>
          <Button href={appUrl} style={styles.button}>
            {m.welcome.button}
          </Button>
        </Section>
      </Section>
    </EmailBase>
  );
}

export default WelcomeEmail;
