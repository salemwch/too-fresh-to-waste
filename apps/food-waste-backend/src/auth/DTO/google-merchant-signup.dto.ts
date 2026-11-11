import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { SanitizePhoneNumber, SanitizeText } from '../../common/decorators/sanitize.decorator';

import { BusinessInfoDto } from './register.dto';

/**
 * `POST /auth/google/merchant-signup`: the Google identity and the business in
 * one request, so nothing is written until both are known. The phone is
 * checked by the service (400 `INVALID_PHONE`, before the token is verified so
 * the nonce survives a typo), with the same normalizer as `POST /auth/register`.
 */
export class GoogleMerchantSignupDto {
  @ApiProperty({
    type: String,
    description:
      'Google ID token from Sign In With Google, carrying the nonce from GET /auth/google/nonce',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  idToken!: string;

  @ApiProperty({
    type: String,
    description:
      'The business phone, international (+21620123456) or national (20123456): from the Places listing or typed by the merchant',
    example: '+21620123456',
  })
  @SanitizePhoneNumber()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  phoneNumber!: string;

  @ApiProperty({
    type: () => BusinessInfoDto,
    description:
      'The business: picked in Google Places, or entered by hand (locationSource manual)',
  })
  @IsObject()
  @ValidateNested()
  @Type(() => BusinessInfoDto)
  businessInfo!: BusinessInfoDto;

  @ApiPropertyOptional({ type: String, description: 'Referral code from an invite link' })
  @IsOptional()
  @SanitizeText()
  @IsString()
  @MinLength(4, { message: 'Referral code must be at least 4 characters' })
  @MaxLength(20, { message: 'Referral code cannot exceed 20 characters' })
  referralCode?: string | undefined;
}
