import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, buildPasswordRegex } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsString,
  Matches,
  MinLength,
  MaxLength,
  IsOptional,
  IsIn,
} from 'class-validator';

import type { CreateUserInput } from '@foodwaste/shared';

import { IsValidPhoneNumber } from '../../common/validators/is-valid-phone-number.validator';
import {
  PUBLIC_REGISTRATION_ROLES,
  type PublicRegistrationRole,
} from '../constants/public-registration-roles.constant';

function trimTransform({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function normalizedEmailTransform({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.toLowerCase().trim() : value;
}

export class CreateUserDto implements CreateUserInput {
  @ApiProperty({ type: String, format: 'email', maxLength: 255, example: 'amira@example.com' })
  @IsEmail()
  @MaxLength(255)
  @Transform(normalizedEmailTransform)
  email!: string;

  // The same rule as every other password input (register, reset, change).
  @ApiProperty({
    type: String,
    format: 'password',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    description: 'The shared password policy (buildPasswordRegex).',
  })
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(PASSWORD_MAX_LENGTH)
  @Matches(buildPasswordRegex(), { message: 'PASSWORD_POLICY' })
  password!: string;

  @ApiPropertyOptional({ type: String, maxLength: 100, description: 'Trimmed.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(trimTransform)
  firstName?: string;

  @ApiPropertyOptional({ type: String, maxLength: 100, description: 'Trimmed.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(trimTransform)
  lastName?: string;

  /**
   * Phone number validation using libphonenumber-js
   * Supports both international and national formats (Tunisia default)
   * Will be normalized to E.164 format before storage
   */
  @ApiPropertyOptional({
    type: String,
    example: '+21620123456',
    description: 'International (+...) or Tunisian national format; stored as E.164.',
  })
  @IsOptional()
  @IsString({ message: 'Phone number must be a string' })
  @Transform(trimTransform)
  @IsValidPhoneNumber({
    defaultCountry: 'TN',
    allowNationalFormat: true,
    required: true,
    message: 'Please provide a valid phone number (international format +... or national format)',
  })
  phoneNumber?: string | undefined;

  /**
   * Public sign-up input (`POST /users`): consumer or merchant only. Account
   * state (status, email verification) is never client input; the service sets
   * it. Privileged roles come from server-side workflows only - see
   * PUBLIC_REGISTRATION_ROLES.
   */
  @ApiPropertyOptional({
    enum: [...PUBLIC_REGISTRATION_ROLES],
    description: 'consumer when absent.',
  })
  @IsOptional()
  @IsIn(PUBLIC_REGISTRATION_ROLES)
  role?: PublicRegistrationRole | undefined;
}
