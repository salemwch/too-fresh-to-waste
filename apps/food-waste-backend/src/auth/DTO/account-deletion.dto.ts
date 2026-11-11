import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

import { CurrentPasswordField } from './reauthentication.dto';

/** Longest closure reason kept: a few sentences, never a document. */
export const ACCOUNT_DELETION_REASON_MAX_LENGTH = 500;

/**
 * `DELETE /auth/me`: why the account is closed (kept with it for the 30 days
 * an admin can restore it, then anonymised), and the re-authentication that
 * comes first (OWASP ASVS 4.0.3 3.3.4).
 */
export class DeleteAccountDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: ACCOUNT_DELETION_REASON_MAX_LENGTH,
    description: 'Why the account is closed, in the user’s words',
  })
  @IsOptional()
  @IsString()
  @MaxLength(ACCOUNT_DELETION_REASON_MAX_LENGTH)
  reason?: string;

  @CurrentPasswordField()
  currentPassword?: string;
}

/** `DELETE /auth/me`: the `data` of the envelope. */
export class AccountDeletedResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  success!: boolean;
}
