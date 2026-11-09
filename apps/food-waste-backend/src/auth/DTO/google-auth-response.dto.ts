import { UserRole, UserStatus } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** `GET /auth/google/nonce`: the nonce to hand to Sign In With Google. */
export class GoogleNonceResponseDto {
  @ApiProperty({
    type: String,
    description:
      '32 random bytes, base64url. Single use, valid one hour; also set as the HttpOnly g_nonce cookie.',
    example: 'q3J0u1x2yZ8kVbN4mW9pR7sT6aE5dC0fH1gJ2kL3mN4',
  })
  nonce!: string;
}

/** The signed-in account, as every Google route returns it. */
export class GoogleSignInUserDto {
  @ApiProperty({ type: String, example: '507f1f77bcf86cd799439011' })
  userId!: string;

  @ApiProperty({ type: String, example: 'Amel' })
  firstName!: string;

  @ApiProperty({ type: String, description: 'Empty when Google gives no family name', example: '' })
  lastName!: string;

  @ApiProperty({ type: String, example: 'amel@example.com' })
  email!: string;

  @ApiProperty({ type: String, enum: Object.values(UserRole), example: UserRole.MERCHANT })
  role!: UserRole;

  @ApiProperty({ type: String, enum: Object.values(UserStatus), example: UserStatus.ACTIVE })
  status!: UserStatus;

  @ApiProperty({ type: Boolean })
  isEmailVerified!: boolean;

  @ApiProperty({ type: Boolean })
  isPhoneVerified!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  profileImage?: string | null;

  @ApiPropertyOptional({ type: String, description: 'E.164', example: '+21620123456' })
  phoneNumber?: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  lastLoginAt?: string;
}

export class GoogleSignInTokensDto {
  @ApiProperty({ type: String })
  accessToken!: string;

  @ApiProperty({ type: String })
  refreshToken!: string;

  @ApiProperty({ type: Number, description: 'Seconds until the access token expires' })
  expiresIn!: number;

  @ApiProperty({ type: String, enum: ['Bearer'] })
  tokenType!: 'Bearer';
}

export class GoogleSignInDeviceDto {
  @ApiPropertyOptional({ type: String, example: 'Windows' })
  platform?: string;

  @ApiPropertyOptional({ type: String, example: 'Chrome' })
  browser?: string;
}

/**
 * `POST /auth/google` and `POST /auth/google/merchant-signup`: the `data` of
 * the envelope. Tokens are also set as HttpOnly cookies for the web. An
 * account with two-step verification on gets `requiresMFA` and `mfaToken`
 * instead, with no tokens and no cookies: `POST /auth/mfa/verify` issues them.
 */
export class GoogleSignInResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  success!: boolean;

  @ApiProperty({ type: () => GoogleSignInUserDto })
  user!: GoogleSignInUserDto;

  @ApiPropertyOptional({
    type: () => GoogleSignInTokensDto,
    description: 'Absent when requiresMFA is true',
  })
  tokens?: GoogleSignInTokensDto;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'True when the account has two-step verification on: no session yet',
  })
  requiresMFA?: boolean;

  @ApiPropertyOptional({
    type: String,
    description: 'Opaque, single use, five minutes: send it with the code to POST /auth/mfa/verify',
  })
  mfaToken?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'The refresh-token family: the id GET /auth/sessions lists',
  })
  sessionId?: string;

  @ApiPropertyOptional({ type: () => GoogleSignInDeviceDto })
  deviceInfo?: GoogleSignInDeviceDto;
}
