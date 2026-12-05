import type { UpdateEstablishmentInput } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { EstablishmentStatus } from '../schemas/establishment.schema';

import {
  CreateEstablishmentDto,
  normalizedEmailTransform,
  trimTransform,
} from './create-establishment.dto';

/**
 * The legal details a shop edit may change, each on its own: a detail sent
 * replaces that one value, null removes it, one left out is kept. The
 * documents themselves (their files and verification) change only through
 * the documents routes.
 */
export class UpdateEstablishmentLegalDocumentsDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  siret?: string | null | undefined;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  license?: string | null | undefined;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  vatNumber?: string | null | undefined;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  businessLicense?: string | null | undefined;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  foodSafetyLicense?: string | null | undefined;
}

/**
 * The body of `PATCH /establishments/:id`: any field of the shop, each left
 * out kept as stored. `skipNullProperties: false` validates a null like any
 * value, so a field every shop must have (name, description, type, address,
 * phone) refuses null as it refuses an empty value: it is changed, never
 * cleared. The website and the contact email may be cleared (declared here
 * for that; the account's sign-in email is another field, on the user).
 *
 * Not part of an edit: the photos (added by uploading them here, removed by
 * `DELETE /establishments/:id/images`), and the place id, fixed when the
 * shop signed up (create checks it is not someone else's place).
 */
export class UpdateEstablishmentDto
  extends PartialType(
    OmitType(CreateEstablishmentDto, [
      'website',
      'email',
      'images',
      'googlePlaceId',
      'legalDocuments',
    ] as const),
    { skipNullProperties: false },
  )
  implements UpdateEstablishmentInput
{
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'https://boulangerie.tn',
    description:
      "The shop's website. null, or an empty or blank text, removes it; left out, it is kept.",
  })
  @IsOptional()
  @IsString()
  @Transform(trimTransform)
  website?: string | null | undefined;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    format: 'email',
    description:
      "The shop's public contact email. null, or an empty or blank text, removes it; left out, it is kept.",
  })
  @IsOptional()
  @Transform(normalizedEmailTransform)
  @ValidateIf((_dto: unknown, value: unknown) => value !== '')
  @IsEmail({}, { message: 'Please provide a valid email address' })
  email?: string | null | undefined;

  @ApiPropertyOptional({ type: () => UpdateEstablishmentLegalDocumentsDto })
  @ValidateIf((_dto: unknown, value: unknown) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => UpdateEstablishmentLegalDocumentsDto)
  legalDocuments?: UpdateEstablishmentLegalDocumentsDto | undefined;

  @ApiPropertyOptional({
    type: String,
    enum: EstablishmentStatus,
    description: 'Set by an administrator only: ignored from anyone else.',
  })
  @IsOptional()
  @IsEnum(EstablishmentStatus)
  status?: EstablishmentStatus | undefined;
}

/** `DELETE /establishments/:id/images`: the photo to remove, by its address. */
export class RemoveEstablishmentPhotoQueryDto {
  @ApiProperty({
    type: String,
    description: 'The address of one of the shop photos, as `images` lists it.',
  })
  @IsString()
  @IsNotEmpty()
  @IsUrl({ require_protocol: true })
  url!: string;
}
