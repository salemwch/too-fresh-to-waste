import { Currency, DYNAMIC_PRICING, OFFER_CATEGORY_IDS } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { HH_MM } from '../../common/constants/time-of-day.constant';
import {
  BAG_LISTING_SETUP_PARTS,
  BAG_LISTING_STATUSES,
  type BagListingSetupPart,
  type BagListingStatus,
} from '../utils/bag-listing-setup.util';

export class BagDayDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ type: Number, minimum: 1, maximum: 1000, description: 'Bags that day' })
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;
}

/** Every day of the week, each one given: a day is switched off, never left out. */
export class BagWeekDto {
  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  monday!: BagDayDto;

  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  tuesday!: BagDayDto;

  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  wednesday!: BagDayDto;

  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  thursday!: BagDayDto;

  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  friday!: BagDayDto;

  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  saturday!: BagDayDto;

  @ApiProperty({ type: () => BagDayDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDayDto)
  sunday!: BagDayDto;
}

export class BagPickupWindowDto {
  @ApiProperty({ type: String, example: '19:00', description: 'HH:mm, Tunisia time' })
  @Matches(HH_MM)
  start!: string;

  @ApiProperty({
    type: String,
    example: '21:00',
    description: 'HH:mm, Tunisia time, the same day; 00:00 is midnight',
  })
  @Matches(HH_MM)
  end!: string;
}

export class BagPriceDto {
  @ApiProperty({ type: Number, example: 20, description: 'The bag contents at normal prices' })
  @IsNumber()
  @Min(0.01)
  originalPrice!: number;

  @ApiProperty({ type: Number, example: 8, description: '40 to 90 % below the original price' })
  @IsNumber()
  @Min(0.01)
  discountedPrice!: number;
}

/**
 * Dynamic pricing of the bag. The range is judged by the service, which says
 * which bound a value misses (DYNAMIC_PRICE_DEEPEST_RANGE, DYNAMIC_PRICE_NOT_DEEPER).
 */
export class BagDynamicPricingDto {
  @ApiProperty({ type: Boolean, default: false })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    type: Number,
    example: DYNAMIC_PRICING.defaultDeepestDiscount,
    minimum: DYNAMIC_PRICING.minDeepestDiscount,
    maximum: DYNAMIC_PRICING.maxDeepestDiscount,
    description: 'The deepest discount, in whole percent, deeper than the bag’s own discount',
  })
  @IsInt()
  deepestDiscount!: number;
}

/** `POST /establishments/:id/bag-listings`: a Surprise Bag ready to go on sale. */
export class CreateBagListingDto {
  @ApiProperty({ type: String, minLength: 5, maxLength: 100, example: 'Panier du soir' })
  @IsString()
  @MinLength(5)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ type: String, minLength: 20, maxLength: 1000 })
  @IsString()
  @MinLength(20)
  @MaxLength(1000)
  description!: string;

  @ApiPropertyOptional({ type: [String], enum: OFFER_CATEGORY_IDS })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(OFFER_CATEGORY_IDS.length)
  @IsIn(OFFER_CATEGORY_IDS, { each: true })
  categories?: string[];

  @ApiProperty({ type: () => BagPriceDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagPriceDto)
  pricing!: BagPriceDto;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'The merchant promises every bag holds food worth at least the original price. Required ' +
      'with any new original price.',
  })
  @IsOptional()
  @IsBoolean()
  acceptValuePromise?: boolean;

  @ApiProperty({ type: () => BagPickupWindowDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagPickupWindowDto)
  pickupWindow!: BagPickupWindowDto;

  @ApiProperty({ type: String, example: '18:30', description: 'HH:mm, before the pickup ends' })
  @Matches(HH_MM)
  saleTime!: string;

  @ApiProperty({ type: () => BagWeekDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => BagWeekDto)
  weekly!: BagWeekDto;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  autoPublish?: boolean;

  @ApiPropertyOptional({ type: () => BagDynamicPricingDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BagDynamicPricingDto)
  dynamicPricing?: BagDynamicPricingDto;
}

/** `PATCH /bag-listings/:id`: any part, each replaced whole. */
export class UpdateBagListingDto extends PartialType(CreateBagListingDto) {}

export class BagListingPricingDto extends BagPriceDto {
  @ApiProperty({ type: Number, example: 60 })
  discountPercentage!: number;

  @ApiProperty({ type: String, enum: Object.values(Currency) })
  currency!: Currency;
}

export class BagValuePromiseDto {
  @ApiProperty({ type: Number, description: 'The original price the promise was given for' })
  originalPrice!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  acceptedAt!: string;
}

/** A Surprise Bag listing as the routes answer it. */
export class BagListingDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  establishmentId!: string;

  @ApiPropertyOptional({ type: String })
  name?: string;

  @ApiPropertyOptional({ type: String })
  description?: string;

  @ApiProperty({ type: [String], enum: OFFER_CATEGORY_IDS })
  categories!: string[];

  @ApiPropertyOptional({ type: () => BagListingPricingDto })
  pricing?: BagListingPricingDto;

  @ApiPropertyOptional({ type: () => BagValuePromiseDto })
  valuePromise?: BagValuePromiseDto;

  @ApiPropertyOptional({ type: String })
  image?: string;

  @ApiPropertyOptional({ type: () => BagPickupWindowDto })
  pickupWindow?: BagPickupWindowDto;

  @ApiPropertyOptional({ type: String })
  saleTime?: string;

  @ApiPropertyOptional({ type: () => BagWeekDto })
  weekly?: BagWeekDto;

  @ApiProperty({ type: Boolean })
  autoPublish!: boolean;

  @ApiProperty({
    type: () => BagDynamicPricingDto,
    description: 'Off, with the default deepest discount, until the shop sets it',
  })
  dynamicPricing!: BagDynamicPricingDto;

  @ApiProperty({ type: String, enum: BAG_LISTING_STATUSES })
  status!: BagListingStatus;

  @ApiProperty({ type: Boolean })
  isDefault!: boolean;

  @ApiProperty({
    type: [String],
    enum: BAG_LISTING_SETUP_PARTS,
    description: 'What setup still needs before the bag can be active; empty when complete',
  })
  missing!: BagListingSetupPart[];

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}
