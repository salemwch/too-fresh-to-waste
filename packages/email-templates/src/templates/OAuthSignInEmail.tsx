import { Button, Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages } from '../i18n/messages';
import { richText } from '../i18n/rich-text';

const PROVIDER_LABELS: Record<string, string> = {
  google: 'Google',
  facebook: 'Facebook',
  apple: 'Apple',
};

/** The brand name of a sign-in provider; brand names are not translated. */
export function oauthProviderLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

export interface OAuthSignInEmailProps {
  firstName: string;
  provider: string;
  loginUrl: string;
  locale?: EmailLocale;
}

export function OAuthSignInEmail({
  firstName,
  provider,
  loginUrl,
  locale = DEFAULT_EMAIL_LOCALE,
}: OAuthSignInEmailProps) {
  const m = emailMessages(locale);
  const params = { name: firstName, provider: oauthProviderLabel(provider) };

  return (
    <EmailBase preview={formatEmailText(m.oauthSignIn.preview, params)} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>{formatEmailText(m.oauthSignIn.greeting, params)}</Text>

        <Text style={styles.paragraph}>{richText(m.oauthSignIn.explanation, params)}</Text>

        <Text style={styles.paragraph}>{formatEmailText(m.oauthSignIn.instruction, params)}</Text>

        <Section style={styles.buttonContainer}>
          <Button href={loginUrl} style={styles.button}>
            {formatEmailText(m.oauthSignIn.button, params)}
          </Button>
        </Section>

        <Section style={styles.notice}>
          <Text style={styles.noticeText}>{m.oauthSignIn.notice}</Text>
        </Section>
      </Section>
    </EmailBase>
  );
}

export default OAuthSignInEmail;
