import { randomBytes } from 'crypto';

import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as argon2 from 'argon2';
import { Model, Types } from 'mongoose';

import { InvitationStatus, OrganizationRole, UserRole, UserStatus } from '@foodwaste/shared';

import { PasswordPolicyService } from '../auth/services/password-policy.service';
import { USER_PASSWORD_HASH_OPTIONS } from '../auth/utils/password-hash';
import { EmailService } from '../email/email.service';
import { UsersService } from '../users/user.service';

import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { InviteMemberDto } from './dto/invite-member.dto';
import { OrganizationsService } from './organizations.service';
import {
  OrganizationInvitation,
  OrganizationInvitationDocument,
} from './schemas/organization-invitation.schema';

import { appError } from '../common/errors';
import { PRODUCT_NAME } from '../common/constants/product.constant';
/** 7 days in milliseconds */
const INVITATION_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class OrganizationsInvitationService {
  private readonly logger = new Logger(OrganizationsInvitationService.name);

  constructor(
    @InjectModel(OrganizationInvitation.name)
    private readonly invitationModel: Model<OrganizationInvitationDocument>,
    private readonly organizationsService: OrganizationsService,
    private readonly usersService: UsersService,
    private readonly emailService: EmailService,
    private readonly passwordPolicyService: PasswordPolicyService,
  ) {}

  /**
   * Invite a new member (location manager) to the organization.
   * Owner only — the org lookup enforces this.
   */
  async invite(
    orgId: string,
    dto: InviteMemberDto,
    invitedByUserId: string,
  ): Promise<OrganizationInvitationDocument> {
    const org = await this.organizationsService.findById(orgId);

    if (org.ownerId.toString() !== invitedByUserId) {
      throw new ForbiddenException(appError('ORGANIZATION_OWNER_ONLY'));
    }

    // Check the assigned establishment belongs to this org.
    // Query the establishment directly by its own organizationId field — this is always
    // correct even for establishments created before org.establishmentIds was being synced.
    if (!Types.ObjectId.isValid(dto.assignedEstablishmentId)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }
    const establishment = await this.invitationModel.db.collection('establishments').findOne({
      _id: new Types.ObjectId(dto.assignedEstablishmentId),
      organizationId: org._id,
      isDeleted: { $ne: true },
    });
    if (!establishment) {
      throw new BadRequestException(appError('ORGANIZATION_ESTABLISHMENT_MISMATCH'));
    }

    // Prevent duplicate pending invitations for the same email + org
    const existingPending = await this.invitationModel
      .findOne({
        organizationId: new Types.ObjectId(orgId),
        email: dto.email.toLowerCase(),
        status: InvitationStatus.PENDING,
        expiresAt: { $gt: new Date() },
      })
      .exec();

    if (existingPending) {
      throw new ConflictException(appError('INVITATION_ALREADY_PENDING'));
    }

    // Check if the user already exists and has an account
    const existingUser = await this.usersService.findByEmail(dto.email);
    if (existingUser) {
      throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
    }

    // Clean up orphaned accepted/expired invitations for the same email in this org.
    // This happens when a user is removed directly from the database and then re-invited
    // with the same email — the old accepted record would otherwise show as a ghost entry.
    await this.invitationModel
      .deleteMany({
        organizationId: new Types.ObjectId(orgId),
        email: dto.email.toLowerCase(),
        status: { $in: [InvitationStatus.ACCEPTED, InvitationStatus.EXPIRED] },
      })
      .exec();

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITATION_EXPIRY_MS);

    const invitation = new this.invitationModel({
      organizationId: new Types.ObjectId(orgId),
      email: dto.email.toLowerCase(),
      role: OrganizationRole.LOCATION_MANAGER,
      assignedEstablishmentId: new Types.ObjectId(dto.assignedEstablishmentId),
      status: InvitationStatus.PENDING,
      invitedBy: new Types.ObjectId(invitedByUserId),
      token,
      expiresAt,
    });

    const saved = await invitation.save();

    this.logger.log(
      `Invitation created for ${dto.email} to org ${orgId} by user ${invitedByUserId}`,
    );

    // Fire-and-forget: send invitation email
    this.sendInvitationEmail(dto.email, org.name, token).catch((error: unknown) => {
      this.logger.error(
        `Failed to send invitation email to ${dto.email}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    });

    return saved;
  }

  /**
   * Accept an invitation: validate token, create the user account, mark accepted.
   */
  async accept(dto: AcceptInvitationDto): Promise<{ message: string }> {
    const invitation = await this.invitationModel.findOne({ token: dto.token }).exec();

    if (!invitation) {
      throw new NotFoundException(appError('INVITATION_NOT_FOUND'));
    }

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(appError('INVITATION_NOT_VALID'));
    }

    if (invitation.expiresAt < new Date()) {
      // Mark as expired
      invitation.status = InvitationStatus.EXPIRED;
      await invitation.save();
      throw new BadRequestException(appError('INVITATION_EXPIRED'));
    }

    // The same strength rules as register and reset (common, repetitive or
    // guessable passwords), not only the DTO's length and character classes.
    this.passwordPolicyService.validatePasswordStrength(dto.password, {
      email: invitation.email,
      firstName: dto.firstName,
      lastName: dto.lastName,
    });

    const hashedPassword = await argon2.hash(dto.password, USER_PASSWORD_HASH_OPTIONS);

    // Clicking the invitation link from their inbox proves email ownership —
    // no separate verification step needed (same pattern as Slack / GitHub Teams).
    await this.usersService.createLocationManager({
      email: invitation.email,
      password: hashedPassword,
      firstName: dto.firstName,
      lastName: dto.lastName,
      role: UserRole.LOCATION_MANAGER,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      assignedEstablishmentId: invitation.assignedEstablishmentId.toString(),
      organizationId: invitation.organizationId.toString(),
      ...(dto.phoneNumber ? { phoneNumber: dto.phoneNumber } : {}),
    });

    // Mark invitation as accepted
    invitation.status = InvitationStatus.ACCEPTED;
    invitation.acceptedAt = new Date();
    await invitation.save();

    this.logger.log(`Invitation accepted: ${invitation._id} for email ${invitation.email}`);

    return { message: 'Invitation accepted. Your account has been created.' };
  }

  /**
   * List all invitations for an organization (owner only).
   */
  async findByOrganization(
    orgId: string,
    userId: string,
  ): Promise<OrganizationInvitationDocument[]> {
    const org = await this.organizationsService.findById(orgId);

    if (org.ownerId.toString() !== userId) {
      throw new ForbiddenException(appError('ORGANIZATION_OWNER_ONLY'));
    }

    return this.invitationModel
      .find({ organizationId: new Types.ObjectId(orgId) })
      .sort({ createdAt: -1 })
      .exec();
  }

  /**
   * Revoke a pending invitation (owner only).
   */
  async revoke(invitationId: string, userId: string): Promise<{ message: string }> {
    if (!Types.ObjectId.isValid(invitationId)) {
      throw new BadRequestException(appError('INVALID_ID'));
    }

    const invitation = await this.invitationModel.findById(invitationId).exec();

    if (!invitation) {
      throw new NotFoundException(appError('INVITATION_NOT_FOUND'));
    }

    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(appError('INVITATION_NOT_PENDING'));
    }

    // Verify the caller owns the organization
    const org = await this.organizationsService.findById(invitation.organizationId.toString());

    if (org.ownerId.toString() !== userId) {
      throw new ForbiddenException(appError('ORGANIZATION_OWNER_ONLY'));
    }

    invitation.status = InvitationStatus.REVOKED;
    await invitation.save();

    this.logger.log(`Invitation ${invitationId} revoked by user ${userId}`);
    return { message: 'Invitation revoked successfully' };
  }

  /**
   * Public: verify an invitation token and return org/establishment context.
   */
  async getByToken(token: string): Promise<{
    email: string;
    organizationName: string;
    assignedEstablishmentId: string;
    expiresAt: Date;
    isValid: boolean;
  }> {
    const invitation = await this.invitationModel
      .findOne({ token })
      .populate<{ organizationId: { name: string } }>('organizationId', 'name')
      .exec();

    if (!invitation) {
      throw new NotFoundException(appError('INVITATION_NOT_FOUND'));
    }

    const isValid =
      invitation.status === InvitationStatus.PENDING && invitation.expiresAt > new Date();

    const orgName =
      typeof invitation.organizationId === 'object' &&
      invitation.organizationId !== null &&
      'name' in invitation.organizationId
        ? (invitation.organizationId as unknown as { name: string }).name
        : 'Unknown Organization';

    return {
      email: invitation.email,
      organizationName: orgName,
      assignedEstablishmentId: invitation.assignedEstablishmentId.toString(),
      expiresAt: invitation.expiresAt,
      isValid,
    };
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private async sendInvitationEmail(
    recipientEmail: string,
    organizationName: string,
    token: string,
  ): Promise<void> {
    const frontendUrl =
      process.env['FRONTEND_URL'] ?? process.env['WEB_FRONTEND_URL'] ?? 'http://localhost:3001';

    const invitationUrl = `${frontendUrl}/accept-invitation?token=${encodeURIComponent(token)}`;

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You're invited to join ${organizationName}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:Inter,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f5;padding:40px 0;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background-color:#1E4448;padding:32px 40px;text-align:center;">
              <h1 style="color:#ffffff;font-size:24px;margin:0;font-weight:700;">${PRODUCT_NAME}</h1>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:40px;">
              <h2 style="color:#1E4448;font-size:20px;margin:0 0 16px;">You've been invited!</h2>
              <p style="color:#374151;font-size:15px;line-height:1.6;margin:0 0 16px;">
                You have been invited to join <strong>${organizationName}</strong> as a Location Manager
                on the ${PRODUCT_NAME} platform.
              </p>
              <p style="color:#374151;font-size:15px;line-height:1.6;margin:0 0 32px;">
                Click the button below to create your account and accept the invitation.
                This link expires in <strong>7 days</strong>.
              </p>
              <!-- CTA -->
              <table cellpadding="0" cellspacing="0" style="margin:0 auto 32px;">
                <tr>
                  <td style="background-color:#1E4448;border-radius:8px;padding:14px 32px;text-align:center;">
                    <a href="${invitationUrl}" style="color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;">
                      Accept Invitation
                    </a>
                  </td>
                </tr>
              </table>
              <p style="color:#6b7280;font-size:13px;margin:0;">
                If the button doesn't work, copy and paste this URL into your browser:<br />
                <a href="${invitationUrl}" style="color:#1E4448;word-break:break-all;">${invitationUrl}</a>
              </p>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background-color:#f9fafb;padding:24px 40px;border-top:1px solid #e5e7eb;text-align:center;">
              <p style="color:#9ca3af;font-size:12px;margin:0;">
                If you did not expect this invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    const text = [
      `You've been invited to join ${organizationName} as a Location Manager on ${PRODUCT_NAME}.`,
      '',
      'Accept your invitation by visiting:',
      invitationUrl,
      '',
      'This link expires in 7 days.',
      '',
      'If you did not expect this invitation, you can safely ignore this email.',
    ].join('\n');

    await this.emailService.sendEmail({
      to: recipientEmail,
      subject: `You're invited to join ${organizationName} on ${PRODUCT_NAME}`,
      html,
      text,
    });
  }
}
