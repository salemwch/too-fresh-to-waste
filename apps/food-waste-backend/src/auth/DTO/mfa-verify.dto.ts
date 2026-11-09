import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

import {
  GoogleSignInDeviceDto,
  GoogleSignInTokensDto,
  GoogleSignInUserDto,
} from './google-auth-response.dto';

/** Six digits from the authenticator app, or one of the eight-character backup codes. */
const MFA_CODE_PATTERN = /^(?:\d{6}|[A-Z0-9]{8})$/;

/** `POST /auth/mfa/verify`: the challenge a sign-in returned, and the code. */
export class MfaVerifyDto {
  @ApiProperty({
    type: String,
    description:
      'The opaque `mfaToken` a sign-in returned with `requiresMFA`. Single use, valid five minutes, five codes at most.',
    minLength: 1,
    maxLength: 128,
  })
  @IsString()
  @Length(1, 128)
  mfaToken!: string;

  @ApiProperty({
    type: String,
    description: 'Six digits from the authenticator app, or an eight-character backup code',
    example: '123456',
    pattern: MFA_CODE_PATTERN.source,
  })
  @IsString()
  @Matches(MFA_CODE_PATTERN)
  code!: string;
}

/**
 * `POST /auth/mfa/verify`: the `data` of the envelope (its `message` goes to the
 * envelope). Tokens are also set as HttpOnly cookies.
 */
export class MfaVerifyResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  success!: boolean;

  @ApiProperty({ type: () => GoogleSignInUserDto })
  user!: GoogleSignInUserDto;

  @ApiProperty({ type: () => GoogleSignInTokensDto })
  tokens!: GoogleSignInTokensDto;

  @ApiPropertyOptional({
    type: String,
    description: 'The refresh-token family: the id GET /auth/sessions lists',
  })
  sessionId?: string;

  @ApiPropertyOptional({ type: () => GoogleSignInDeviceDto })
  deviceInfo?: GoogleSignInDeviceDto;
}
