import type { UpdateEstablishmentInput } from '@foodwaste/shared';
import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString } from 'class-validator';

import { EstablishmentStatus } from '../schemas/establishment.schema';

import { CreateEstablishmentDto, trimTransform } from './create-establishment.dto';

/**
 * The body of `PATCH /establishments/:id`: any field of the shop, each left
 * out kept as stored. `skipNullProperties: false` validates a null like any
 * value, so a field every shop must have (name, description, type, address,
 * phone, email) refuses null as it refuses an empty value: it is changed,
 * never cleared. The website is the one a shop may clear (`website`,
 * declared here for that).
 */
export class UpdateEstablishmentDto
  extends PartialType(OmitType(CreateEstablishmentDto, ['website'] as const), {
    skipNullProperties: false,
  })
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
    enum: EstablishmentStatus,
    description: 'Set by an administrator only: ignored from anyone else.',
  })
  @IsOptional()
  @IsEnum(EstablishmentStatus)
  status?: EstablishmentStatus | undefined;
}
