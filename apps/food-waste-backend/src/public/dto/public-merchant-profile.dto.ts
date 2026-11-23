import { DonationGoalCategory } from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';

import { nullableObject } from '../../common/dto/nullable-object';

/**
 * `GET /public/merchants/:slug`: a store's public impact page
 * (`.claude/work/merchant-impact-social-proof.md`, PR A). Public and cached
 * by slug, so it carries nothing about the viewer and nothing that
 * identifies a person beyond a reviewer's first name and initial.
 *
 * No money: the fund is shown as items, never TND, because the fund is a
 * fixed share of sales and its total would publish the store's turnover.
 */

export class PublicFundItemDto {
  @ApiProperty({ enum: DonationGoalCategory })
  category!: DonationGoalCategory;

  @ApiProperty({ type: Number, description: 'Whole items the store sales funded.' })
  count!: number;
}

export class PublicMerchantFundDto {
  @ApiProperty({ type: Number, description: 'Items funded, every category.' })
  totalItems!: number;

  @ApiProperty({
    type: () => [PublicFundItemDto],
    description:
      'Clothes and school kits for children, in the order the fund buys them; only categories with an item.',
  })
  children!: PublicFundItemDto[];

  @ApiProperty({
    type: () => [PublicFundItemDto],
    description: 'Medicine for the elderly; only categories with an item.',
  })
  elderly!: PublicFundItemDto[];
}

export class PublicMerchantImpactDto {
  @ApiProperty({ type: Number, description: 'Bags in fulfilled orders, all time.' })
  bagsSaved!: number;

  @ApiProperty({
    type: Number,
    description:
      'Meals (an estimate), from the food weight of each order line: the weight the shop stated, or a typical weight for its category.',
  })
  mealsRecovered!: number;

  @ApiProperty({ type: Number, description: 'Food saved, kg, one decimal.' })
  foodKg!: number;

  @ApiProperty({
    type: Number,
    description: 'CO2 avoided, kg, one decimal. Never the hero figure.',
  })
  co2Kg!: number;

  @ApiProperty({ type: Number, description: 'Water footprint avoided, litres.' })
  waterLitres!: number;

  @ApiProperty({ type: Number, description: 'Years one tree takes to absorb the same CO2.' })
  treeYears!: number;
}

export class PublicTestimonialDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'First name and initial ("Yassine B."); null when the account holds no usable name.',
  })
  name!: string | null;

  @ApiProperty({ type: Number, description: '3 to 5.' })
  rating!: number;

  @ApiProperty({
    type: [String],
    description: 'Highlights the reviewer chose; the apps word them.',
  })
  tags!: string[];

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Free text, only on reviews written before 2026-10-24.',
  })
  comment!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export interface PublicRatingDto {
  average: number;
  count: number;
}

/** `GET /public/merchants`: the address of every store page that shows. */
export class PublicMerchantListDto {
  @ApiProperty({
    type: [String],
    example: ['boulangerie-el-menzah-ariana'],
    description:
      'Addresses (`publicSlug`) of every store whose page shows by the page rule, lapsed ones included, in address order, as of the last cache refresh.',
  })
  slugs!: string[];
}

export class PublicMerchantProfileDto {
  @ApiProperty({ type: String, example: 'boulangerie-el-menzah-ariana' })
  slug!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: String })
  description!: string;

  @ApiProperty({ type: String, description: 'Establishment type key.' })
  type!: string;

  @ApiProperty({ type: String, nullable: true })
  city!: string | null;

  @ApiProperty({ type: [String], description: 'Up to 5 image URLs.' })
  images!: string[];

  @ApiProperty(
    nullableObject(
      {
        average: { type: 'number', description: 'Every approved review, not only the highlights.' },
        count: { type: 'number' },
      },
      'Null with no review.',
    ),
  )
  rating!: PublicRatingDto | null;

  @ApiProperty({
    type: String,
    description: 'ESG tier key, by bags saved (the apps translate it).',
  })
  tier!: string;

  @ApiProperty({
    type: String,
    example: '2026-10',
    description: 'Month the store became a partner (approval, else sign-up), Tunis time.',
  })
  partnerSince!: string;

  @ApiProperty({ type: Boolean, description: 'Approved on or before 2026-12-31. Never revoked.' })
  foundingPartner!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'False when only its subscription stopped it: the page stays, its offers do not show.',
  })
  trading!: boolean;

  @ApiProperty({ type: Number, description: 'Offers on sale now; 0 when not trading.' })
  liveOffers!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Distinct customers, all time; null below 50, never rounded up.',
  })
  customersServed!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Estimated: each customer once plus one person per item funded. Null with customersServed.',
  })
  peopleHelped!: number | null;

  @ApiProperty({ type: () => PublicMerchantImpactDto })
  impact!: PublicMerchantImpactDto;

  @ApiProperty({ type: () => PublicMerchantFundDto })
  fund!: PublicMerchantFundDto;

  @ApiProperty({
    type: () => [PublicTestimonialDto],
    description: 'Up to 3 approved reviews of 3 stars or more.',
  })
  testimonials!: PublicTestimonialDto[];
}
