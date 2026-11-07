import { PICKUP_CODE_PATTERN } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  NotEquals,
} from 'class-validator';

import { SanitizeNumeric, SanitizeText } from '../../common/decorators/sanitize.decorator';

/**
 * The driver types, at the door, the code the customer shows him. The code is
 * the proof the food reached the person who ordered it; a delivered order also
 * records the full amount due as collected (the driver never collects less).
 */
export class MarkDeliveredDto {
  /** 4 digits, or 6 for an order placed before the change. */
  @ApiProperty({
    type: String,
    pattern: PICKUP_CODE_PATTERN.source,
    example: '0427',
    description: "The customer's order code, typed by the driver at the door.",
  })
  @SanitizeNumeric()
  @IsNotEmpty()
  @IsString()
  @Matches(PICKUP_CODE_PATTERN)
  deliveryCode!: string;
}

export const DELIVERY_FAILURE_REASONS = [
  'CUSTOMER_REFUSED',
  'CUSTOMER_UNREACHABLE',
  'CUSTOMER_UNAVAILABLE',
  'MERCHANT_FAULT',
  'DRIVER_FAULT',
] as const;

export const DELIVERY_RECOVERIES = [
  'RECOVERABLE_PENDING',
  'RETURNED_TO_MERCHANT',
  'UNRECOVERABLE',
] as const;

export class FailDeliveryDto {
  @IsIn(DELIVERY_FAILURE_REASONS)
  reason!: (typeof DELIVERY_FAILURE_REASONS)[number];

  @IsIn(DELIVERY_RECOVERIES)
  recovery!: (typeof DELIVERY_RECOVERIES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @SanitizeText()
  notes?: string;
}

export class MoveFloatDto {
  @IsIn(['ISSUED', 'RETURNED'])
  type!: 'ISSUED' | 'RETURNED';

  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(100000)
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @SanitizeText()
  reason?: string;
}

export class RecordHandoverDto {
  /** > 0 the driver handed cash to TFTW; < 0 TFTW paid the driver. */
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @NotEquals(0)
  @Min(-100000)
  @Max(100000)
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @SanitizeText()
  notes?: string;
}

export class ResolveRecoveryDto {
  @IsIn(['RETURNED_TO_MERCHANT', 'UNRECOVERABLE'])
  recovery!: 'RETURNED_TO_MERCHANT' | 'UNRECOVERABLE';
}

export class ReconciliationQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsMongoId()
  driverId?: string;
}
