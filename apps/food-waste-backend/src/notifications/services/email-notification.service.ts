import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import axios, { AxiosInstance } from 'axios';
import { isEmail } from 'class-validator';

import { INotificationProvider, NotificationResult } from '../interfaces/notification.interfaces';
import { NotificationFailure } from '../notifications.constants';
import { noticeLocale, noticeWrapperCopy } from '../i18n/notification-copy';
import type { AppLocale } from '../../common/i18n/request-locale';
import { isObjectIdHex } from '../../common/utils/mongo.utils';
import { NotificationPreference } from '../schemas/notification-preference.schema';
import { NotificationTarget, NotificationPayload } from '../types/notification.types';
import { User, UserDocument, UserStatus } from '../../users/schemas/user.schema';

import type Mail from 'nodemailer/lib/mailer';

/**
 * Accounts that no longer belong to a reachable person. Every other status is
 * mailed: a "your account was suspended" notice has to reach a suspended user,
 * so the auth rule (ACTIVE and PENDING only, in auth.service.ts) is not the
 * rule here.
 */
const UNREACHABLE_STATUSES: ReadonlySet<string> = new Set([
  UserStatus.DELETED,
  UserStatus.ANONYMIZED,
]);

/** Who to mail, and in which language. */
interface Recipient {
  address: string;
  locale: AppLocale;
}

/** Per-send options the provider needs. */
export interface EmailSendOptions {
  /** Sent as Resend's Idempotency-Key header: a repeat within 24 h is not resent. */
  idempotencyKey?: string | undefined;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text placed into the HTML body. Titles and bodies carry names and reasons people typed. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char] ?? char);
}

/** Only http(s) links and images reach the HTML; anything else is dropped. */
function safeUrl(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

@Injectable()
export class EmailNotificationService implements INotificationProvider {
  private readonly logger = new Logger(EmailNotificationService.name);
  private readonly resendClient: AxiosInstance;
  private readonly resendApiUrl = 'https://api.resend.com/emails';

  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreference>,
    private readonly configService: ConfigService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {
    void this.preferencesModel;

    const apiKey = this.getRequiredConfigValue('RESEND_API_KEY');
    this.resendClient = axios.create({
      timeout: 10_000,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
    });

    this.logger.log('Resend notification email service initialized');
  }

  private getNonEmptyConfigValue(key: string): string | undefined {
    const value = this.configService.get<string>(key);
    if (value === null || value === undefined) {
      return undefined;
    }

    const trimmedValue = value.trim();
    return trimmedValue.length > 0 ? trimmedValue : undefined;
  }

  private getRequiredConfigValue(key: string): string {
    const value = this.getNonEmptyConfigValue(key);
    if (!value) {
      throw new Error(`${key} is required for Resend email delivery`);
    }
    return value;
  }

  async send(
    payload: NotificationPayload,
    target: NotificationTarget,
    options: EmailSendOptions = {},
  ): Promise<NotificationResult> {
    try {
      const recipient = await this.resolveRecipient(target);

      if (!recipient) {
        return {
          success: false,
          error: NotificationFailure.NO_EMAIL_RECIPIENT,
        };
      }

      return await this.sendViaResend({
        to: [recipient.address],
        subject: payload.title,
        html: this.buildHtmlBody(payload, recipient.locale),
        text: payload.body,
        ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
      });
    } catch (error) {
      this.logger.error(
        `Email notification failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return {
        success: false,
        error: (error as Error).message,
      };
    }
  }

  async sendBulk(
    payload: NotificationPayload,
    targets: NotificationTarget[],
  ): Promise<NotificationResult[]> {
    const emailPromises = targets.map(async target => {
      try {
        return await this.send(payload, target);
      } catch (error) {
        return {
          success: false,
          error: (error as Error).message,
        };
      }
    });

    const result = await Promise.all(emailPromises);
    return result;
  }

  async sendTemplateEmail(
    templateData: {
      subject: string;
      htmlBody: string;
      textBody?: string;
    },
    target: NotificationTarget,
    options?: {
      from?: string;
      replyTo?: string;
      attachments?: Mail.Attachment[];
    },
  ): Promise<NotificationResult> {
    try {
      const recipient = await this.resolveRecipient(target);

      if (!recipient) {
        return {
          success: false,
          error: NotificationFailure.NO_EMAIL_RECIPIENT,
        };
      }

      const from = options?.from ?? this.getDefaultFromAddress();
      const attachments = this.mapAttachments(options?.attachments ?? []);

      const result = await this.sendViaResend({
        from,
        to: [recipient.address],
        subject: templateData.subject,
        html: templateData.htmlBody,
        text: templateData.textBody ?? this.stripHtml(templateData.htmlBody),
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(options?.replyTo ? { reply_to: options.replyTo } : {}),
      });

      return result;
    } catch (error) {
      this.logger.error(
        `Template email failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return {
        success: false,
        error: (error as Error).message,
      };
    }
  }

  async sendTransactionalEmail(
    type: 'order_confirmation' | 'pickup_reminder' | 'password_reset' | 'welcome',
    data: Record<string, unknown>,
    target: NotificationTarget,
  ): Promise<NotificationResult> {
    const templates = {
      order_confirmation: {
        subject: 'Order Confirmation - Too Fresh To Waste',
        htmlBody: this.getOrderConfirmationTemplate(data),
      },
      pickup_reminder: {
        subject: 'Pickup Reminder - Your order is ready!',
        htmlBody: this.getPickupReminderTemplate(data),
      },
      password_reset: {
        subject: 'Password Reset - Too Fresh To Waste',
        htmlBody: this.getPasswordResetTemplate(data),
      },
      welcome: {
        subject: 'Welcome to Too Fresh To Waste!',
        htmlBody: this.getWelcomeTemplate(data),
      },
    };

    const template = templates[type];
    if (template === null || template === undefined) {
      return { success: false, error: `Unknown email template type: ${type}` };
    }

    const result = await this.sendTemplateEmail(template, target);
    return result;
  }

  private async sendViaResend(payload: {
    from?: string;
    to: string[];
    reply_to?: string;
    subject: string;
    html: string;
    text?: string;
    attachments?: Array<{ filename: string; content: string }>;
    idempotencyKey?: string;
  }): Promise<NotificationResult> {
    try {
      const from = payload.from ?? this.getDefaultFromAddress();

      const response = await this.resendClient.post<{ id?: string }>(
        this.resendApiUrl,
        {
          from,
          to: payload.to,
          subject: payload.subject,
          html: payload.html,
          ...(payload.text ? { text: payload.text } : {}),
          ...(payload.reply_to ? { reply_to: payload.reply_to } : {}),
          ...(payload.attachments ? { attachments: payload.attachments } : {}),
          headers: {
            'X-Mailer': 'TooFreshToWaste-Platform',
          },
        },
        // An HTTP request header, per https://resend.com/docs/dashboard/emails/idempotency-keys.
        // It used to be a fresh UUID inside the email's own headers, which
        // Resend does not read, so a retried job mailed the user again.
        payload.idempotencyKey !== undefined
          ? { headers: { 'Idempotency-Key': payload.idempotencyKey } }
          : undefined,
      );

      const messageId = response.data.id ?? 'unknown';

      return {
        success: true,
        messageId,
        deliveryStatus: 'sent',
        metadata: {
          accepted: payload.to,
          rejected: [],
          response: messageId,
        },
      };
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const responseData =
          typeof error.response?.data === 'string'
            ? error.response.data
            : JSON.stringify(error.response?.data ?? {});
        this.logger.error(
          `Resend email request failed with status ${error.response?.status ?? 'unknown'}: ${responseData}`,
        );
      } else {
        this.logger.error(
          `Resend email request failed: ${(error as Error).message}`,
          (error as Error).stack,
        );
      }

      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * The address to mail, or null when there is none to use.
   *
   * This used to return `user_<id>@example.com`, a placeholder, so every
   * notification email went to a fake address. A user is now looked up and
   * mailed at the address on the account, unless the account is deleted or
   * anonymised. The address is never logged. The account's stored language
   * (User.preferences.language) sets the wrapper's lang and dir; a literal
   * staff address gets English.
   */
  private async resolveRecipient(target: NotificationTarget): Promise<Recipient | null> {
    // A user is always mailed through the account, so a literal address can
    // never bypass the status rule below.
    if (target.userId === undefined) {
      if (target.email !== undefined && isEmail(target.email.trim())) {
        return { address: target.email.trim(), locale: noticeLocale(undefined) };
      }
      if (target.email !== undefined) {
        this.logger.warn('Email skipped: the literal target address is not a valid email');
      }
      return null;
    }
    if (!isObjectIdHex(target.userId)) {
      return null;
    }

    const user = await this.userModel
      .findById(target.userId)
      .select('email status preferences.language')
      .lean<{ email?: string; status?: string; preferences?: { language?: string } }>()
      .exec();
    if (!user) {
      this.logger.warn(`Email skipped: user ${target.userId} not found`);
      return null;
    }
    if (user.status !== undefined && UNREACHABLE_STATUSES.has(user.status)) {
      this.logger.log(`Email skipped: user ${target.userId} is ${user.status}`);
      return null;
    }
    const address = typeof user.email === 'string' ? user.email.trim() : '';
    if (!isEmail(address)) {
      this.logger.warn(`Email skipped: user ${target.userId} has no valid email address`);
      return null;
    }
    return { address, locale: noticeLocale(user.preferences?.language) };
  }

  private buildHtmlBody(payload: NotificationPayload, locale: AppLocale): string {
    const copy = noticeWrapperCopy(locale);
    const dir = locale === 'ar' ? 'rtl' : 'ltr';
    const title = escapeHtml(payload.title);
    const body = escapeHtml(payload.body);
    const image = safeUrl(payload.image);
    const clickAction = safeUrl(payload.clickAction);

    return `
      <!DOCTYPE html>
      <html lang="${locale}" dir="${dir}">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${title}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 20px; background-color: #f5f5f5; }
          .container { max-width: 600px; margin: 0 auto; background: white; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
          .header { background: #4CAF50; color: white; padding: 20px; text-align: center; }
          .content { padding: 30px; }
          .footer { background: #f8f9fa; padding: 20px; text-align: center; font-size: 12px; color: #666; }
          .button { display: inline-block; padding: 12px 24px; background: #4CAF50; color: white; text-decoration: none; border-radius: 4px; margin: 10px 0; }
          ${image ? '.image { width: 100%; max-width: 400px; height: auto; border-radius: 4px; margin: 20px 0; }' : ''}
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>${title}</h1>
          </div>
          <div class="content">
            ${image ? `<img src="${escapeHtml(image)}" alt="Notification Image" class="image">` : ''}
            <p>${body}</p>
            ${clickAction ? `<a href="${escapeHtml(clickAction)}" class="button">${escapeHtml(copy.viewDetails)}</a>` : ''}
          </div>
          <div class="footer">
            <p>${escapeHtml(copy.rights)}</p>
            <p>${escapeHtml(copy.why)}</p>
          </div>
        </div>
      </body>
      </html>
    `;
  }

  private getDefaultSenderEmail(): string {
    return this.getRequiredConfigValue('EMAIL_FROM_ADDRESS');
  }

  private getDefaultFromAddress(): string {
    const fromName = this.configService.get<string>('EMAIL_FROM_NAME', 'Too Fresh To Waste');
    const fromEmail = this.getDefaultSenderEmail();
    return `${fromName} <${fromEmail}>`;
  }

  private mapAttachments(attachments: Mail.Attachment[]): Array<{
    filename: string;
    content: string;
  }> {
    return attachments
      .filter(
        (
          attachment,
        ): attachment is Mail.Attachment & {
          filename: string;
          content: string | Buffer;
        } => {
          return (
            typeof attachment.filename === 'string' &&
            attachment.filename.length > 0 &&
            (typeof attachment.content === 'string' || Buffer.isBuffer(attachment.content))
          );
        },
      )
      .map(attachment => ({
        filename: attachment.filename,
        content:
          typeof attachment.content === 'string'
            ? Buffer.from(attachment.content).toString('base64')
            : attachment.content.toString('base64'),
      }));
  }

  private stripHtml(html: string): string {
    return html
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private getOrderConfirmationTemplate(data: Record<string, unknown>): string {
    return `
      <h2>Order Confirmed!</h2>
      <p>Hi ${data['userName']},</p>
      <p>Your order for "${data['offerTitle']}" has been confirmed.</p>
      <p><strong>Pickup Details:</strong></p>
      <ul>
        <li>Location: ${data['establishmentName']}</li>
        <li>Address: ${data['pickupAddress']}</li>
        <li>Time: ${data['pickupTime']}</li>
        <li>Order ID: ${data['orderId']}</li>
      </ul>
      <p>Please arrive during the specified pickup window and present your QR code.</p>
    `;
  }

  private getPickupReminderTemplate(data: Record<string, unknown>): string {
    return `
      <h2>Pickup Reminder</h2>
      <p>Hi ${data['userName']},</p>
      <p>This is a reminder that your order "${data['offerTitle']}" is ready for pickup!</p>
      <p><strong>Pickup Window:</strong> ${data['pickupTime']}</p>
      <p><strong>Location:</strong> ${data['establishmentName']}, ${data['pickupAddress']}</p>
      <p>Don't forget to bring your QR code!</p>
    `;
  }

  private getPasswordResetTemplate(data: Record<string, unknown>): string {
    return `
      <h2>Password Reset Request</h2>
      <p>Hi ${data['userName']},</p>
      <p>You requested a password reset for your Too Fresh To Waste account.</p>
      <p>Click the button below to reset your password:</p>
      <a href="${data['resetLink']}" class="button">Reset Password</a>
      <p>This link will expire in 1 hour.</p>
      <p>If you didn't request this, you can safely ignore this email.</p>
    `;
  }

  private getWelcomeTemplate(data: Record<string, unknown>): string {
    return `
      <h2>Welcome to Too Fresh To Waste!</h2>
      <p>Hi ${data['userName']},</p>
      <p>Welcome to our community dedicated to reducing food waste!</p>
      <p>You can now:</p>
      <ul>
        <li>Discover great deals on surplus food near you</li>
        <li>Save money while helping the environment</li>
        <li>Support local businesses</li>
      </ul>
      <p>Start exploring offers in your area!</p>
      <a href="${data['appLink']}" class="button">Start Exploring</a>
    `;
  }
}
