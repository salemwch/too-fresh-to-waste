import { DonationGoalCategory } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';

/** `POST /donations/me/choice`: the goal every gift waiting goes to. */
export class ChooseDonationGoalDto {
  @ApiProperty({
    enum: DonationGoalCategory,
    description: 'The goal every gift of the caller still waiting for its goal goes to. Final.',
  })
  @IsEnum(DonationGoalCategory)
  category!: DonationGoalCategory;
}

/** `GET /donations/me/pending`: the caller's gifts waiting for their goal. */
export class PendingDonationsResponseDto {
  @ApiProperty({ type: 'integer', minimum: 0, description: 'Gifts waiting for their goal' })
  count!: number;

  @ApiProperty({ minimum: 0, description: 'Their total, in TND to the millime' })
  amount!: number;

  @ApiProperty({ example: 'TND' })
  currency!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'When the first of them is given its goal by the sequence rule; null when none waits',
  })
  earliestDeadline!: string | null;

  @ApiProperty({
    enum: DonationGoalCategory,
    description: 'The goal the sequence rule would choose now (first goal of the lowest round)',
  })
  autoGoalCategory!: DonationGoalCategory;
}

/** `POST /donations/me/choice`: what the choice allocated. */
export class DonationChoiceResponseDto {
  @ApiProperty({ type: 'integer', minimum: 1, description: 'Gifts given the goal' })
  count!: number;

  @ApiProperty({ minimum: 0, description: 'Their total, in TND to the millime' })
  amount!: number;

  @ApiProperty({ example: 'TND' })
  currency!: string;

  @ApiProperty({ enum: DonationGoalCategory })
  category!: DonationGoalCategory;
}
