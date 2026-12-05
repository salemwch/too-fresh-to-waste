import { OFFER_CATEGORY_IDS } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

import { BAG_SUGGESTION_KEY } from '../utils/bag-suggestion.util';
import { BagPickupWindowDto, BagPriceDto } from './bag-listing.dto';

/** The fields of `POST /establishments/:id/bag-listings` a suggestion fills in. */
export class BagSuggestionListingDto {
  @ApiProperty({ type: String, description: 'The offer title, as the bag name' })
  name!: string;

  @ApiProperty({
    type: String,
    description: 'The offer description (a bag needs 20 to 1000 characters: the shop may edit it)',
  })
  description!: string;

  @ApiProperty({ type: [String], enum: OFFER_CATEGORY_IDS })
  categories!: string[];

  @ApiProperty({ type: () => BagPriceDto })
  pricing!: BagPriceDto;

  @ApiProperty({
    type: () => BagPickupWindowDto,
    description: "The pickup window the offer's slots span",
  })
  pickupWindow!: BagPickupWindowDto;

  @ApiProperty({
    type: Number,
    description: 'Bags a day: the latest offer’s total, for each day of the week',
  })
  quantity!: number;
}

/** One item the offer held: a canonical id, or `other` with the shop's name for it. */
export class BagSuggestionItemDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiPropertyOptional({ type: String })
  name?: string;
}

/** An offer made by hand that came back day after day, suggested as a daily bag. */
export class BagSuggestionDto {
  @ApiProperty({
    type: String,
    pattern: BAG_SUGGESTION_KEY.source,
    description: 'Names the suggestion, for "Not now"',
  })
  key!: string;

  @ApiProperty({
    type: [String],
    format: 'date',
    description:
      'The consecutive Tunis days it was on sale, oldest first; the last is today or yesterday',
  })
  days!: string[];

  @ApiProperty({
    type: String,
    description: 'The latest of those offers, the one it is filled from',
  })
  offerId!: string;

  @ApiProperty({ type: [BagSuggestionItemDto] })
  items!: BagSuggestionItemDto[];

  @ApiProperty({ type: () => BagSuggestionListingDto })
  listing!: BagSuggestionListingDto;
}

/** `POST /establishments/:id/bag-listings/suggestions/dismiss`. */
export class DismissBagSuggestionDto {
  @ApiProperty({ type: String, pattern: BAG_SUGGESTION_KEY.source })
  @IsString()
  @Matches(BAG_SUGGESTION_KEY)
  key!: string;
}
