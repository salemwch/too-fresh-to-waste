import { ApiProperty } from '@nestjs/swagger';

import { HeroWallConsentDto } from './hero-wall.dto';

/**
 * What the customer's rescued food meant: the sum of the stored impact of the
 * lines of their fulfilled orders (`customerImpact`), rounded once.
 */
export class LoyaltyAccountImpactDto {
  @ApiProperty({ example: 3.4, description: 'Food rescued, kg, one decimal' })
  foodKg!: number;

  @ApiProperty({ example: 8.5, description: 'CO2e avoided, kg, one decimal' })
  co2Kg!: number;

  @ApiProperty({ example: 646, description: 'Blue water avoided, litres, whole' })
  waterLitres!: number;
}

/**
 * `GET /loyalty/account`: the account document as stored (more fields than
 * listed here travel with it), plus `impact`. Documents the fields the apps
 * read. The `data` of the envelope.
 */
export class LoyaltyAccountResponseDto {
  @ApiProperty()
  _id!: string;

  @ApiProperty()
  userId!: string;

  @ApiProperty({ required: false })
  totalPoints?: number;

  @ApiProperty()
  availablePoints!: number;

  @ApiProperty()
  lifetimePointsEarned!: number;

  @ApiProperty()
  totalOrdersCount!: number;

  @ApiProperty({ description: 'Bags across every fulfilled order' })
  totalBagsSaved!: number;

  @ApiProperty({ required: false })
  totalAmountSpent?: number;

  @ApiProperty({ example: 'bronze' })
  currentTier!: string;

  @ApiProperty({ required: false })
  referralCount?: number;

  @ApiProperty({ type: String, format: 'date-time', required: false })
  joinedAt?: string;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  badges!: Record<string, unknown>[];

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  pointsHistory!: Record<string, unknown>[];

  @ApiProperty({ type: HeroWallConsentDto, required: false })
  heroWall?: HeroWallConsentDto;

  @ApiProperty({ type: LoyaltyAccountImpactDto })
  impact!: LoyaltyAccountImpactDto;
}
