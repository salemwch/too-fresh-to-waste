import type { SearchEstablishmentsInput } from '@foodwaste/shared';
import { Type } from 'class-transformer';
import { IsOptional, IsEnum, IsString, IsNumber, Min, Max } from 'class-validator';

import { EstablishmentType, EstablishmentStatus } from '../schemas/establishment.schema';
import { QueryBoolean } from '../../common/decorators/query-boolean.decorator';

export class SearchEstablishmentsDto implements SearchEstablishmentsInput {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  limit?: number | undefined;

  @IsOptional()
  @IsString()
  search?: string | undefined;

  @IsOptional()
  @IsEnum(EstablishmentType)
  type?: EstablishmentType | undefined;

  @IsOptional()
  @IsEnum(EstablishmentStatus)
  status?: EstablishmentStatus | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(100)
  @Max(50000)
  maxDistance?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  minRating?: number | undefined;

  @IsOptional()
  @QueryBoolean()
  isVerified?: boolean | undefined;

  @IsOptional()
  @QueryBoolean()
  acceptsReservations?: boolean | undefined;
}
