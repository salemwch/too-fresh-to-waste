import { CtaState, EstablishmentType } from '@foodwaste/shared';
import type { OfferCard } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsString,
  IsNumber,
  IsEnum,
  IsDateString,
  IsOptional,
  Min,
  ValidateNested,
  IsBoolean,
} from 'class-validator';

import { OfferStatus, OfferType, Currency } from '../schemas/offer.schema';

export { CtaState };

export class OfferCardPricingDto {
  @ApiProperty({ type: Number, description: 'Shown struck through (not sensitive)' })
  originalPrice!: number;

  @ApiProperty({ type: Number })
  discountedPrice!: number;

  @ApiProperty({ type: Number })
  discountPercentage!: number;

  @ApiProperty({ enum: Currency })
  currency!: Currency;
}

export class OfferCardPickupSlotDto {
  @ApiProperty({ type: String, example: '18:00' })
  startTime!: string;

  @ApiProperty({ type: String, example: '19:30' })
  endTime!: string;
}

export class OfferCardEstablishmentDto {
  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: Number, required: false, description: '0-5 rating for display' })
  averageRating?: number | undefined;

  @ApiProperty({ type: Number, required: false })
  totalReviews?: number | undefined;

  @ApiProperty({ type: String, required: false, description: 'Merchant profile image or logo' })
  profileImage?: string | undefined;

  @ApiProperty({
    type: String,
    required: false,
    description:
      "The shop's own first photo, only when it is a non-empty URL: the card's second choice when the offer has none (never the owner's picture)",
  })
  image?: string | undefined;

  @ApiProperty({
    enum: EstablishmentType,
    required: false,
    description: "The shop's type: the automatic cover's icon and label when there is no photo",
  })
  type?: EstablishmentType | undefined;
}

/**
 * OfferCardDto - Presentation layer for offer list/card display
 * ✅ SECURITY: No merchant PII (firstName/lastName removed)
 * ✅ SECURITY: No internal metrics (soldQuantity/reservedQuantity removed)
 * ✅ PRIVACY: No full establishment address (only name)
 * ✅ UX: Includes computed CTA state for frontend
 *
 * The `@ApiProperty` set mirrors `OfferCardSchema` in `packages/shared`; the
 * integration specs hold real list responses to it (test/helpers/api-contract).
 */
export class OfferCardDto implements OfferCard {
  @ApiProperty({ type: String })
  @IsString()
  id!: string;

  @ApiProperty({ type: String })
  @IsString()
  title!: string;

  @ApiProperty({ enum: OfferType })
  @IsEnum(OfferType)
  type!: OfferType;

  @ApiProperty({ type: String, required: false, description: 'First image only' })
  @IsOptional()
  @IsString()
  image?: string | undefined;

  @ApiProperty({ type: () => OfferCardPricingDto })
  @ValidateNested()
  pricing!: OfferCardPricingDto;

  @ApiProperty({ type: Number, minimum: 0, description: 'totalQuantity - sold - reserved' })
  @IsNumber()
  @Min(0)
  availableQuantity!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsDateString()
  availableFrom!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsDateString()
  availableUntil!: string;

  @ApiProperty({ type: [OfferCardPickupSlotDto], required: false })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => Object)
  pickupTimeSlots?: OfferCardPickupSlotDto[] | undefined;

  @ApiProperty({ type: () => OfferCardEstablishmentDto })
  @ValidateNested()
  establishment!: OfferCardEstablishmentDto;

  @ApiProperty({ type: Number, required: false, description: 'Only for geolocation queries' })
  @IsOptional()
  @IsNumber()
  distance?: number | undefined;

  @ApiProperty({ enum: CtaState, description: 'Computed state for the UI' })
  @IsEnum(CtaState)
  ctaState!: CtaState;

  @ApiProperty({ enum: OfferStatus })
  @IsEnum(OfferStatus)
  status!: OfferStatus;

  @ApiProperty({
    type: Boolean,
    description:
      'Dynamic pricing has lowered the price below the one its day started at: the card says ' +
      '"Price reduced". False for every offer whose price never moves.',
  })
  @IsBoolean()
  priceReduced!: boolean;

  // =========================================================================
  // FAVORITE STATUS (for authenticated users)
  // =========================================================================

  @ApiProperty({ type: Boolean, required: false, description: 'Only when signed in' })
  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean | undefined;

  // =========================================================================
  // FEATURING METADATA
  // =========================================================================

  @ApiProperty({ type: Boolean, description: 'isFeaturedManual || isFeaturedAuto' })
  @IsBoolean()
  isFeatured!: boolean;

  @ApiProperty({ type: Boolean, required: false, description: 'Featured by an admin' })
  @IsOptional()
  @IsBoolean()
  isFeaturedManual?: boolean | undefined;

  @ApiProperty({ type: Boolean, required: false, description: 'Featured by the urgency cron' })
  @IsOptional()
  @IsBoolean()
  isFeaturedAuto?: boolean | undefined;

  @ApiProperty({ type: String, format: 'date-time', required: false })
  @IsOptional()
  @IsDateString()
  featuredAt?: string | undefined;

  // =========================================================================
  // PICKUP CATEGORIZATION
  // =========================================================================

  @ApiProperty({ type: Boolean, required: false, description: 'In the "Pickup Today" section' })
  @IsOptional()
  @IsBoolean()
  isPickupToday?: boolean | undefined;

  @ApiProperty({ type: Boolean, required: false, description: 'In the "Pickup Tomorrow" section' })
  @IsOptional()
  @IsBoolean()
  isPickupTomorrow?: boolean | undefined;

  @ApiProperty({
    type: String,
    required: false,
    example: '1.5 kg',
    description:
      'Weight of one unit as the merchant stated it; absent when none. Sent by the lists ' +
      'that read the whole offer (GET /offers/my-offers), so the edit form opens on it.',
  })
  @IsOptional()
  @IsString()
  estimatedWeight?: string | undefined;

  @ApiProperty({
    type: String,
    required: false,
    description:
      'The Surprise Bag listing that put this offer on sale (a daily bag); absent for an ' +
      'offer the merchant made by hand.',
  })
  @IsOptional()
  @IsString()
  listingId?: string | undefined;
}

/**
 * `GET /offers/expiring` as it is sent today: the service's `{ data, total }`
 * page sits inside the envelope's `data` (so the rows are at `data.data`).
 * The web admin hook unwraps it there; documenting it keeps that second level
 * a stated contract instead of a surprise.
 */
export class ExpiringOffersPageDto {
  @ApiProperty({ type: [OfferCardDto] })
  data!: OfferCardDto[];

  @ApiProperty({ type: Number, minimum: 0 })
  total!: number;
}
