import type { CreateEstablishmentInput } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type, Transform } from 'class-transformer';
import {
  IsString,
  IsEmail,
  IsEnum,
  IsOptional,
  IsArray,
  IsObject,
  ValidateNested,
  IsBoolean,
  MinLength,
  MaxLength,
  Matches,
} from 'class-validator';

import { IsValidPhoneNumber } from '../../common/validators/is-valid-phone-number.validator';
import { EstablishmentType } from '../schemas/establishment.schema';

export function trimTransform({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export function normalizedEmailTransform({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.toLowerCase().trim() : value;
}

/** One day's opening hours, as `EstablishmentBusinessHoursDto` takes them. */
const DAY_HOURS_SCHEMA = {
  type: 'object',
  properties: {
    open: { type: 'string', example: '08:00' },
    close: { type: 'string', example: '19:00' },
    closed: { type: 'boolean' },
  },
} as const;

class EstablishmentAddressDto {
  @ApiProperty({ type: String, minLength: 5, maxLength: 200 })
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  street!: string;

  @ApiProperty({ type: String, minLength: 2, maxLength: 50 })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  city!: string;

  @ApiProperty({ type: String, pattern: '^[0-9]{4,5}$', example: '1000' })
  @IsString()
  @Matches(/^\d{4,5}$/, { message: 'Postal code must be 4 or  5 digits' })
  postalCode!: string;

  @ApiProperty({ type: String, minLength: 2, maxLength: 50 })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  country!: string;

  @ApiProperty({
    type: 'object',
    description: 'A GeoJSON point: `type` "Point", `coordinates` [longitude, latitude].',
    properties: {
      type: { type: 'string', example: 'Point' },
      coordinates: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    },
  })
  @IsObject()
  coordinates!: {
    type: string;
    coordinates: [number, number];
  };
}

class EstablishmentBusinessHoursDto {
  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  monday!: { open: string; close: string; closed: boolean };

  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  tuesday!: { open: string; close: string; closed: boolean };

  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  wednesday!: { open: string; close: string; closed: boolean };

  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  thursday!: { open: string; close: string; closed: boolean };

  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  friday!: { open: string; close: string; closed: boolean };

  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  saturday!: { open: string; close: string; closed: boolean };

  @ApiProperty(DAY_HOURS_SCHEMA)
  @IsObject()
  sunday!: { open: string; close: string; closed: boolean };
}

class EstablishmentLegalDocumentsDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  siret?: string | undefined;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  license?: string | undefined;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  vatNumber?: string | undefined;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  businessLicense?: string | undefined;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  foodSafetyLicense?: string | undefined;
}

export class CreateEstablishmentDto implements CreateEstablishmentInput {
  @ApiProperty({ type: String, minLength: 2, maxLength: 100 })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  @Transform(trimTransform)
  name!: string;

  @ApiProperty({ type: String, minLength: 10, maxLength: 500 })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  @Transform(trimTransform)
  description!: string;

  @ApiProperty({ type: String, enum: EstablishmentType })
  @IsEnum(EstablishmentType)
  type!: EstablishmentType;

  @ApiProperty({ type: () => EstablishmentAddressDto })
  @ValidateNested()
  @Type(() => EstablishmentAddressDto)
  address!: EstablishmentAddressDto;

  /**
   * Establishment contact phone number
   * Must be in international format for business establishments
   * Will be normalized to E.164 format before storage
   */
  @ApiProperty({ type: String, example: '+21671000000', description: 'International format' })
  @IsString()
  @Transform(trimTransform)
  @IsValidPhoneNumber({
    defaultCountry: 'TN',
    allowNationalFormat: false, // Require international format for establishments
    required: true,
    message: 'Please provide a valid phone number in international format (e.g., +21620123456)',
  })
  phoneNumber!: string;

  @ApiProperty({ type: String, format: 'email' })
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @Transform(normalizedEmailTransform)
  email!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  googlePlaceId?: string | undefined;

  @ApiPropertyOptional({ type: String, example: 'https://boulangerie.tn' })
  @IsOptional()
  @IsString()
  @Transform(trimTransform)
  website?: string | undefined;

  @ApiProperty({
    type: 'array',
    items: { type: 'string', format: 'binary' },
    description: 'Establishment images (up to 8 images, JPEG/PNG/WebP, max 5MB each)',
    required: false,
    maxItems: 8,
    example: ['storefront.jpg', 'interior.jpg', 'menu.jpg'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  images?: string[] | undefined;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  cuisineTypes?: string[] | undefined;

  @ApiPropertyOptional({ type: () => EstablishmentBusinessHoursDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EstablishmentBusinessHoursDto)
  businessHours?: EstablishmentBusinessHoursDto | undefined;

  @ApiPropertyOptional({ type: () => EstablishmentLegalDocumentsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EstablishmentLegalDocumentsDto)
  legalDocuments?: EstablishmentLegalDocumentsDto | undefined;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  acceptsReservations?: boolean | undefined;
}
