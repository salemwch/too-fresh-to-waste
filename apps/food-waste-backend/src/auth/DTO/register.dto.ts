import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_SPECIAL_CHARS,
  PASSWORD_ERROR_MESSAGES,
  buildPasswordRegex,
  UserRole,
  EstablishmentType,
  ESTABLISHMENT_LOCATION_SOURCES,
  type EstablishmentLocationSource,
} from '@foodwaste/shared';
import type { RegisterInput } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsString,
  MinLength,
  MaxLength,
  Matches,
  IsOptional,
  IsEnum,
  IsNumber,
  Min,
  Max,
  ValidateNested,
  IsArray,
  ValidateIf,
  IsIn,
  IsObject,
  ValidateBy,
  type ValidationArguments,
} from 'class-validator';

import {
  SanitizeEmail,
  SanitizeText,
  SanitizePhoneNumber,
} from '../../common/decorators/sanitize.decorator';
import { IsValidPhoneNumber } from '../../common/validators/is-valid-phone-number.validator';
import {
  PUBLIC_REGISTRATION_ROLES,
  type PublicRegistrationRole,
} from '../../users/constants/public-registration-roles.constant';
import { LATITUDE, LONGITUDE } from '../../common/constants/coordinates.constant';

/** The body asks for a merchant account (`role: merchant`). */
function isMerchantSignup(body: object): boolean {
  return (body as { role?: unknown }).role === UserRole.MERCHANT;
}

/** A field the body carries (null and absent are both not sent). */
function isSent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** The business was entered by hand (`locationSource: 'manual'`), not picked in Google Places. */
function isManualBusiness(body: object): boolean {
  return (body as { locationSource?: unknown }).locationSource === 'manual';
}

/**
 * A field a manual business must not carry is checked whenever its key is in
 * the body, null included (the shared zod schema refuses null too); for a
 * Places business null stays "not sent".
 */
function isPresentForManualBusiness(body: object, key: string): boolean {
  const value = (body as Record<string, unknown>)[key];
  return isManualBusiness(body) ? value !== undefined : isSent(value);
}

/**
 * A field a manual business must not carry (a Google place id, Google place
 * types): refused when the business is manual and the field is in the body,
 * null included.
 */
function RefusedForManualBusiness(): PropertyDecorator {
  return ValidateBy({
    name: 'refusedForManualBusiness',
    validator: {
      validate: (value: unknown, args?: ValidationArguments): boolean =>
        !(args !== undefined && isManualBusiness(args.object) && value !== undefined),
      defaultMessage: () => 'VALIDATION_NOT_ALLOWED',
    },
  });
}

/**
 * Shortest city name a manual business may give (the admin review reads it).
 * Over 100 characters is refused by AddressComponentsDto.city itself.
 */
const MANUAL_CITY_MIN = 2;

/**
 * A manual business has no Google address to fall back on: its city is
 * required, 2-100 characters once trimmed (AddressComponentsDto trims it
 * before either bound, and it is stored trimmed). A Places business is not
 * held to it (its components are optional and default on write).
 */
function CityRequiredForManualBusiness(): PropertyDecorator {
  return ValidateBy({
    name: 'cityRequiredForManualBusiness',
    validator: {
      validate: (value: unknown, args?: ValidationArguments): boolean => {
        if (args === undefined || !isManualBusiness(args.object)) {
          return true;
        }
        const city = (value as { city?: unknown } | null | undefined)?.city;
        if (typeof city !== 'string') {
          return false;
        }
        return city.trim().length >= MANUAL_CITY_MIN;
      },
      defaultMessage: (args?: ValidationArguments) => {
        const city = (args?.value as { city?: unknown } | null | undefined)?.city;
        return typeof city === 'string' && city.trim() !== ''
          ? 'VALIDATION_INVALID'
          : 'VALIDATION_REQUIRED';
      },
    },
  });
}

/**
 * Nested DTO for address components from Google Places API
 */
class AddressComponentsDto {
  @ApiPropertyOptional({ type: String, example: 'Avenue Habib Bourguiba' })
  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'Street cannot exceed 200 characters' })
  street?: string | undefined;

  @ApiPropertyOptional({
    type: String,
    example: 'Tunis',
    description: 'Trimmed, then at most 100 characters.',
  })
  // Trimmed first: both bounds (here and CityRequiredForManualBusiness) and
  // the stored value are the city without its surrounding spaces.
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'City cannot exceed 100 characters' })
  city?: string | undefined;

  @ApiPropertyOptional({ type: String, example: '1000' })
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: 'Postal code cannot exceed 20 characters' })
  postalCode?: string | undefined;

  @ApiPropertyOptional({ type: String, example: 'Tunisia' })
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'Country cannot exceed 100 characters' })
  country?: string | undefined;
}

/**
 * The business a merchant sign-up describes: picked in Google Places
 * (`locationSource` absent or `google_places`, `googlePlaceId` required), or
 * entered by hand (`manual`: no `googlePlaceId` or `types`; the type, the
 * street line in `formattedAddress` and `addressComponents.city` required).
 * The pin of a manual business is checked against Tunisia by the server
 * (`MerchantAccountService.assertBusinessLocation`), not here, so the refusal
 * carries its own code (`LOCATION_OUTSIDE_TUNISIA`).
 */
export class BusinessInfoDto {
  @ApiPropertyOptional({
    type: String,
    enum: ESTABLISHMENT_LOCATION_SOURCES,
    default: 'google_places',
    description:
      'Where the location comes from. Absent is read as google_places (googlePlaceId required). manual: a business Google Maps does not list; googlePlaceId and types are refused, establishmentType, formattedAddress (the street line) and addressComponents.city are required, and the pin must be in Tunisia (400 LOCATION_OUTSIDE_TUNISIA).',
  })
  @IsOptional()
  @IsIn(ESTABLISHMENT_LOCATION_SOURCES)
  locationSource?: EstablishmentLocationSource | undefined;

  @ApiProperty({
    description: 'Business name from Google Places',
    example: 'Cafe De Tunis',
    minLength: 2,
    maxLength: 100,
  })
  @SanitizeText()
  @IsString({ message: 'Business name must be a string' })
  @MinLength(2, { message: 'Business name must be at least 2 characters' })
  @MaxLength(100, { message: 'Business name cannot exceed 100 characters' })
  name!: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Google Place ID. Required unless locationSource is manual, refused when it is.',
    example: 'ChIJZa7pLMDy4RIRkHFwgn4ruUc',
  })
  // Checked for a Places business, and for a manual one that sends it, null included (refused).
  @ValidateIf(o => !isManualBusiness(o) || isPresentForManualBusiness(o, 'googlePlaceId'))
  @RefusedForManualBusiness()
  @IsString({ message: 'Google Place ID must be a string' })
  @MinLength(1, { message: 'Google Place ID is required' })
  @MaxLength(300, { message: 'Google Place ID cannot exceed 300 characters' })
  googlePlaceId?: string | undefined;

  @ApiProperty({ description: 'Latitude', example: 36.8065 })
  @IsNumber({}, { message: 'Latitude must be a number' })
  @Min(LATITUDE.min, { message: 'Latitude must be between -90 and 90' })
  @Max(LATITUDE.max, { message: 'Latitude must be between -90 and 90' })
  latitude!: number;

  @ApiProperty({ description: 'Longitude', example: 10.1815 })
  @IsNumber({}, { message: 'Longitude must be a number' })
  @Min(LONGITUDE.min, { message: 'Longitude must be between -180 and 180' })
  @Max(LONGITUDE.max, { message: 'Longitude must be between -180 and 180' })
  longitude!: number;

  @ApiProperty({
    description:
      'Full formatted address from Google Places; for a manual business, the street line the merchant typed',
    example: 'Avenue Habib Bourguiba, Tunis 1000, Tunisia',
  })
  @SanitizeText()
  @IsString({ message: 'Formatted address must be a string' })
  @MinLength(1, { message: 'Formatted address is required' })
  @MaxLength(500, { message: 'Formatted address cannot exceed 500 characters' })
  formattedAddress!: string;

  @ApiPropertyOptional({
    type: () => AddressComponentsDto,
    description: 'Parsed address components. A manual business must send city (2-100 characters).',
  })
  @ValidateIf(
    o => isManualBusiness(o) || isSent((o as { addressComponents?: unknown }).addressComponents),
  )
  @IsObject()
  @CityRequiredForManualBusiness()
  @ValidateNested()
  @Type(() => AddressComponentsDto)
  addressComponents?: AddressComponentsDto | undefined;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Google Place types for mapping to EstablishmentType (refused for a manual business)',
    example: ['restaurant', 'food', 'point_of_interest'],
  })
  // Optional for a Places business; a manual one sending it, null included, is refused.
  @ValidateIf(o => isPresentForManualBusiness(o, 'types'))
  @RefusedForManualBusiness()
  @IsArray()
  @IsString({ each: true })
  types?: string[] | undefined;

  @ApiPropertyOptional({
    description:
      'Merchant-selected establishment type, overrides Google Places inference. Required for a manual business.',
    enum: EstablishmentType,
  })
  @ValidateIf(
    o => isManualBusiness(o) || isSent((o as { establishmentType?: unknown }).establishmentType),
  )
  @IsEnum(EstablishmentType)
  establishmentType?: EstablishmentType | undefined;
}

/**
 * SECURITY: Decorator order is CRITICAL
 *
 * Execution order (class-transformer → class-validator):
 * 1. @Sanitize* decorators (via @Transform) - RUN FIRST
 * 2. @Is* validators - RUN SECOND
 *
 * This prevents XSS payloads from bypassing validation.
 * Reference: PRODUCTION_READINESS_AUDIT_REPORT.md:244-246
 */
export class RegisterDto implements RegisterInput {
  /**
   * Email sanitization runs BEFORE validation
   * Prevents: <script>alert('xss')</script>test@example.com
   */
  @ApiProperty({
    description: 'User email address (must be unique)',
    example: 'john.doe@example.com',
    format: 'email',
    minLength: 5,
    maxLength: 255,
  })
  @SanitizeEmail() // STEP 1: Clean input
  @IsEmail({}, { message: 'Please provide a valid email address' }) // STEP 2: Validate
  email!: string;

  /**
   * Password - no sanitization to preserve special characters
   * User intention: passwords should contain exactly what user typed
   */
  @ApiProperty({
    description: `Secure password following NIST 800-63B guidelines. Must contain:\n- At least ${PASSWORD_MIN_LENGTH} characters\n- Uppercase letter\n- Lowercase letter\n- Number\n- Special character (${PASSWORD_SPECIAL_CHARS})`,
    example: 'SecureP@ssw0rd!',
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    format: 'password',
  })
  @IsString({ message: 'Password must be a string' })
  @MinLength(PASSWORD_MIN_LENGTH, { message: PASSWORD_ERROR_MESSAGES.TOO_SHORT })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: PASSWORD_ERROR_MESSAGES.TOO_LONG })
  @Matches(buildPasswordRegex(), { message: 'PASSWORD_POLICY' })
  password!: string;

  /**
   * Name fields: sanitize to prevent HTML injection in error messages or logs
   */
  @ApiPropertyOptional({
    description: 'User first name (required for consumers, optional for merchants)',
    example: 'John',
    minLength: 2,
    maxLength: 50,
  })
  @ValidateIf(o => (o as { role?: string }).role !== UserRole.MERCHANT)
  @SanitizeText()
  @IsString({ message: 'First name must be a string' })
  @MinLength(2, { message: 'First name must be at least 2 characters long' })
  @MaxLength(50, { message: 'First name cannot exceed 50 characters' })
  firstName?: string;

  @ApiPropertyOptional({
    description: 'User last name (optional for every role; validated when sent)',
    example: 'Doe',
    minLength: 2,
    maxLength: 50,
  })
  // Optional for every role since 2026-10-17: mobile sign-up asks for the first
  // name only (.claude/work/signup-first-name-only.md). Still 2-50 when sent.
  @IsOptional()
  @SanitizeText()
  @IsString({ message: 'Last name must be a string' })
  @MinLength(2, { message: 'Last name must be at least 2 characters long' })
  @MaxLength(50, { message: 'Last name cannot exceed 50 characters' })
  lastName?: string;

  /**
   * Phone number validation using libphonenumber-js
   * Supports international format with country code (+1234567890)
   * Or national format if default country is configured
   *
   * Examples of valid formats:
   * - International: +12133734253, +216 20 123 456
   * - National (with default country): (213) 373-4253, 20 123 456
   */
  @ApiPropertyOptional({
    type: String,
    description:
      'Phone number in international (+21620123456) or national format (20123456). Required for a merchant (the admin review and orders reach the shop by it); optional for a consumer, who needs one to place an order.',
    example: '+21620123456',
    pattern: '^\\+?[1-9]\\d{1,14}$',
  })
  // A merchant must send one; anyone else only when they choose to.
  @ValidateIf(o => isMerchantSignup(o) || isSent((o as { phoneNumber?: unknown }).phoneNumber))
  @SanitizePhoneNumber() // STEP 1: Remove non-digit chars except +
  @IsString({ message: 'Phone number must be a string' })
  @IsValidPhoneNumber({
    // Tunisia as default country for national numbers
    // Users can still provide international numbers with +
    defaultCountry: 'TN',
    // Allow both formats: +216XXXXXXXX or XXXXXXXX
    allowNationalFormat: true,
    // Phone number is now optional during registration
    required: false,
    // Custom error message
    message: 'Please provide a valid phone number (international format +... or national format)',
  })
  phoneNumber?: string | undefined;

  @ApiPropertyOptional({
    description:
      'Self-service role: "consumer" (default) or "merchant". Every other role is granted by an authorised server-side workflow.',
    enum: PUBLIC_REGISTRATION_ROLES,
    example: UserRole.CONSUMER,
    default: UserRole.CONSUMER,
  })
  @IsOptional()
  @IsIn(PUBLIC_REGISTRATION_ROLES, { message: 'Invalid user role' })
  role?: PublicRegistrationRole | undefined;

  @ApiPropertyOptional({
    type: String,
    description: 'Referral code from an existing user (for friend/business referral rewards)',
    example: 'JOHN1234',
    minLength: 4,
    maxLength: 20,
  })
  @IsOptional()
  @SanitizeText()
  @IsString({ message: 'Referral code must be a string' })
  @MinLength(4, { message: 'Referral code must be at least 4 characters' })
  @MaxLength(20, { message: 'Referral code cannot exceed 20 characters' })
  referralCode?: string | undefined;

  @ApiPropertyOptional({
    description: 'Business information from Google Places (required for merchant signup)',
    type: () => BusinessInfoDto,
  })
  @ValidateIf(o => isMerchantSignup(o) || isSent((o as { businessInfo?: unknown }).businessInfo))
  @IsObject({ message: 'Business information is required for a merchant account' })
  @ValidateNested()
  @Type(() => BusinessInfoDto)
  businessInfo?: BusinessInfoDto | undefined;
}
