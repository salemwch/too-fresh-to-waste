import { SUPPORT_EMAIL } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { escapeHtml, escapeHtmlWithBreaks } from '../common/utils/escape-html.util';
import { EmailService } from '../email/email.service';

import { CreateEnterpriseInquiryDto } from './dto/create-enterprise-inquiry.dto';
import { EnterpriseInquiry, EnterpriseInquiryDocument } from './schemas/enterprise-inquiry.schema';
import { PRODUCT_NAME } from '../common/constants/product.constant';

@Injectable()
export class EnterpriseService {
  private readonly logger = new Logger(EnterpriseService.name);
  private readonly notifyEmail = process.env['ENTERPRISE_NOTIFY_EMAIL'] ?? SUPPORT_EMAIL;

  constructor(
    @InjectModel(EnterpriseInquiry.name)
    private readonly inquiryModel: Model<EnterpriseInquiryDocument>,
    private readonly emailService: EmailService,
  ) {}

  async createInquiry(dto: CreateEnterpriseInquiryDto): Promise<void> {
    // IsOptional lets `null` through, and the schema default applies only to a
    // missing path: store the coalesced phone, never the raw body's null.
    const phone = dto.phone?.trim() ?? '';
    await this.inquiryModel.create({ ...dto, phone });
    this.logger.log(`Enterprise inquiry from ${dto.email} (${dto.companyName})`);

    this.sendNotification(dto, phone).catch(err =>
      this.logger.error(`Enterprise notification email failed for ${dto.email}:`, err),
    );
  }

  private async sendNotification(dto: CreateEnterpriseInquiryDto, phone: string): Promise<void> {
    const safe = {
      companyName: escapeHtml(dto.companyName),
      name: escapeHtml(`${dto.firstName} ${dto.lastName}`),
      email: escapeHtml(dto.email),
      phone: escapeHtml(phone),
      message: dto.message ? escapeHtmlWithBreaks(dto.message) : '',
    };
    const html = `
      <!DOCTYPE html>
      <html>
      <body style="font-family:Arial,sans-serif;background:#f9f3f0;padding:24px;">
        <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;">
          <div style="background:#1E4448;padding:28px 32px;">
            <p style="color:rgba(255,255,255,0.6);font-size:11px;text-transform:uppercase;letter-spacing:0.2em;margin:0 0 6px;">${PRODUCT_NAME}</p>
            <h1 style="color:#fff;font-size:22px;margin:0;">New Enterprise Inquiry</h1>
          </div>
          <div style="padding:32px;">
            <table style="width:100%;border-collapse:collapse;font-size:14px;">
              <tr><td style="padding:8px 0;color:#666;width:140px;">Company</td><td style="padding:8px 0;font-weight:600;color:#1E4448;">${safe.companyName}</td></tr>
              <tr><td style="padding:8px 0;color:#666;">Name</td><td style="padding:8px 0;font-weight:600;color:#1E4448;">${safe.name}</td></tr>
              <tr><td style="padding:8px 0;color:#666;">Email</td><td style="padding:8px 0;"><a href="mailto:${safe.email}" style="color:#F55449;">${safe.email}</a></td></tr>
              ${
                phone
                  ? `<tr><td style="padding:8px 0;color:#666;">Phone</td><td style="padding:8px 0;font-weight:600;color:#1E4448;">${safe.phone}</td></tr>`
                  : ''
              }
              ${
                safe.message
                  ? `<tr><td style="padding:8px 0;color:#666;vertical-align:top;">Message</td><td style="padding:8px 0;color:#444;">${safe.message}</td></tr>`
                  : ''
              }
            </table>
            <div style="margin-top:24px;padding:16px;background:#f9f3f0;border-radius:8px;">
              <p style="margin:0;font-size:13px;color:#888;">Reply directly to <a href="mailto:${safe.email}" style="color:#F55449;">${safe.email}</a>${phone ? ` or call <strong>${safe.phone}</strong>` : ''} to follow up within 24 hours.</p>
            </div>
          </div>
        </div>
      </body>
      </html>
    `;

    const text = [
      `New Enterprise Inquiry - ${PRODUCT_NAME}`,
      '',
      `Company: ${dto.companyName}`,
      `Name: ${dto.firstName} ${dto.lastName}`,
      `Email: ${dto.email}`,
      phone ? `Phone: ${phone}` : '',
      dto.message ? `Message: ${dto.message}` : '',
      '',
      'Reply within 24 hours.',
    ]
      .filter(Boolean)
      .join('\n');

    await this.emailService.sendEmail({
      to: this.notifyEmail,
      subject: `New enterprise inquiry - ${dto.companyName}`,
      html,
      text,
      // From stays our domain (DMARC); Reply in the team's mail client answers
      // the company contact. @IsEmail() has already refused any line break.
      replyTo: dto.email,
    });
  }
}
