import { DonationGoalCategory, SALES_PERIODS } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';

/**
 * `GET /merchant-wins`: everything the merchant "My wins" page shows, in one
 * response (`.claude/work/merchant-wins-page.md`). Every figure is a figure
 * another screen already shows, read from the same calculation, except the
 * customer split and the fund's business count.
 */

export class WinsCustomersDto {
  @ApiProperty({ type: Number, description: 'Customers with an order counted in the period.' })
  total!: number;

  @ApiProperty({
    type: Number,
    description: 'Of those, customers whose first order at the shops in scope is in the period.',
  })
  firstTime!: number;

  @ApiProperty({
    type: Number,
    description:
      'Of those, customers who had ordered before the period; for `all`, customers with more than one order.',
  })
  returning!: number;
}

export class WinsRatingDto {
  @ApiProperty({ type: Number, description: 'Average rating, weighted by review count.' })
  average!: number;

  @ApiProperty({ type: Number })
  count!: number;
}

export class WinsTierDto {
  @ApiProperty({ type: String, description: 'Tier key (the web app translates it).' })
  name!: string;

  @ApiProperty({ type: Number, description: 'Bags saved, all time, to reach this tier.' })
  threshold!: number;

  @ApiProperty({ type: Boolean })
  reached!: boolean;
}

export class WinsMilestonesDto {
  @ApiProperty({ type: Number, description: 'Bags saved, all time.' })
  bagsSaved!: number;

  @ApiProperty({ type: String })
  current!: string;

  @ApiProperty({ type: String, nullable: true, description: 'Null at the last tier.' })
  next!: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Null at the last tier.' })
  bagsToNext!: number | null;

  @ApiProperty({ type: Number, description: '0-100 within the current tier; 100 at the last.' })
  progress!: number;

  @ApiProperty({ type: () => [WinsTierDto] })
  tiers!: WinsTierDto[];
}

export class WinsFundItemDto {
  @ApiProperty({ enum: DonationGoalCategory })
  category!: DonationGoalCategory;

  @ApiProperty({ type: Number })
  count!: number;
}

export class WinsFundMineDto {
  @ApiProperty({ type: Number, description: 'Items the shop sales funded, all categories.' })
  totalItems!: number;

  @ApiProperty({ type: () => [WinsFundItemDto], description: 'Only categories with an item.' })
  items!: WinsFundItemDto[];

  @ApiProperty({
    type: Number,
    description: '0-99: how far the shop sales are toward their next item in the active category.',
  })
  nextItemProgress!: number;
}

export class WinsFundSeasonDto {
  @ApiProperty({ enum: DonationGoalCategory })
  activeCategory!: DonationGoalCategory;

  @ApiProperty({
    type: () => [WinsFundItemDto],
    description: 'Items funded this season by every shop, only categories with an item.',
  })
  items!: WinsFundItemDto[];

  @ApiProperty({ type: Number, description: 'Businesses whose sales have fed the fund.' })
  businesses!: number;
}

export class WinsFundDto {
  @ApiProperty({
    type: () => WinsFundMineDto,
    nullable: true,
    description: "Null when a location manager's shop has no owner.",
  })
  mine!: WinsFundMineDto | null;

  @ApiProperty({
    type: () => WinsFundSeasonDto,
    nullable: true,
    description: 'Null when the fund cannot be read.',
  })
  season!: WinsFundSeasonDto | null;
}

export class MerchantWinsResponseDto {
  @ApiProperty({ enum: SALES_PERIODS })
  period!: (typeof SALES_PERIODS)[number];

  @ApiProperty({ type: String, example: 'TND' })
  currency!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The shop name for the greeting; null for an owner of several shops.',
  })
  shopName!: string | null;

  @ApiProperty({ type: Number, description: 'Money received, as on the earnings card.' })
  earned!: number;

  @ApiProperty({
    type: Number,
    description: 'The same food at its price before the discount: a value, not earnings.',
  })
  shopValue!: number;

  @ApiProperty({ type: Number })
  orders!: number;

  @ApiProperty({ type: Number, description: 'Bags in the orders the earnings count.' })
  bags!: number;

  @ApiProperty({ type: () => WinsCustomersDto })
  customers!: WinsCustomersDto;

  @ApiProperty({ type: () => WinsRatingDto, nullable: true, description: 'Null with no review.' })
  rating!: WinsRatingDto | null;

  @ApiProperty({ type: () => WinsMilestonesDto })
  milestones!: WinsMilestonesDto;

  @ApiProperty({ type: () => WinsFundDto })
  fund!: WinsFundDto;
}
