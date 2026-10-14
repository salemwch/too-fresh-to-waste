import { Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';
import { richText } from '../i18n/rich-text';

export interface WaitlistEmailProps {
  email: string;
  locale?: EmailLocale;
}

export function WaitlistEmail({ email, locale = DEFAULT_EMAIL_LOCALE }: WaitlistEmailProps) {
  const m = emailMessages(locale);

  return (
    <EmailBase preview={m.waitlist.preview} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>{m.waitlist.greeting}</Text>

        <Text style={styles.paragraph}>{m.waitlist.thanks}</Text>

        <Section style={{ ...styles.notice, backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }}>
          <Text style={{ ...styles.noticeText, color: '#166534' }}>
            {richText(m.waitlist.launch)}
            <br />
            {m.waitlist.launchFollowUp}
          </Text>
        </Section>

        <Text style={styles.paragraph}>{m.waitlist.listIntro}</Text>

        <Section style={styles.notice}>
          <Text style={styles.noticeText}>
            {m.waitlist.items.map((item, index) => (
              <React.Fragment key={item}>
                {index > 0 ? <br /> : null}
                {item}
              </React.Fragment>
            ))}
          </Text>
        </Section>

        <Text style={{ ...styles.paragraph, color: '#6b7280', fontSize: '13px' }}>
          {formatEmailText(m.waitlist.registered, { email })}
        </Text>
      </Section>
    </EmailBase>
  );
}

export default WaitlistEmail;
