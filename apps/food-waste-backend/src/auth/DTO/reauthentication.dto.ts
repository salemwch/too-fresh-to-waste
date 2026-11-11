import { PASSWORD_MAX_LENGTH } from '@foodwaste/shared';
import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * The `currentPassword` of a request that re-authenticates
 * (ReauthenticationService): two-step setup, signing devices out, closing the
 * account. One definition, so every such route documents and validates it the
 * same way.
 */
export function CurrentPasswordField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: String,
      format: 'password',
      maxLength: PASSWORD_MAX_LENGTH,
      description:
        'The current password, required when the account has one (400 CURRENT_PASSWORD_INCORRECT). An account without a password (Google, Facebook, Apple) sends none and needs a sign-in less than ten minutes old (403 RECENT_SIGN_IN_REQUIRED).',
    }),
    IsOptional(),
    IsString(),
    MaxLength(PASSWORD_MAX_LENGTH),
  );
}

/**
 * `POST /auth/terminate-session/:sessionId` (another device),
 * `POST /auth/sessions/end-others` and `POST /auth/logout-all`:
 * re-authentication before a device is signed out (OWASP ASVS 4.0.3 3.3.4).
 */
export class ReauthenticationDto {
  @CurrentPasswordField()
  currentPassword?: string;
}
