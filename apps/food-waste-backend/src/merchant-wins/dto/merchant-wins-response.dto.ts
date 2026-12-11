import { DonationGoalCategory, SALES_PERIODS } from '@foodwaste/shared';
import { ApiProperty, getSchemaPath } from '@nestjs/swagger';

import { nullableObject } from '../../common/dto/nullable-object';

/**
 * `GET /merchant-wins`: everything the merchant "My wins" page shows, in one
 * response (`.claude/work/merchant-wins-page.md`). Every figure is a figure
 * another screen already shows, read from the same calculation, except the
 * customer split and the fund's business count.
 *
 * The three nullable objects (`rating`, `fund.mine`, `fund.season`) are
 * written inline with `nullableObject`: OpenAPI 3.0 has no nullable `$ref`.
 * Their shapes are plain types here; `WinsFundItemDto` is registered with
 * `@ApiExtraModels` on the controller for the item arrays inside them.
 */

export class WinsCustomersDto {
  @ApiProperty({ type: Number, description: 'Customers with an order counted in the period.' })
  total!: number;

  @ApiProperty({
    type: Number,
    description:
      'Of those, customers whose first order at the shops in scope is in the period; for `all`, customers with exactly one order.',
  })
  firstTime!: number;

  @ApiProperty({
    type: Number,
    description:
      'Of those, customers who had ordered before the period; for `all`, customers with more than one order.',
  })
  returning!: number;
}

export interface WinsRatingDto {
  /** Average rating, weighted by review count. */
  average: number;
  count: number;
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

export interface WinsFundMineDto {
  totalItems: number;
  items: WinsFundItemDto[];
  nextItemProgress: number;
  contributed: boolean;
}

export interface WinsFundSeasonDto {
  activeCategory: DonationGoalCategory;
  items: WinsFundItemDto[];
  businesses: number;
}

const CATEGORIES = Object.values(DonationGoalCategory);
const FUND_ITEMS = {
  type: 'array',
  items: { $ref: getSchemaPath(WinsFundItemDto) },
} as const;

export class WinsFundDto {
  @ApiProperty(
    nullableObject(
      {
        totalItems: { type: 'number', description: 'Items the shop sales funded, all categories.' },
        items: { ...FUND_ITEMS, description: 'Only categories with an item.' },
        nextItemProgress: {
          type: 'number',
          description:
            '0-99: how far the shop sales are toward their next item in the category an unchosen gift goes to now.',
        },
        contributed: {
          type: 'boolean',
          description: 'True when the shop sales have fed the fund at least once.',
        },
      },
      "Null when a location manager's shop has no owner or the ledger cannot be read.",
    ),
  )
  mine!: WinsFundMineDto | null;

  @ApiProperty(
    nullableObject(
      {
        activeCategory: {
          type: 'string',
          enum: CATEGORIES,
          description:
            'The goal a gift with no goal chosen goes to now: five goals are open at once.',
        },
        items: {
          ...FUND_ITEMS,
          description:
            "Items each goal's current round has bought, every shop together; only goals with an item.",
        },
        businesses: {
          type: 'number',
          description: 'Merchant accounts whose sales have fed the fund, all time.',
        },
      },
      'Null when no goal has an active pool or the fund cannot be read.',
    ),
  )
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

  @ApiProperty({
    type: Number,
    description: 'Orders in the period still being verified: not in the figures yet.',
  })
  unverified!: number;

  @ApiProperty({
    type: Number,
    description:
      'Bags in the orders the earnings count (paid for); milestones count fulfilled bags, as the ESG page does.',
  })
  bags!: number;

  @ApiProperty({ type: () => WinsCustomersDto })
  customers!: WinsCustomersDto;

  @ApiProperty(
    nullableObject(
      {
        average: { type: 'number', description: 'Average rating, weighted by review count.' },
        count: { type: 'number' },
      },
      'Null with no review.',
    ),
  )
  rating!: WinsRatingDto | null;

  @ApiProperty({ type: () => WinsMilestonesDto })
  milestones!: WinsMilestonesDto;

  @ApiProperty({ type: () => WinsFundDto })
  fund!: WinsFundDto;
}
