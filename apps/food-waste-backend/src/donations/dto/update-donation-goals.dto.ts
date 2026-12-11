import type { CategoryPricingInput, UpdateDonationGoalsInput } from '@foodwaste/shared';
import { DonationGoalCategory } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsNumber,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

import { GOAL_SEQUENCE } from '../constants/goal-sequence.constant';

/** One goal's item price and count: its round's target is their product. */
export class CategoryPricingDto implements CategoryPricingInput {
  @ApiProperty({ enum: DonationGoalCategory })
  @IsEnum(DonationGoalCategory)
  category!: DonationGoalCategory;

  @ApiProperty({
    type: Number,
    description: 'Price per item in TND',
    minimum: 0.1,
    maximum: 100_000,
  })
  @IsNumber()
  @Min(0.1)
  @Max(100_000)
  itemPrice!: number;

  @ApiProperty({
    type: 'integer',
    description: 'Items a round buys',
    minimum: 1,
    maximum: 1_000_000,
  })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  targetCount!: number;
}

/**
 * `PATCH /admin/donations/pool`: each goal's price and count, and nothing
 * else. Five goals are open at once (owner, 2026-12-11), so the single-pool
 * settings (a target, a cause, a date, which goal is "active") are gone; the
 * global validation pipe refuses them (`forbidNonWhitelisted`).
 */
export class UpdateDonationGoalsDto implements UpdateDonationGoalsInput {
  @ApiProperty({
    type: () => [CategoryPricingDto],
    minItems: 1,
    maxItems: GOAL_SEQUENCE.length,
    description:
      "The goals to set, each at most once. A goal's current round takes the new target at once; a round whose balance already reaches it is funded in the same write and the next round opens with the rest.",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GOAL_SEQUENCE.length)
  // `?.`: an element that is not an object is refused by ValidateNested; it
  // must not throw here first (a 500).
  @ArrayUnique((pricing: CategoryPricingDto | null | undefined) => pricing?.category)
  @ValidateNested({ each: true })
  @Type(() => CategoryPricingDto)
  categoryPricing!: CategoryPricingDto[];
}
