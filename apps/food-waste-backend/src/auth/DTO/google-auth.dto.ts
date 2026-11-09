import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class GoogleAuthDto {
  @ApiProperty({ type: String, description: 'Google ID token from Sign In With Google' })
  @IsString()
  @IsNotEmpty()
  idToken!: string;

  @ApiPropertyOptional({ type: String, description: 'Referral code from invite link' })
  @IsOptional()
  @IsString()
  @MinLength(4, { message: 'Referral code must be at least 4 characters' })
  @MaxLength(20, { message: 'Referral code cannot exceed 20 characters' })
  referralCode?: string | undefined;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Sign in only (the web login page): an email with no account, or only an unverified consumer or merchant one, answers 404 GOOGLE_ACCOUNT_NOT_FOUND instead of creating or recovering an account. An unverified account of another role answers 401 ACCOUNT_INACTIVE first. Omitted by the mobile app.',
  })
  @IsOptional()
  @IsBoolean()
  signInOnly?: boolean | undefined;
}
