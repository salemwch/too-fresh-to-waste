import { OfferSortField } from '@foodwaste/shared';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Allow, IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { SORT_ORDERS } from '../../common/constants/sort-order.constant';

import { OfferStatus, OfferType } from '../schemas/offer.schema';

/** Longest search a merchant can type; the box sends one or two words. */
const MY_OFFERS_SEARCH_MAX_LENGTH = 100;

/**
 * The query of `GET /offers/my-offers`, applied with `strictValidation()`:
 * any parameter not declared here answers 400.
 *
 * `page`, `limit` and `establishmentId` are read by the controller's own
 * parameters (`@PageQuery()`, `@LimitQuery()`: a whole number from 1, a page
 * size above the cap answered with the cap and reported as such in `meta`;
 * `@ObjectIdQuery`, so a malformed shop id keeps answering `INVALID_ID`) and
 * carry no `@ApiProperty` here, to stay documented once. They are declared
 * only so the strict pipe accepts them.
 */
export class MyOffersQueryDto {
  @Allow()
  page?: number | undefined;

  @Allow()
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
