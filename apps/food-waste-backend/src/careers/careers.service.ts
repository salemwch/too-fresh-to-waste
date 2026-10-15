import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { EmailService } from '../email/email.service';

import {
  CreateCareerApplicationDto,
  type CareerPosition,
} from './dto/create-career-application.dto';
import { CareerApplication, CareerApplicationDocument } from './schemas/career-application.schema';

/** How a role reads in the internal notification (the team's language is English). */
const POSITION_LABEL: Record<CareerPosition, string> = {
  backend: 'Backend Developer',
  growth: 'Growth & Marketing',
  brand: 'Brand & Community',
  frontend: 'Frontend Developer - Mobile & Web',
  open: 'Open application',
};

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** A honeypot counts as filled when it holds anything but blank text. */
function isFilled(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  return typeof value !== 'string' || value.trim() !== '';
}

/** Everything an applicant typed is text in the email, never markup. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char] ?? char);
}

@Injectable()
export class CareersService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(CareersService.name);
  /** Notifications still sending, so a shutdown can let them finish. */
  private readonly pendingNotifications = new Set<Promise<void>>();
  private readonly notifyEmail =
    process.env['CAREERS_NOTIFY_EMAIL'] ?? 'contact@toofreshtowaste.com';

  constructor(
    @InjectModel(CareerApplication.name)
    private readonly applicationModel: Model<CareerApplicationDocument>,
    private readonly emailService: EmailService,
  ) {}

  /**
   * Stores the application, then tells the team without waiting. The
   * notification is best-effort: the application is already safe in the
   * database, and `sendEmail` retries with backoff for several seconds, so the
   * applicant's response must not wait on it. A failure is logged with the
   * application id so the team can find it in the collection.
   */
  async apply(dto: CreateCareerApplicationDto): Promise<void> {
    if (isFilled(dto.website)) {
      // A bot filled the hidden field. Same response as a real application,
      // nothing stored, nothing sent, and no applicant data in the log.
      this.logger.log('Career application dropped by the honeypot');
      return;
    }

    const application = await this.applicationModel.create({
      name: dto.name,
      email: dto.email,
      phone: dto.phone ?? '',
      position: dto.position,
      profileUrl: dto.profileUrl ?? '',
      letter: dto.letter,
      locale: dto.locale ?? 'en',
    });
    const id = String(application._id);
    this.logger.log(`Career application ${id} for ${dto.position}`);

    const notification: Promise<void> = this.sendNotification(dto)
      .then(sent => {
        // sendEmail reports failure by returning false; it never throws.
        if (!sent) {
          this.logger.error(`Career application ${id}: team notification was not sent`);
        }
      })
      .catch((err: unknown) => {
        this.logger.error(
          `Career application ${id}: team notification failed`,
          err instanceof Error ? err.stack : String(err),
        );
      })
      .finally(() => this.pendingNotifications.delete(notification));
    this.pendingNotifications.add(notification);
  }

  /**
   * A deploy or PM2 reload calls app.close() and then exits. Without this, a
   * notification still inside sendEmail's retry backoff would be cut off with
   * no log line, and the application would sit in the database unannounced.
   * main.ts bounds the whole shutdown (SHUTDOWN_TIMEOUT_MS), so this cannot
   * hold the process indefinitely.
   */
  async beforeApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.pendingNotifications]);
  }

  private async sendNotification(dto: CreateCareerApplicationDto): Promise<boolean> {
    const role = POSITION_LABEL[dto.position];
    const name = escapeHtml(dto.name);
    const email = escapeHtml(dto.email);
    const phone = dto.phone ? escapeHtml(dto.phone) : '';
    const profile = dto.profileUrl ? escapeHtml(dto.profileUrl) : '';
    const letter = escapeHtml(dto.letter).replace(/\n/g, '<br />');

    const row = (label: string, value: string) =>
      `<tr><td style="padding:8px 0;color:#666;width:140px;vertical-align:top;">${label}</td><td style="padding:8px 0;color:#1E4448;">${value}</td></tr>`;

    const html = `
      <!DOCTYPE html>
      <html>
      <body style="font-family:Arial,sans-serif;background:#f9f3f0;padding:24px;">
        <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;">
          <div style="background:#1E4448;padding:28px 32px;">
            <p style="color:rgba(255,255,255,0.6);font-size:11px;text-transform:uppercase;letter-spacing:0.2em;margin:0 0 6px;">Too Fresh To Waste - Careers</p>
            <h1 style="color:#fff;font-size:22px;margin:0;">New application: ${escapeHtml(role)}</h1>
          </div>
          <div style="padding:32px;">
            <table style="width:100%;border-collapse:collapse;font-size:14px;">
              ${row('Name', `<strong>${name}</strong>`)}
              ${row('Email', `<a href="mailto:${email}" style="color:#017C6E;">${email}</a>`)}
              ${phone ? row('Phone', phone) : ''}
              ${profile ? row('Profile', `<a href="${profile}" style="color:#017C6E;">${profile}</a>`) : ''}
              ${row('Language', dto.locale ?? 'en')}
            </table>
            <h2 style="font-size:15px;color:#1E4448;margin:24px 0 8px;">Their story</h2>
            <div style="padding:16px;background:#f9f3f0;border-radius:8px;color:#444;font-size:14px;line-height:1.6;">${letter}</div>
          </div>
        </div>
      </body>
      </html>
    `;

    // null marks an absent optional field; '' is a deliberate blank line.
    const text = [
      `New application: ${role}`,
      '',
      `Name: ${dto.name}`,
      `Email: ${dto.email}`,
      dto.phone ? `Phone: ${dto.phone}` : null,
      dto.profileUrl ? `Profile: ${dto.profileUrl}` : null,
      `Language: ${dto.locale ?? 'en'}`,
      '',
      dto.letter,
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    const sent = await this.emailService.sendEmail({
      to: this.notifyEmail,
      // The DTO already collapsed whitespace in the name, so no line break
      // can reach the subject header.
      subject: `New application - ${role} - ${dto.name}`,
      html,
      text,
    });
    return sent;
  }
}
