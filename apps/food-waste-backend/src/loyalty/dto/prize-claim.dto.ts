import { IsMongoId, IsNotEmpty } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { PrizeClaimStatus, PrizeType } from '../schemas/prize-claim.schema';

export class ClaimDiscountDto {
  @ApiProperty({ description: 'ID of the partner establishment for the discount' })
  @IsNotEmpty()
  @IsMongoId()
  establishmentId!: string;
}

/** A prize claim as the claim routes send it (`PrizeClaimService.toResponse`). */
export class PrizeClaimResponseDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  userId!: string;

  @ApiProperty({ enum: PrizeType })
  prizeType!: PrizeType;

  @ApiPropertyOptional({ type: String })
  prizeName?: string;

  @ApiPropertyOptional({ type: String })
  prizeCategory?: string;

  @ApiPropertyOptional({
    type: Number,
    description: 'A discount claim: the percent it was claimed at, whatever the season says later.',
  })
  discountPercent?: number;

  @ApiProperty({ enum: PrizeClaimStatus })
  status!: PrizeClaimStatus;

  @ApiProperty({ type: Number })
  rank!: number;

  @ApiProperty({ type: Number })
  totalPoints!: number;

  @ApiProperty({ type: Number })
  cycleNumber!: number;

  @ApiPropertyOptional({ type: String })
  establishmentId?: string;

  @ApiPropertyOptional({ type: String })
  establishmentName?: string;

  @ApiPropertyOptional({ type: String })
  voucherCode?: string;

  @ApiPropertyOptional({ type: String })
  adminNotes?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  verifiedAt?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  deliveredAt?: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}
