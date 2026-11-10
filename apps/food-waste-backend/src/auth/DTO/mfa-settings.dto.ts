import { MFA_APP_CODE_PATTERN, MFA_CODE_PATTERN, PASSWORD_MAX_LENGTH } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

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
    description: 'otpauth://totp/... with the secret and the issuer "Too Fresh To Waste"',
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

/** `POST /auth/mfa/verify-setup` and `POST /auth/mfa/backup-codes/regenerate`. */
export class MfaBackupCodesResponseDto {
  @ApiProperty({
    type: [String],
    description:
      'Ten single-use backup codes (eight characters, A-Z and 0-9). Shown once: only their hashes are kept.',
    example: ['K7Q2M9XA', 'P4D8W1ZC'],
  })
  backupCodes!: string[];
}

/** `GET /auth/mfa/status` and `POST /auth/mfa/disable`. */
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
