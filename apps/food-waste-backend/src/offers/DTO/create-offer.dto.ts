import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type, Transform, type TransformFnParams } from 'class-transformer';
import {
  IsString,
  IsEnum,
  IsNumber,
  IsArray,
  IsOptional,
  IsBoolean,
  IsDateString,
  ValidateNested,
  Min,
  Max,
  MinLength,
  MaxLength,
  ArrayMinSize,
  ArrayMaxSize,
  IsIn,
  IsTimeZone,
} from 'class-validator';

import {
  MAX_OFFER_ITEMS,
  OFFER_CATEGORY_IDS,
  OFFER_ITEM_IDS,
  OFFER_ITEM_NAME_LENGTH,
  type CreateOfferInput,
  type OfferCategoryId,
  type OfferItemId,
} from '@foodwaste/shared';

import { HasDistinctOfferItems } from '../../common/validators/has-distinct-offer-items.validator';
import { IsOfferItemName } from '../../common/validators/is-offer-item-name.validator';
import { IsOfferWeight } from '../../common/validators/is-offer-weight.validator';
import { OfferType } from '../schemas/offer.schema';

function getTransformValue(params: TransformFnParams): unknown {
  return params.value as unknown;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function trimMultipartStringValue(params: TransformFnParams): unknown {
  const value = getTransformValue(params);

  if (isUnknownArray(value)) {
    const [firstValue] = value;
    return typeof firstValue === 'string' ? firstValue.trim() : firstValue;
  }

  return typeof value === 'string' ? value.trim() : value;
}

function parseFloatValue(params: TransformFnParams): unknown {
  const value = getTransformValue(params);
  return typeof value === 'string' ? Number.parseFloat(value) : value;
}

function parseIntegerValue(params: TransformFnParams): unknown {
  const value = getTransformValue(params);
  return typeof value === 'string' ? Number.parseInt(value, 10) : value;
}

function getRawObjectValue(params: TransformFnParams): unknown {
  const source = params.obj as Record<string, unknown> | null | undefined;
  const key = params.key;

  if (source === null || source === undefined || typeof key !== 'string') {
    return undefined;
  }

  return source[key];
}

/**
 * Absent stays absent: the transform can run on its own output (`QueryBoolean`).
 * An explicit `null` still means `false`, so a PATCH sending it clears the flag.
 */
function parseBooleanValue(params: TransformFnParams): boolean | undefined {
  const rawValue = getRawObjectValue(params) ?? getTransformValue(params);

  if (rawValue === undefined) {
    return undefined;
  }

  if (typeof rawValue === 'boolean') {
    return rawValue;
  }

  if (isUnknownArray(rawValue)) {
    const [firstValue] = rawValue;

    if (typeof firstValue === 'string') {
      return firstValue === 'true' || firstValue === '1';
    }

    return Boolean(firstValue);
  }

  if (typeof rawValue === 'string') {
    return rawValue === 'true' || rawValue === '1';
  }

  return Boolean(rawValue);
}

class PriceInfoDto {
  @IsNumber()
  @Min(0.01)
  @Transform(parseFloatValue)
  originalPrice!: number;

  @IsNumber()
  @Min(0.01)
  @Transform(parseFloatValue)
  discountedPrice!: number;

  // SECURITY: discountPercentage is backend-calculated.
  // SECURITY: Currency is system-enforced (TND).
}

class PickupTimeSlotDto {
  @IsString()
  @Transform(trimMultipartStringValue)
  startTime!: string;

  @IsString()
  @Transform(trimMultipartStringValue)
  endTime!: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  @Transform(parseIntegerValue)
  maxOrders?: number | undefined;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Transform(parseIntegerValue)
  currentOrders?: number | undefined;
}

class NutritionalInfoDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Transform(parseFloatValue)
  calories?: number | undefined;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Transform(parseFloatValue)
  protein?: number | undefined;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Transform(parseFloatValue)
  carbs?: number | undefined;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Transform(parseFloatValue)
  fat?: number | undefined;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allergens?: string[] | undefined;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dietaryInfo?: string[] | undefined;
}

class RecurringDaysDto {
  @IsBoolean()
  monday!: boolean;

  @IsBoolean()
  tuesday!: boolean;

  @IsBoolean()
  wednesday!: boolean;

  @IsBoolean()
  thursday!: boolean;

  @IsBoolean()
  friday!: boolean;

  @IsBoolean()
  saturday!: boolean;

  @IsBoolean()
  sunday!: boolean;
}

/**
 * One item an offer holds: a canonical category, or `other` with the shop's
 * own name for it (`OfferItemSchema` in @foodwaste/shared).
 */
export class OfferItemDto {
  @ApiProperty({ enum: OFFER_ITEM_IDS, example: 'bakery' })
  @IsIn(OFFER_ITEM_IDS, { message: 'VALIDATION_FORMAT' })
  id!: OfferItemId;

  @ApiPropertyOptional({
    type: String,
    minLength: OFFER_ITEM_NAME_LENGTH.min,
    maxLength: OFFER_ITEM_NAME_LENGTH.max,
    example: 'Makroudh',
    description: 'Required on an `other` item, refused on any other',
  })
  @Transform(({ value }: TransformFnParams): unknown =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsOfferItemName()
  name?: string | undefined;
}

export class CreateOfferDto implements CreateOfferInput {
  @IsString()
  @MinLength(5)
  @MaxLength(100)
  @Transform(trimMultipartStringValue)
  title!: string;

  @IsString()
  @MinLength(20)
  @MaxLength(1000)
  @Transform(trimMultipartStringValue)
  description!: string;

  @IsString()
  establishmentId!: string;

  @IsEnum(OfferType)
  type!: OfferType;

  @ValidateNested()
  @Type(() => PriceInfoDto)
  pricing!: PriceInfoDto;

  @IsNumber()
  @Min(1)
  @Max(1000)
  @Transform(parseIntegerValue)
  totalQuantity!: number;

  @ApiProperty({
    type: 'array',
    items: { type: 'string', format: 'binary' },
    description: 'Food offer images (up to 5 images, JPEG/PNG/WebP, max 5MB each)',
    required: false,
    maxItems: 5,
    example: ['image1.jpg', 'image2.jpg'],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  images?: string[] | undefined;

  @ApiPropertyOptional({
    type: [String],
    enum: OFFER_CATEGORY_IDS,
    description:
      'The canonical categories customers filter by. Set from `items` (sent, or stored on an update) when they name any category; otherwise the ones sent.',
  })
  @IsArray()
  @IsIn(OFFER_CATEGORY_IDS, { each: true, message: 'VALIDATION_FORMAT' })
  @ArrayMinSize(1)
  @IsOptional()
  categories?: OfferCategoryId[] | undefined;

  @ApiPropertyOptional({
    type: () => [OfferItemDto],
    minItems: 1,
    maxItems: MAX_OFFER_ITEMS,
    description:
      'What the offer holds, each item once (a category once; an `other` name once, trimmed, in any case). Its `categories` are set from these when they name any category; otherwise the `categories` sent are kept.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_OFFER_ITEMS)
  @HasDistinctOfferItems()
  @ValidateNested({ each: true })
  @Type(() => OfferItemDto)
  items?: OfferItemDto[] | undefined;

  @IsOptional()
  @ValidateNested()
  @Type(() => NutritionalInfoDto)
  nutritionalInfo?: NutritionalInfoDto | undefined;

  @IsDateString()
  availableFrom!: string;

  @IsDateString()
  availableUntil!: string;

  @ValidateNested({ each: true })
  @Type(() => PickupTimeSlotDto)
  @ArrayMinSize(1)
  pickupTimeSlots!: PickupTimeSlotDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[] | undefined;

  @ApiProperty({
    type: String,
    required: false,
    example: '1.5 kg',
    description:
      'Weight of one unit (one bag), "<kg> kg" with up to 3 decimals, 0.1 to 50 kg; ' +
      'an empty string clears it. Counted as stated in the sustainability figures.',
  })
  @IsOptional()
  @IsString()
  @IsOfferWeight()
  estimatedWeight?: string | undefined;

  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean | undefined;

  @IsOptional()
  @ValidateNested()
  @Type(() => RecurringDaysDto)
  recurringDays?: RecurringDaysDto | undefined;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  specialInstructions?: string | undefined;

  @IsOptional()
  @IsDateString()
  cancellationDeadline?: string | undefined;

  @IsOptional()
  @IsString()
  // An unknown zone answers 400 here; Luxon would throw on it later (a 500).
  @IsTimeZone()
  @ApiProperty({
    description:
      'IANA timezone (e.g., "Africa/Tunis", "Europe/Paris"). If not provided, defaults to Africa/Tunis.',
    example: 'Africa/Tunis',
    required: false,
    default: 'Africa/Tunis',
  })
  timezone: string = 'Africa/Tunis';

  @IsOptional()
  @IsBoolean()
  @Transform(parseBooleanValue)
  @ApiProperty({
    type: Boolean,
    description: 'Show offer in "Pickup Today" section on mobile app',
    example: false,
    required: false,
    default: false,
  })
  isPickupToday?: boolean | undefined;

  @IsOptional()
  @IsBoolean()
  @Transform(parseBooleanValue)
  @ApiProperty({
    type: Boolean,
    description: 'Show offer in "Pickup Tomorrow" section on mobile app',
    example: false,
    required: false,
    default: false,
  })
  isPickupTomorrow?: boolean | undefined;

  /**
   * Put the offer on sale at once ("Publish now"), as `PATCH /offers/:id/status`
   * with `active` would, in the same request; absent or false saves a draft
   * ("Save as draft"). Read like the other flags, so the multipart form's
   * "true" / "false" work as JSON booleans do.
   */
  @IsOptional()
  @IsBoolean()
  @Transform(parseBooleanValue)
  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Put the offer on sale at once, through the same approval, plan and shop checks as ' +
      'publishing a draft; nothing is saved when one refuses. Absent or false saves a draft.',
    example: false,
  })
  publish?: boolean | undefined;
}
