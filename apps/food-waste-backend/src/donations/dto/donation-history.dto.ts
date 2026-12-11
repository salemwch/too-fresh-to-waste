import { DonationGoalCategory } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';

import { DonationPoolStatus } from '../schemas/donation-pool.schema';

/** One past round of a goal: a pool no longer open. */
export class DonationRoundHistoryDto {
  @ApiProperty({ type: String, description: "The round's pool id" })
  poolId!: string;

  @ApiProperty({ type: 'integer', minimum: 1 })
  round!: number;

  @ApiProperty({
    enum: DonationPoolStatus,
    description:
      'funded (reached its target), archived (funded and archived, or stopped by the old restart), season_complete (legacy)',
  })
  status!: DonationPoolStatus;

  @ApiProperty({ type: Number, minimum: 0, description: 'TND the round holds' })
  currentAmount!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  targetAmount!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  contributorCount!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  startDate!: string;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  archivedAt!: string | null;
}

/** A goal's past rounds, newest first. */
export class DonationGoalHistoryDto {
  @ApiProperty({ enum: DonationGoalCategory })
  category!: DonationGoalCategory;

  @ApiProperty({ type: () => [DonationRoundHistoryDto] })
  rounds!: DonationRoundHistoryDto[];
}
