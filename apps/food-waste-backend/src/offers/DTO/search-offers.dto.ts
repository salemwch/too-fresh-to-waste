import { EstablishmentType, OfferSortField } from '@foodwaste/shared';
import { toEstablishmentTypeArray } from '../utils/establishment-type-filter.util';
import type { SearchOffersInput } from '@foodwaste/shared';
import { Type, Transform } from 'class-transformer';
import { Allow, IsOptional, IsEnum, IsString, IsNumber, IsArray, Min, Max } from 'class-validator';

import { OfferType, OfferStatus } from '../schemas/offer.schema';
import { QueryBoolean } from '../../common/decorators/query-boolean.decorator';
import { LATITUDE, LONGITUDE } from '../../common/constants/coordinates.constant';
import { SEARCH_RADIUS_METERS } from '../../geolocation/constants/search-bounds.constant';

export { OfferSortField };

export class SearchOffersDto implements SearchOffersInput {
  @IsOptional()
  @IsString()
  search?: string | undefined;

  @IsOptional()
  @IsEnum(OfferType)
  type?: OfferType | undefined;

  @IsOptional()
  @IsEnum(OfferStatus)
  status?: OfferStatus | undefined;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categories?: string[] | undefined;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @IsOptional()
  // Express yields a string for a single `?establishmentTypes=cafe` and an
  // array for repeated params. Without this the single-value form 400s, which
  // broke Hottest Deals for every single-type category. Shape only — the enum
  // check below still rejects anything invalid.
  @Transform(({ value }) => toEstablishmentTypeArray(value))
  @IsArray()
  @IsEnum(EstablishmentType, { each: true })
  establishmentTypes?: EstablishmentType[] | undefined;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  cuisineTypes?: string[] | undefined;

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
  @Min(0)
  minPrice?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxPrice?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(40)
  @Max(90)
  minDiscount?: number | undefined;

  @IsOptional()
  @QueryBoolean()
  isFeatured?: boolean | undefined;

  // ✅ SECURITY: availableNow removed - backend always enforces time-based filtering
  // Frontend should never control what "now" means

  @IsOptional()
  @IsString()
  establishmentId?: string | undefined;

  @IsOptional()
  @IsString()
  merchantId?: string | undefined;

  @IsOptional()
  @IsEnum(OfferSortField)
  sortBy?: OfferSortField | undefined;

  @IsOptional()
  @IsString()
  sortOrder?: 'asc' | 'desc' | undefined;

  /*
   * Read and checked by the route's @PageQuery() / @LimitQuery() (a whole
   * number from 1; a page size above the cap is answered with the cap).
   * Declared here only so the whitelist lets the keys through; nothing reads
   * them from this object.
   */
  @Allow()
  page: number = 1;

  @Allow()
  limit: number = 20;
}
