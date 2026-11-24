import {
  DEFAULT_SEASON_DISCOUNT_PERCENT,
  DEFAULT_SEASON_MINIMUM_BAGS,
  MAX_SEASON_DISCOUNT_PERCENT,
  MIN_SEASON_DISCOUNT_PERCENT,
  PrizeCategory,
} from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsString,
  IsNumber,
  IsDateString,
  IsEnum,
  IsArray,
  ValidateIf,
  ValidateNested,
  Min,
  Max,
  ArrayMinSize,
  ArrayMaxSize,
  IsOptional,
  IsInt,
  MaxLength,
  IsBoolean,
} from 'class-validator';

/**
 * Caps a translated prize string. Matches nothing stricter than the default
 * field, which is unbounded today - this is about keeping an optional,
 * rarely-reviewed field from becoming an unbounded write vector, not about
 * editorial length.
 */
const PRIZE_TEXT_MAX_LENGTH = 500;

/**
 * Optional per-language variants of one admin-authored string.
 *
 * Both fields optional: the required default on the prize is the floor, so a
 * missing variant degrades to it rather than failing validation. `IsOptional`
 * rather than `ValidateIf` because an omitted key and an explicit `undefined`
 * should behave the same here - the admin form sends whichever the browser
 * felt like.
 */
export class LocalisedTextDto {
  @ApiProperty({ example: 'Dernier smartphone', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(PRIZE_TEXT_MAX_LENGTH)
  fr?: string;

  @ApiProperty({ example: 'أحدث هاتف ذكي', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(PRIZE_TEXT_MAX_LENGTH)
  ar?: string;
}

export class CreatePrizeOptionDto {
  @ApiProperty({ example: 'Latest Smartphone' })
  @IsString()
  name!: string;

  @ApiProperty({ type: LocalisedTextDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalisedTextDto)
  nameI18n?: LocalisedTextDto;

  @ApiProperty({ example: 'Brand new flagship phone' })
  @IsString()
  description!: string;

  @ApiProperty({ type: LocalisedTextDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalisedTextDto)
  descriptionI18n?: LocalisedTextDto;

  /**
   * A public object of our own storage, as `POST /voting/admin/prize-images`
   * answers it. A new or changed link to another host is refused by the
   * season write (`assertPrizeImageLinks`), which knows the links the season
   * already holds: one resent unchanged on an edit is accepted.
   */
  @ApiProperty({
    example:
      'https://<project>.supabase.co/storage/v1/object/public/uploads/prizes/phone_1767945302733_b1cac63c.webp',
    required: false,
  })
  @ValidateIf((_o, value) => value !== undefined && value !== null && value !== '')
  @IsString()
  imageUrl?: string;

  @ApiProperty({ enum: PrizeCategory })
  @IsEnum(PrizeCategory)
  category!: PrizeCategory;

  @ApiProperty({ example: '1000 DT' })
  @IsString()
  value!: string;
}

export class CreateCycleDto {
  @ApiProperty({ example: 'Summer 2026' })
  @IsString()
  name!: string;

  /** 00:00 Africa/Tunis on 1 January or 1 July: a season is one fixed half-year. */
  @ApiProperty({ type: String, format: 'date-time', example: '2026-12-31T23:00:00.000Z' })
  @IsDateString()
  cycleStartDate!: string;

  /** 00:00 Africa/Tunis on the next half-year's first day, not part of the season. */
  @ApiProperty({ type: String, format: 'date-time', example: '2027-06-30T23:00:00.000Z' })
  @IsDateString()
  cycleEndDate!: string;

  @ApiProperty({ example: 30000 })
  @IsNumber()
  @Min(1)
  seasonBagTarget!: number;

  /**
   * Bags a player must save in the season to vote and to win its grand prize.
   * Optional: left out, the season stores DEFAULT_SEASON_MINIMUM_BAGS (18).
   */
  @ApiProperty({
    type: Number,
    required: false,
    example: DEFAULT_SEASON_MINIMUM_BAGS,
    default: DEFAULT_SEASON_MINIMUM_BAGS,
    minimum: 1,
    maximum: 500,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  minimumBags?: number | undefined;

  @ApiProperty({ example: 5, minimum: 1, maximum: 50 })
  @IsNumber()
  @Min(1)
  @Max(50)
  recipientCount!: number;

  /**
   * The season's discount in percent, for every ranked player who does not
   * win the grand prize. Optional: left out, the season runs at
   * `DEFAULT_SEASON_DISCOUNT_PERCENT` (10), the schema default.
   */
  @ApiProperty({
    type: Number,
    required: false,
    example: 10,
    default: DEFAULT_SEASON_DISCOUNT_PERCENT,
    minimum: MIN_SEASON_DISCOUNT_PERCENT,
    maximum: MAX_SEASON_DISCOUNT_PERCENT,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_SEASON_DISCOUNT_PERCENT)
  @Max(MAX_SEASON_DISCOUNT_PERCENT)
  discountPercent?: number;

  @ApiProperty({ type: [CreatePrizeOptionDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @ArrayMinSize(2)
  @ArrayMaxSize(10)
  @Type(() => CreatePrizeOptionDto)
  prizes!: CreatePrizeOptionDto[];

  /**
   * Auto mode: when the season ends, the next half-year starts by itself as a
   * copy of this one. Left out, on.
   */
  @ApiProperty({ type: Boolean, required: false, default: true })
  @IsOptional()
  @IsBoolean()
  autoNextSeason?: boolean | undefined;
}
