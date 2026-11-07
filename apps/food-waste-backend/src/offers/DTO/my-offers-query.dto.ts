import { OfferSortField } from '@foodwaste/shared';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { OfferStatus, OfferType } from '../schemas/offer.schema';

/** Longest search a merchant can type; the box sends one or two words. */
export const MY_OFFERS_SEARCH_MAX_LENGTH = 100;

/** Most offers one page returns; `findAll` caps its rows at the same number. */
export const MY_OFFERS_MAX_LIMIT = 100;

const SORT_ORDERS = ['asc', 'desc'] as const;

/**
 * The query of `GET /offers/my-offers`, applied with `strictValidation()`:
 * any parameter not declared here answers 400.
 *
 * `page`, `limit` and `establishmentId` are read by the controller's own pipes
 * (`ParseIntPipe`, and `@ObjectIdQuery`, so a malformed shop id keeps
 * answering `INVALID_ID`) and carry no `@ApiProperty` here, to stay documented
 * once. They are declared so the strict pipe accepts them, and `page` and
 * `limit` are bounded here: `ParseIntPipe` takes 0 and negatives, which reached
 * MongoDB as a negative `$skip` or `$limit` (a 500), and a limit over the cap
 * paged on a size the rows never had.
 */
export class MyOffersQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number | undefined;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MY_OFFERS_MAX_LIMIT)
  limit?: number | undefined;

  @IsOptional()
  @IsString()
  establishmentId?: string | undefined;

  @ApiPropertyOptional({ enum: OfferStatus, description: 'Filter by offer status' })
  @IsOptional()
  @IsEnum(OfferStatus)
  status?: OfferStatus | undefined;

  @ApiPropertyOptional({
    type: String,
    maxLength: MY_OFFERS_SEARCH_MAX_LENGTH,
    description: 'Words to find in the title or description, in any order',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(MY_OFFERS_SEARCH_MAX_LENGTH)
  search?: string | undefined;

  @ApiPropertyOptional({ enum: OfferType })
  @IsOptional()
  @IsEnum(OfferType)
  type?: OfferType | undefined;

  @ApiPropertyOptional({ enum: OfferSortField, description: 'Newest first when omitted' })
  @IsOptional()
  @IsEnum(OfferSortField)
  sortBy?: OfferSortField | undefined;

  @ApiPropertyOptional({
    enum: SORT_ORDERS,
    description: 'Descending when omitted; alone, it orders by creation time',
  })
  @IsOptional()
  @IsIn(SORT_ORDERS)
  sortOrder?: (typeof SORT_ORDERS)[number] | undefined;
}

/** What `findMyOffers` narrows by, inside the caller's shops. */
export type MyOffersFilters = Pick<
  MyOffersQueryDto,
  'status' | 'search' | 'type' | 'sortBy' | 'sortOrder'
>;
