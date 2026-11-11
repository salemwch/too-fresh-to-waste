export { VerificationEmail } from './templates/VerificationEmail';
export type { VerificationEmailProps } from './templates/VerificationEmail';

export { ResetPasswordEmail } from './templates/ResetPasswordEmail';
export type { ResetPasswordEmailProps } from './templates/ResetPasswordEmail';

export { WelcomeEmail } from './templates/WelcomeEmail';
export type { WelcomeEmailProps } from './templates/WelcomeEmail';

export { WaitlistEmail } from './templates/WaitlistEmail';
export type { WaitlistEmailProps } from './templates/WaitlistEmail';

export { GoogleLinkedEmail } from './templates/GoogleLinkedEmail';
export type { GoogleLinkedEmailProps } from './templates/GoogleLinkedEmail';

export { OAuthSignInEmail } from './templates/OAuthSignInEmail';
export type { OAuthSignInEmailProps } from './templates/OAuthSignInEmail';

export {
  MFA_CHANGES,
  MfaChangedEmail,
  formatEmailDateTime,
  mfaChangeCopy,
  mfaChangeSignsOut,
  mfaChangedText,
  mfaRecoveryFor,
} from './templates/MfaChangedEmail';
export type { MfaChange, MfaChangedEmailProps, MfaRecovery } from './templates/MfaChangedEmail';

export {
  DEFAULT_EMAIL_LOCALE,
  EMAIL_LOCALES,
  emailDirection,
  formatEmailText,
  isEmailLocale,
  toEmailLocale,
} from './i18n/locale';
export type { EmailLocale } from './i18n/locale';
export { EMAIL_MESSAGES, emailMessages } from './i18n/messages';
export type { EmailMessages, MfaChangeCopy } from './i18n/messages';
export { plainTextEmail } from './i18n/rich-text';
export { oauthProviderLabel } from './templates/OAuthSignInEmail';
