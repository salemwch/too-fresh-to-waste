import { MFA_APP_CODE_PATTERN, MFA_CODE_PATTERN, PASSWORD_MAX_LENGTH } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PRODUCT_NAME } from '../../common/constants/product.constant';

/** `POST /auth/mfa/setup`: re-authentication before a new secret is made. */
export class MfaSetupDto {
  @ApiPropertyOptional({
    type: String,
    format: 'password',
    maxLength: PASSWORD_MAX_LENGTH,
    description:
      'The current password, required when the account has one (400 CURRENT_PASSWORD_INCORRECT). An account without a password (Google, Facebook, Apple) sends none and needs a sign-in less than ten minutes old (403 RECENT_SIGN_IN_REQUIRED).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(PASSWORD_MAX_LENGTH)
  currentPassword?: string;
}

/** `POST /auth/mfa/verify-setup`: the first code from the app. */
export class MfaConfirmSetupDto {
  @ApiProperty({
    type: String,
    description: 'Six digits from the authenticator app, for the secret setup returned',
    example: '123456',
    pattern: MFA_APP_CODE_PATTERN.source,
  })
  @IsString()
  @Matches(MFA_APP_CODE_PATTERN)
  code!: string;
}

/** `POST /auth/mfa/disable` and `POST /auth/mfa/backup-codes/regenerate`: a code proves the owner. */
export class MfaCodeDto {
  @ApiProperty({
    type: String,
    description:
      'Six digits from the authenticator app, or an eight-character backup code (spent by this request)',
    example: '123456',
    pattern: MFA_CODE_PATTERN.source,
  })
  @IsString()
  @Matches(MFA_CODE_PATTERN)
  code!: string;
}

/** `POST /auth/mfa/setup`: what the authenticator app needs. Nothing is on until verify-setup. */
export class MfaSetupResponseDto {
  @ApiProperty({
    type: String,
    description: 'The otpauth URL as a PNG data URL, to scan',
    example: 'data:image/png;base64,iVBORw0KGgo...',
  })
  qrCode!: string;

  @ApiProperty({
    type: String,
    description: `otpauth://totp/... with the secret and the issuer "${PRODUCT_NAME}"`,
    example:
      'otpauth://totp/Too%20Fresh%20To%20Waste%3Aamel%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Too%20Fresh%20To%20Waste',
  })
  otpauthUrl!: string;

  @ApiProperty({
    type: String,
    description: 'The secret in base32, to type in by hand. Valid ten minutes, until confirmed.',
    example: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  })
  manualEntryKey!: string;
}

/** `POST /auth/mfa/backup-codes/regenerate` (and, with `otherSessions`, verify-setup). */
export class MfaBackupCodesResponseDto {
  @ApiProperty({
    type: [String],
    description:
      'Ten single-use backup codes (eight characters, A-Z and 0-9). Shown once: only their hashes are kept.',
    example: ['K7Q2M9XA', 'P4D8W1ZC'],
  })
  backupCodes!: string[];
}

/** `GET /auth/mfa/status` (and, with `otherSessions`, `POST /auth/mfa/disable`). */
export class MfaStatusResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  isEnabled!: boolean;

  @ApiProperty({
    type: Number,
    example: 10,
    description: 'Backup codes not yet used; 0 when two-step is off',
  })
  backupCodesRemaining!: number;
}

/**
 * What turning two-step on or off did to the account's other sessions:
 * - `ended`: at least one other session was signed out; this one stays;
 * - `all-ended`: every session was signed out, this one too (the caller
 *   must sign in again);
 * - `unchanged`: none was (there was none, or ending them failed).
 */
const OTHER_SESSIONS_OUTCOMES = ['ended', 'all-ended', 'unchanged'] as const;
export type OtherSessionsOutcome = (typeof OTHER_SESSIONS_OUTCOMES)[number];

const OTHER_SESSIONS_PROPERTY = {
  type: String,
  enum: OTHER_SESSIONS_OUTCOMES,
  example: 'ended',
  description:
    'What happened to the other sessions: ended (signed out, this one stays), all-ended (every session signed out, this one too: sign in again), unchanged (none signed out)',
} as const;

/** `POST /auth/mfa/verify-setup`: the backup codes, and what happened to the other sessions. */
export class MfaEnabledResponseDto extends MfaBackupCodesResponseDto {
  @ApiProperty(OTHER_SESSIONS_PROPERTY)
  otherSessions!: OtherSessionsOutcome;
}

/** `POST /auth/mfa/disable`: the new status, and what happened to the other sessions. */
export class MfaDisabledResponseDto extends MfaStatusResponseDto {
  @ApiProperty(OTHER_SESSIONS_PROPERTY)
  otherSessions!: OtherSessionsOutcome;
}
