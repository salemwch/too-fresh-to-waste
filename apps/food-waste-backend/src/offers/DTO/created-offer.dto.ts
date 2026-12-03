import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { OfferStatus, OfferType } from '../schemas/offer.schema';

import { OfferItemDto } from './create-offer.dto';
import { OfferCardPricingDto } from './offer-list.dto';

/** One pickup slot of a created offer, as stored. */
export class CreatedOfferPickupSlotDto {
  @ApiProperty({ type: String, example: '18:00' })
  startTime!: string;

  @ApiProperty({ type: String, example: '19:30' })
  endTime!: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, description: 'Orders the slot takes at most' })
  maxOrders?: number;

  @ApiProperty({ type: Number, minimum: 0 })
  currentOrders!: number;
}

/**
 * `POST /offers`: the offer as it was saved, a draft or, with `publish: true`,
 * on sale. The parts every new offer has; the stored document carries more
 * (counters, featuring flags), which a client must not rely on.
 * Held to the wire by `offer-create-publish.integration.spec.ts`.
 */
export class CreatedOfferDto {
  @ApiProperty({
    type: String,
    example: '507f1f77bcf86cd799439011',
    description: 'The offer id (the schema sends `id`, never `_id`)',
  })
  id!: string;

  @ApiProperty({ type: String, example: 'Fresh Bakery Surprise Bag' })
  title!: string;

  @ApiProperty({ type: String })
  description!: string;

  @ApiProperty({ type: String, description: 'The shop the offer belongs to' })
  establishmentId!: string;

  @ApiProperty({ type: String, description: 'The shop owner' })
  merchantId!: string;

  @ApiProperty({ enum: OfferType })
  type!: OfferType;

  @ApiProperty({
    enum: OfferStatus,
    description: '`draft` when saved, `active` with `publish: true`',
  })
  status!: OfferStatus;

  @ApiProperty({ type: Boolean, description: 'Shown to customers: true once on sale' })
  isActive!: boolean;

  @ApiProperty({ type: () => OfferCardPricingDto })
  pricing!: OfferCardPricingDto;

  @ApiProperty({ type: Number, minimum: 1 })
  totalQuantity!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  reservedQuantity!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  soldQuantity!: number;

  @ApiProperty({ type: [String], description: 'Canonical categories, set from `items` when sent' })
  categories!: string[];

  @ApiPropertyOptional({
    type: () => [OfferItemDto],
    description: 'What the offer holds; absent when the shop listed none',
  })
  items?: OfferItemDto[];

  @ApiProperty({ type: [String], description: 'Uploaded image URLs; empty without images' })
  images!: string[];

  @ApiProperty({ type: String, format: 'date-time' })
  availableFrom!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  availableUntil!: string;

  @ApiProperty({ type: [CreatedOfferPickupSlotDto] })
  pickupTimeSlots!: CreatedOfferPickupSlotDto[];

  @ApiProperty({ type: Boolean })
  isPickupToday!: boolean;

  @ApiProperty({ type: Boolean })
  isPickupTomorrow!: boolean;

  @ApiPropertyOptional({ type: String, format: 'date-time', description: 'Set when on sale' })
  publishedAt?: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}
