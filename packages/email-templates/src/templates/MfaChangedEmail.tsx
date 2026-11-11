import { Button, Section, Text } from '@react-email/components';
import * as React from 'react';

import { EmailBase, styles } from '../components/EmailBase';
import { DEFAULT_EMAIL_LOCALE, formatEmailText, type EmailLocale } from '../i18n/locale';
import { emailMessages, type EmailMessages, type MfaChangeCopy } from '../i18n/messages';
import { plainTextEmail, richText } from '../i18n/rich-text';

import { oauthProviderLabel } from './OAuthSignInEmail';

/** What changed: two-step turned on, turned off, or the backup codes replaced. */
export type MfaChange = 'enabled' | 'disabled' | 'backup-codes';

export const MFA_CHANGES: readonly MfaChange[] = ['enabled', 'disabled', 'backup-codes'];

/** The product's business time zone: every time in an email is read in Tunis. */
const EMAIL_TIME_ZONE = 'Africa/Tunis';

/** Arabic keeps Latin digits, as the apps write them. */
const DATE_LOCALE: Readonly<Record<EmailLocale, string>> = {
  en: 'en-GB',
  fr: 'fr-FR',
  ar: 'ar-TN-u-nu-latn',
};

/** `at` as a reader of `locale` writes a date and time, in Tunis, on a 24-hour clock. */
export function formatEmailDateTime(at: Date, locale: EmailLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    timeZone: EMAIL_TIME_ZONE,
    dateStyle: 'long',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(at);
}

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

/**
 * Where an account signs its devices out: the app's Security screen only, or
 * also the settings on the website (an account with a web dashboard).
 */
type SignOutPlace = 'app' | 'app-or-website';

/** How the owner takes the account back if the change was not theirs. */
export type MfaRecovery =
  | { readonly kind: 'reset-password'; readonly resetUrl: string }
  /**
   * `provider` is the sign-in provider's key (`google`, `facebook`, `apple`);
   * `signOutOn` where the notice sends the owner to sign the devices out.
   */
  | { readonly kind: 'provider'; readonly provider: string; readonly signOutOn: SignOutPlace };

/**
 * The roles with settings on the website (the merchant and admin dashboards).
 * A consumer or a driver has only the app. Admins and moderators cannot sign
 * in with Google, but are told the same as a merchant if they get here.
 */
const WEBSITE_SETTINGS_ROLES: ReadonlySet<string> = new Set([
  'merchant',
  'location_manager',
  'admin',
  'moderator',
]);

/**
 * Where an account of `role` signs devices out. A role not stored reads as the
 * schema's default, consumer: the app only.
 */
function signOutPlaceFor(role: string | null | undefined): SignOutPlace {
  return typeof role === 'string' && WEBSITE_SETTINGS_ROLES.has(role) ? 'app-or-website' : 'app';
}

/**
 * The way back for an account, the one forgot-password gives it. A social
 * account (Google, Facebook or Apple) secures that provider's account:
 * forgot-password sends it "sign in with <provider>", never a reset link,
 * even when it linked a password; it then signs the unknown devices out
 * where its role can (`signOutPlaceFor`). A local account resets its
 * password, which signs every device out.
 *
 * `socialProvider` is the backend's `socialSignInProvider` (null: local), the
 * rule forgot-password itself reads, so the two cannot drift.
 */
export function mfaRecoveryFor(
  socialProvider: string | null,
  resetUrl: string,
  role: string | null | undefined,
): MfaRecovery {
  if (socialProvider !== null) {
    return { kind: 'provider', provider: socialProvider, signOutOn: signOutPlaceFor(role) };
  }
  return { kind: 'reset-password', resetUrl };
}

/** The provider notice for where the owner signs devices out. */
function providerNoticeOf(m: EmailMessages, signOutOn: SignOutPlace): string {
  return signOutOn === 'app' ? m.mfaChanged.providerNotice : m.mfaChanged.providerNoticeWebsite;
}

export interface MfaChangedEmailProps {
  firstName: string;
  change: MfaChange;
  /** The change's time, already formatted (formatEmailDateTime). */
  time: string;
  /** Where the "this was not you" path leads (mfaRecoveryFor). */
  recovery: MfaRecovery;
  /** Whether other sessions were signed out by this change: the line is said only then. */
  signedOut: boolean;
  supportEmail: string;
  locale?: EmailLocale;
}

export function MfaChangedEmail({
  firstName,
  change,
  time,
  recovery,
  signedOut,
  supportEmail,
  locale = DEFAULT_EMAIL_LOCALE,
}: MfaChangedEmailProps) {
  const m = emailMessages(locale);
  const copy = mfaChangeCopy(m, change);

  return (
    <EmailBase preview={copy.preview} locale={locale}>
      <Section style={styles.content}>
        <Text style={styles.greeting}>
          {formatEmailText(m.mfaChanged.greeting, { name: firstName })}
        </Text>

        <Text style={styles.paragraph}>{copy.body}</Text>
        <Text style={styles.paragraph}>{formatEmailText(m.mfaChanged.when, { time })}</Text>
        {signedOut ? <Text style={styles.paragraph}>{m.mfaChanged.signedOut}</Text> : null}

        {recovery.kind === 'provider' ? (
          <Section style={styles.notice}>
            <Text style={styles.noticeText}>
              {richText(providerNoticeOf(m, recovery.signOutOn), {
                provider: oauthProviderLabel(recovery.provider),
                email: supportEmail,
              })}
            </Text>
          </Section>
        ) : (
          <>
            <Section style={styles.notice}>
              <Text style={styles.noticeText}>
                {richText(m.mfaChanged.notice, { email: supportEmail })}
              </Text>
            </Section>

            <Section style={styles.buttonContainer}>
              <Button href={recovery.resetUrl} style={styles.button}>
                {m.mfaChanged.button}
              </Button>
            </Section>

            <Text style={styles.fallbackLabel}>{richText(m.common.fallbackLabel)}</Text>
            <Text style={styles.fallbackUrl}>{recovery.resetUrl}</Text>
          </>
        )}
      </Section>
    </EmailBase>
  );
}

/** The plain-text version of MfaChangedEmail, line for line. */
export function mfaChangedText(
  locale: EmailLocale,
  props: Omit<MfaChangedEmailProps, 'locale'>,
): string {
  const m = emailMessages(locale);
  const copy = mfaChangeCopy(m, props.change);
  const { recovery } = props;
  const wayBack =
    recovery.kind === 'provider'
      ? [providerNoticeOf(m, recovery.signOutOn)]
      : [m.mfaChanged.notice, `${m.mfaChanged.button}: {url}`];
  const lines = [
    m.mfaChanged.greeting,
    '',
    copy.body,
    m.mfaChanged.when,
    ...(props.signedOut ? [m.mfaChanged.signedOut] : []),
    '',
    ...wayBack,
    '',
    m.common.signOff,
    m.common.team,
  ];
  return plainTextEmail(lines, {
    name: props.firstName,
    time: props.time,
    email: props.supportEmail,
    ...(recovery.kind === 'provider'
      ? { provider: oauthProviderLabel(recovery.provider) }
      : { url: recovery.resetUrl }),
  });
}

export default MfaChangedEmail;
