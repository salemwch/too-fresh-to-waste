import { ApiProperty } from '@nestjs/swagger';
import { IsMongoId, IsNotEmpty } from 'class-validator';

import type { SeasonProgress } from '../../voting/services/season-progress.service';

// =============================================================================
// REQUESTS
// =============================================================================

export class MarkLockedInSeenDto {
  @ApiProperty({ description: 'The season whose sheet was shown (SeasonProgressDto.cycleId)' })
  @IsNotEmpty()
  @IsMongoId()
  cycleId!: string;
}

// =============================================================================
// RESPONSES (documentation only). `implements` catches a field the service
// type gains or changes that the DTO lacks; a field added to a DTO alone still
// compiles, so keep them in step by hand.
// =============================================================================

export class SeasonProgressDto implements SeasonProgress {
  @ApiProperty()
  cycleId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startsAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'The season end date; its bags count until it closes',
  })
  endsAt!: Date;

  @ApiProperty({
    description: "The season's bag bar for the grand prize (admin-set, 18 unless set)",
  })
  minimumBags!: number;

  @ApiProperty({ description: 'How many qualified players win the grand prize' })
  recipientCount!: number;

  @ApiProperty({ description: "The season's discount percent" })
  discountPercent!: number;

  @ApiProperty({ description: 'Bags the caller saved in this season so far' })
  bagsThisSeason!: number;

  @ApiProperty({ description: 'Bags still missing to reach minimumBags; 0 once qualified' })
  bagsToQualify!: number;

  @ApiProperty({ description: 'bagsThisSeason >= minimumBags' })
  qualified!: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Place on the prize ranking; null with no points yet',
  })
  rank!: number | null;

  @ApiProperty({ description: 'Would win the grand prize if the season closed now' })
  prizeNow!: boolean;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Would win the grand prize once qualified, from the current rank; null while not known yet',
  })
  winsOnceQualified!: boolean | null;

  @ApiProperty({ description: 'The "spot locked in" sheet was shown for this season already' })
  lockedInSeen!: boolean;
}

export class SeasonProgressResponseDto {
  @ApiProperty()
  message!: string;

  @ApiProperty({
    type: SeasonProgressDto,
    nullable: true,
    description: 'Null when no season is in play',
  })
  data!: SeasonProgressDto | null;
}
