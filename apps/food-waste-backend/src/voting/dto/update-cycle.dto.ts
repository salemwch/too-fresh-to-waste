import { MAX_SEASON_DISCOUNT_PERCENT, MIN_SEASON_DISCOUNT_PERCENT } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsString,
  IsNumber,
  IsDateString,
  IsArray,
  ValidateNested,
  Min,
  Max,
  ArrayMinSize,
  ArrayMaxSize,
  IsOptional,
  IsInt,
  IsBoolean,
} from 'class-validator';

import { CreatePrizeOptionDto } from './create-cycle.dto';

export class UpdateCycleDto {
  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsString()
  name?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsDateString()
  cycleStartDate?: string | undefined;

  @ApiProperty({ type: String, required: false })
  @IsOptional()
  @IsDateString()
  cycleEndDate?: string | undefined;

  @ApiProperty({ type: Number, required: false })
  @IsOptional()
  @IsNumber()
  @Min(1)
  seasonBagTarget?: number | undefined;

  @ApiProperty({ type: Number, required: false, minimum: 1, maximum: 500 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(500)
  minimumBags?: number | undefined;

  @ApiProperty({ type: Number, required: false, minimum: 1, maximum: 50 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(50)
  recipientCount?: number | undefined;

  /**
   * Changeable at any status until the season has a discount claim: a claimed
   * voucher keeps its percent, so the season's must not move under it
   * (`VotingService.updateCycle`). Sending the current value again is allowed.
   */
  @ApiProperty({
    type: Number,
    required: false,
    minimum: MIN_SEASON_DISCOUNT_PERCENT,
    maximum: MAX_SEASON_DISCOUNT_PERCENT,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_SEASON_DISCOUNT_PERCENT)
  @Max(MAX_SEASON_DISCOUNT_PERCENT)
  discountPercent?: number | undefined;

  @ApiProperty({ required: false, type: [CreatePrizeOptionDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @ArrayMinSize(2)
  @ArrayMaxSize(10)
  @Type(() => CreatePrizeOptionDto)
  prizes?: CreatePrizeOptionDto[] | undefined;

  /** Auto mode; never locked, so it can be turned on or off in any status. */
  @ApiProperty({ type: Boolean, required: false })
  @IsOptional()
  @IsBoolean()
  autoNextSeason?: boolean | undefined;
}
