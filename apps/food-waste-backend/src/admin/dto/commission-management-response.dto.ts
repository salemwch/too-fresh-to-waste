import { ApiProperty } from '@nestjs/swagger';

/**
 * A row of `GET /admin/commission/merchants` (`CommissionManagementService`).
 * Documented so the admin table reads generated types; every key is always
 * present.
 */
export class CommissionMerchantRowDto {
  @ApiProperty({ type: String, description: 'Duplicate of establishmentId; the table keys on it.' })
  id!: string;

  @ApiProperty({ type: String })
  establishmentId!: string;

  @ApiProperty({ type: String })
  establishmentName!: string;

  @ApiProperty({ type: String })
  merchantName!: string;

  @ApiProperty({ type: String, nullable: true })
  city!: string | null;

  @ApiProperty({
    type: Number,
    description: 'Outstanding balance the store owes; negative: a credit.',
  })
  commissionDue!: number;

  @ApiProperty({
    type: Number,
    description:
      'The part of commissionDue the open collection round is taking now; 0 when none is open.',
  })
  commissionCollecting!: number;

  @ApiProperty({
    type: Number,
    description:
      'commissionDue - commissionCollecting: waits for the next round (negative: a credit).',
  })
  commissionWaiting!: number;

  @ApiProperty({ type: Number, description: 'Food subtotal across the period.' })
  gmv!: number;

  @ApiProperty({ type: Number })
  accrued!: number;

  @ApiProperty({ type: Number })
  collected!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'collected / gmv; drifts from 0.19 when something is wrong. Null with no sales.',
  })
  effectiveRate!: number | null;

  @ApiProperty({ type: Number, description: 'Orders that accrued commission in the period.' })
  accrualCount!: number;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastSettlementAt!: string | null;
}
