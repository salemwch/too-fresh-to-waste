import type { LoginInput } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsString, IsOptional, IsBoolean } from 'class-validator';

import { SanitizeEmail } from '../../common/decorators/sanitize.decorator';

export class LoginDto implements LoginInput {
  @ApiProperty({
    description: 'User email address',
    example: 'john.doe@example.com',
    format: 'email',
  })
  @SanitizeEmail()
  @IsEmail()
  email!: string;

  @ApiProperty({
    description: 'User password',
    example: 'SecureP@ssw0rd!',
    format: 'password',
    minLength: 8,
  })
  @IsString()
  password!: string;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Keep session active for 30 days (default: 7 days)',
    example: false,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  rememberMe?: boolean | undefined;

  /**
   * CAPTCHA token from client (required after failed login attempts)
   * PRODUCTION-READY IMPROVEMENT
   */
  @ApiPropertyOptional({
    type: String,
    description: 'CAPTCHA verification token (required after 3 failed login attempts)',
    example: 'captcha_token_abc123xyz',
  })
  @IsOptional()
  @IsString()
  captchaToken?: string | undefined;
}
