import type { SearchEstablishmentsInput } from '@foodwaste/shared';
import { Type } from 'class-transformer';
import { Allow, IsOptional, IsEnum, IsString, IsNumber, Min, Max } from 'class-validator';

import { EstablishmentType, EstablishmentStatus } from '../schemas/establishment.schema';
import { QueryBoolean } from '../../common/decorators/query-boolean.decorator';
import { LATITUDE, LONGITUDE } from '../../common/constants/coordinates.constant';
import { SEARCH_RADIUS_METERS } from '../../geolocation/constants/search-bounds.constant';

export class SearchEstablishmentsDto implements SearchEstablishmentsInput {
  /*
   * Read and checked by the route's @PageQuery() / @LimitQuery() (a whole
   * number from 1; a page size above the cap is answered with the cap).
   * Declared here only so the whitelist lets the keys through; nothing reads
   * them from this object.
   */
  @Allow()
  page?: number | undefined;

  @Allow()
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
  @Min(LONGITUDE.min)
  @Max(LONGITUDE.max)
  longitude?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(LATITUDE.min)
  @Max(LATITUDE.max)
  latitude?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(SEARCH_RADIUS_METERS.min)
  @Max(SEARCH_RADIUS_METERS.max)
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
