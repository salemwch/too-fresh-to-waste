import { randomUUID } from 'node:crypto';

import {
  VerificationEmail,
  ResetPasswordEmail,
  WelcomeEmail,
  GoogleLinkedEmail,
  OAuthSignInEmail,
  MfaChangedEmail,
  AccountClosedEmail,
  AccountNoticeEmail,
  accountClosedText,
  accountNoticeCopy,
  accountNoticeText,
  emailMessages,
  formatEmailDate,
  formatEmailDateTime,
  mfaChangeCopy,
  mfaChangedText,
  mfaRecoveryFor,
  formatEmailText,
  oauthProviderLabel,
  plainTextEmail,
  toEmailLocale,
  type AccountNotice,
  type EmailLocale,
  type MfaChange,
} from '@foodwaste/email-templates';
import { SUPPORT_EMAIL } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { render } from '@react-email/render';
import axios, { AxiosInstance } from 'axios';
import * as React from 'react';

import { PRODUCT_NAME } from '../common/constants/product.constant';
import { websiteLink } from '../common/utils/website-link';
import { User } from '../users/schemas/user.schema';
import { socialSignInProvider } from '../users/utils/sign-in-provider';

import { IEmailService, EmailOptions } from './interfaces/email-service.interface';

@Injectable()
export class EmailService implements IEmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly resendClient: AxiosInstance;
  private readonly resendApiUrl = 'https://api.resend.com/emails';

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.getRequiredConfigValue('RESEND_API_KEY');

    this.resendClient = axios.create({
      timeout: 10_000,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
    });

    this.logger.log('Resend email service initialized');
  }

  // ── Config helpers ──────────────────────────────────────────────────────────

  private getNonEmptyConfigValue(key: string): string | undefined {
    const value = this.configService.get<string>(key);
    if (value === null || value === undefined) {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private getRequiredConfigValue(key: string): string {
    const value = this.getNonEmptyConfigValue(key);
    if (!value) {
      throw new Error(`${key} is required for Resend email delivery`);
    }
    return value;
  }

  private getFrontendUrl(): string {
    const url = this.getNonEmptyConfigValue('WEB_FRONTEND_URL');
    return url ? url.replace(/\/$/, '') : 'http://localhost:3001';
  }

  /**
   * A web page in the reader's language (the email locales are the web's).
   * Without it the page opens in the browser's language, not the email's.
   * `websiteLink` decides the form: the paths the app opens itself stay at
   * the root with `?lang=`, every other page is under `/{locale}`.
   */
  private websiteUrl(
    locale: EmailLocale,
    path: string,
    query: Readonly<Record<string, string>> = {},
  ): string {
    return websiteLink(this.getFrontendUrl(), locale, path, query);
  }

  private getFromAddress(): string {
    const fromName = this.configService.get<string>('EMAIL_FROM_NAME', PRODUCT_NAME);
    const fromEmail = this.getRequiredConfigValue('EMAIL_FROM_ADDRESS');
    return `${fromName} <${fromEmail}>`;
  }

  // ── Core send ───────────────────────────────────────────────────────────────

  async sendEmail(emailOptions: EmailOptions): Promise<boolean> {
    const maxRetries = 3;

    const recipients = Array.isArray(emailOptions.to) ? emailOptions.to : [emailOptions.to];
    const to = recipients.filter((r): r is string => typeof r === 'string');

    if (to.length === 0) {
      this.logger.error('Failed to send email: no valid recipients provided');
      return false;
    }

    const payload = {
      from: this.getFromAddress(),
      to,
      subject: emailOptions.subject,
      html: emailOptions.html,
      ...(emailOptions.text ? { text: emailOptions.text } : {}),
      ...(emailOptions.replyTo ? { reply_to: emailOptions.replyTo } : {}),
      headers: {
        'X-Mailer': 'TooFreshToWaste-Platform',
      },
    };

    /*
     * Resend deduplicates on the `Idempotency-Key` *HTTP request* header, not
     * on an email header in the payload (that is the SMTP variant,
     * `Resend-Idempotency-Key`). One key for every retry of this call, so a
     * retry after a timeout that did deliver is answered from Resend's record
     * instead of sending again. https://resend.com/docs/dashboard/emails/idempotency-keys
     */
    const idempotencyKey = emailOptions.idempotencyKey ?? randomUUID();
    const requestConfig = { headers: { 'Idempotency-Key': idempotencyKey } };

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const response = await this.resendClient.post<{ id?: string }>(
          this.resendApiUrl,
          payload,
          requestConfig,
        );
        const messageId = response.data.id ?? 'unknown';
        this.logger.log(`Email sent to ${to.join(', ')}: ${messageId}`);
        return true;
      } catch (error) {
        if (this.idempotencyConflict(error) === 'already_sent') {
          // Same key, different payload (a support email re-rendered with a
          // fresh signed link): Resend already sent an email under this key.
          this.logger.warn(
            `Email to ${to.join(', ')} already sent under idempotency key ${idempotencyKey}; not sent again`,
          );
          return true;
        }
        const isLastAttempt = attempt === maxRetries;
        const isRetryable = this.isRetryableError(error);

        if (isLastAttempt || !isRetryable) {
          this.logger.error(
            `Failed to send email to ${to.join(', ')} after ${attempt} attempt(s):`,
            error instanceof Error ? error.stack : String(error),
          );
          return false;
        }

        const delayMs = Math.pow(2, attempt - 1) * 1000;
        this.logger.warn(
          `Email attempt ${attempt}/${maxRetries} failed, retrying in ${delayMs}ms…`,
        );
        await this.delay(delayMs);
      }
    }

    return false;
  }

  /**
   * Resend's two idempotency 409s: `invalid_idempotent_request` (the key was
   * already used, with another payload, in the last 24 hours) and
   * `concurrent_idempotent_requests` (the first request with this key is still
   * in progress; safe to retry).
   */
  private idempotencyConflict(error: unknown): 'already_sent' | 'in_progress' | null {
    if (!axios.isAxiosError(error) || error.response?.status !== 409) {
      return null;
    }
    const data = error.response.data as { name?: unknown } | undefined;
    if (data?.name === 'invalid_idempotent_request') {
      return 'already_sent';
    }
    if (data?.name === 'concurrent_idempotent_requests') {
      return 'in_progress';
    }
    return null;
  }

  private isRetryableError(error: unknown): boolean {
    if (!axios.isAxiosError(error)) {
      return error instanceof Error;
    }
    if (this.idempotencyConflict(error) === 'in_progress') {
      return true;
    }

    const status = error.response?.status;
    const code = error.code ?? '';
    const message = error.message.toLowerCase();

    return (
      status === 429 ||
      status === 408 ||
      status === 500 ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      code === 'ECONNABORTED' ||
      code === 'ECONNRESET' ||
      code === 'ETIMEDOUT' ||
      code === 'ENOTFOUND' ||
      code === 'EAI_AGAIN' ||
      message.includes('timeout') ||
      message.includes('network') ||
      message.includes('socket hang up')
    );
  }

  private async delay(ms: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, ms));
  }

  // ── Typed send helpers ──────────────────────────────────────────────────────
  //
  // Every user-facing word comes from the @foodwaste/email-templates catalog in
  // the recipient's language (User.preferences.language, kept current from the
  // app's Accept-Language at sign-up, sign-in and refresh). Links, expiry rules
  // and who is mailed stay here.

  /** The language to write to this user in; English when none is stored. */
  private localeOf(user: Pick<User, 'preferences'>): EmailLocale {
    return toEmailLocale(user.preferences?.language);
  }

  private nameOf(firstName: string | undefined, locale: EmailLocale): string {
    return firstName || emailMessages(locale).common.fallbackName;
  }

  async sendVerificationEmail(user: User, verificationToken: string): Promise<boolean> {
    const locale = this.localeOf(user);
    const m = emailMessages(locale).verification;
    const verificationUrl = this.websiteUrl(locale, '/verify-email', { token: verificationToken });
    const name = this.nameOf(user.firstName, locale);
    const html = await render(
      React.createElement(VerificationEmail, { firstName: name, verificationUrl, locale }),
    );
    return this.sendEmail({
      to: user.email,
      subject: m.subject,
      html,
      text: plainTextEmail(m.text, { name, url: verificationUrl }),
    });
  }

  async sendWelcomeEmail(user: User): Promise<boolean> {
    const locale = this.localeOf(user);
    const m = emailMessages(locale).welcome;
    const appUrl = this.websiteUrl(locale, '');
    const name = this.nameOf(user.firstName, locale);
    const html = await render(
      React.createElement(WelcomeEmail, { firstName: name, appUrl, locale }),
    );
    return this.sendEmail({
      to: user.email,
      subject: m.subject,
      html,
      text: plainTextEmail(m.text, { name, url: appUrl }),
    });
  }

  async sendPasswordResetEmail(user: User, resetToken: string): Promise<boolean> {
    const locale = this.localeOf(user);
    const m = emailMessages(locale).resetPassword;
    const resetUrl = this.websiteUrl(locale, '/reset-password', { token: resetToken });
    const name = this.nameOf(user.firstName, locale);
    const html = await render(
      React.createElement(ResetPasswordEmail, { firstName: name, resetUrl, locale }),
    );
    return this.sendEmail({
      to: user.email,
      subject: m.subject,
      html,
      text: plainTextEmail(m.text, { name, url: resetUrl }),
    });
  }

  async sendGoogleLinkedEmail(
    email: string,
    firstName: string,
    language?: string,
  ): Promise<boolean> {
    const locale = toEmailLocale(language);
    const m = emailMessages(locale).googleLinked;
    const name = this.nameOf(firstName, locale);
    const html = await render(React.createElement(GoogleLinkedEmail, { firstName: name, locale }));
    return this.sendEmail({
      to: email,
      subject: m.subject,
      html,
      text: plainTextEmail(m.text, { name }),
    });
  }

  async sendOAuthSignInEmail(user: User): Promise<boolean> {
    const locale = this.localeOf(user);
    const m = emailMessages(locale).oauthSignIn;
    const name = this.nameOf(user.firstName, locale);
    // Never null here: forgot-password sends this only to a social account.
    const provider = socialSignInProvider(user) ?? 'google';
    const params = { name, provider: oauthProviderLabel(provider) };
    const loginUrl = this.websiteUrl(locale, '/login');

    const html = await render(
      React.createElement(OAuthSignInEmail, { firstName: name, provider, loginUrl, locale }),
    );

    return this.sendEmail({
      to: user.email,
      subject: formatEmailText(m.subject, params),
      html,
      text: plainTextEmail(m.text, { ...params, url: loginUrl }),
    });
  }

  /**
   * Tells the account's owner that two-step verification was turned on, off,
   * or its backup codes replaced, and when (Tunis time), with a way back if
   * it was not them, then write to support: the path forgot-password gives the
   * account (`socialSignInProvider`). A local account resets its password; a
   * Google, Facebook or Apple account secures that provider, even with a
   * linked password, because forgot-password sends it no reset link; the
   * reset page opens in the email's language. A social account is sent to
   * sign the unknown devices out where its role can (`user.role`): the app's
   * Security screen for a consumer, the app or the website settings for an
   * account with a web dashboard. `signedOut`: whether the
   * change signed other sessions out (the line is said only then). Carries
   * no code, secret or IP address. Who is mailed is the caller's rule.
   */
  async sendMfaChangedEmail(
    user: Pick<User, 'email' | 'firstName' | 'preferences' | 'authProvider' | 'role'>,
    change: MfaChange,
    at: Date,
    signedOut: boolean,
  ): Promise<boolean> {
    const locale = this.localeOf(user);
    const props = {
      firstName: this.nameOf(user.firstName, locale),
      change,
      time: formatEmailDateTime(at, locale),
      recovery: mfaRecoveryFor(
        socialSignInProvider(user),
        this.websiteUrl(locale, '/forgot-password'),
        user.role,
      ),
      signedOut,
      supportEmail: SUPPORT_EMAIL,
    };
    const html = await render(React.createElement(MfaChangedEmail, { ...props, locale }));
    return this.sendEmail({
      to: user.email,
      subject: mfaChangeCopy(emailMessages(locale), change).subject,
      html,
      text: mfaChangedText(locale, props),
    });
  }

  /**
   * Tells the account's owner that its password was changed, that it was
   * restored, or that someone signed in to it sent too many wrong passwords
   * (`notice`), and when (Tunis time), with the same way back as the two-step
   * notice (`mfaRecoveryFor`). `signedOut`: whether the event ended the other
   * sessions (the line is said only then). Carries no code, secret or IP
   * address. Who is mailed is the caller's rule.
   */
  async sendAccountNoticeEmail(
    user: Pick<User, 'email' | 'firstName' | 'preferences' | 'authProvider' | 'role'>,
    notice: AccountNotice,
    at: Date,
    signedOut: boolean,
  ): Promise<boolean> {
    const locale = this.localeOf(user);
    const props = {
      firstName: this.nameOf(user.firstName, locale),
      notice,
      time: formatEmailDateTime(at, locale),
      recovery: mfaRecoveryFor(
        socialSignInProvider(user),
        this.websiteUrl(locale, '/forgot-password'),
        user.role,
      ),
      signedOut,
      supportEmail: SUPPORT_EMAIL,
    };
    const html = await render(React.createElement(AccountNoticeEmail, { ...props, locale }));
    return this.sendEmail({
      to: user.email,
      subject: accountNoticeCopy(emailMessages(locale), notice).subject,
      html,
      text: accountNoticeText(locale, props),
    });
  }

  /**
   * Tells the account's owner that the account was closed (`closedAt`), and
   * that support can restore it until the end of `restoreUntil` (Tunis day).
   * Sent to a closed account on purpose: it is about that state.
   */
  async sendAccountClosedEmail(
    user: Pick<User, 'email' | 'firstName' | 'preferences'>,
    closedAt: Date,
    restoreUntil: Date,
  ): Promise<boolean> {
    const locale = this.localeOf(user);
    const props = {
      firstName: this.nameOf(user.firstName, locale),
      time: formatEmailDateTime(closedAt, locale),
      restoreUntil: formatEmailDate(restoreUntil, locale),
      supportEmail: SUPPORT_EMAIL,
    };
    const html = await render(React.createElement(AccountClosedEmail, { ...props, locale }));
    return this.sendEmail({
      to: user.email,
      subject: emailMessages(locale).accountClosed.subject,
      html,
      text: accountClosedText(locale, props),
    });
  }
}
