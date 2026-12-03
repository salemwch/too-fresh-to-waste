import { DAY_FAILURE_CODES, OfferStatus, type DayFailureCode } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';

import {
  DAILY_BAG_ACTIONS,
  DAY_STATES,
  type DailyBagAction,
  type DayState,
} from '../utils/day-plan.util';
import { BagPickupWindowDto } from './bag-listing.dto';

/** `PATCH /bag-listings/:id/today`: today's number of bags. */
export class DailyBagQuantityDto {
  @ApiProperty({ type: Number, minimum: 1, maximum: 1000, example: 5 })
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;
}

/** Why today's bags could not go on sale. */
export class DailyBagFailureDto {
  @ApiProperty({
    type: String,
    enum: DAY_FAILURE_CODES,
    description: 'Why the bags did not go on sale (`DAY_FAILURE_CODES`)',
    example: 'SHOP_PAUSED',
  })
  code!: DayFailureCode;

  @ApiProperty({ type: String, format: 'date-time' })
  at!: string;
}

/** The offer that put today's bags on sale, as it stands now. */
export class DailyBagOfferDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, enum: Object.values(OfferStatus) })
  status!: OfferStatus;

  @ApiProperty({ type: Number })
  totalQuantity!: number;

  @ApiProperty({ type: Number })
  reservedQuantity!: number;

  @ApiProperty({ type: Number })
  soldQuantity!: number;
}

/** One Surprise Bag today, as the shop's dashboard shows it. */
export class DailyBagDto {
  @ApiProperty({ type: String })
  listingId!: string;

  @ApiPropertyOptional({ type: String })
  name?: string;

  @ApiPropertyOptional({ type: String })
  image?: string;

  @ApiProperty({ type: String, example: '2026-12-02', description: 'The Tunis day' })
  date!: string;

  @ApiProperty({
    type: String,
    enum: DAY_STATES,
    description:
      'Derived on each read: published or cancelled (the shop cancelled the day’s offer; publishing again reopens that same offer) wins, then ended (pickup over), switched_off, setup_needed, paused, failed, adjusted (today’s quantity), planned or not_scheduled (the week).',
  })
  state!: DayState;

  @ApiProperty({
    type: [String],
    enum: DAILY_BAG_ACTIONS,
    example: ['publish', 'quantity', 'pause'],
    description:
      'What the server accepts on this bag now, read at the time of this answer: publish (POST .../today/publish), quantity (PATCH .../today), pause and resume (PATCH .../today/pause, .../resume), and on the offer it went on sale as, pauseSale and resumeSale (PATCH /offers/{offer.id}/pause, /offers/{offer.id}/resume). Empty once the pickup has ended. The shop’s own state (approval, pause, a stop) is judged when it publishes or resumes (ordersState on GET /establishments/my-establishment), and a publication refused then reads failed.',
  })
  actions!: DailyBagAction[];

  @ApiPropertyOptional({
    type: Number,
    description:
      'On sale, the offer’s total; before, today’s quantity if set, otherwise the week’s; absent while the bag has no week',
  })
  quantity?: number;

  @ApiProperty({ type: Boolean })
  autoPublish!: boolean;

  @ApiPropertyOptional({ type: String, example: '18:30' })
  saleTime?: string;

  @ApiPropertyOptional({ type: () => BagPickupWindowDto })
  pickupWindow?: BagPickupWindowDto;

  @ApiPropertyOptional({ type: () => DailyBagFailureDto })
  failure?: DailyBagFailureDto;

  @ApiPropertyOptional({
    type: () => DailyBagOfferDto,
    description:
      'Once on sale; absent if that offer was deleted (the day is then not on sale, and may be published again)',
  })
  offer?: DailyBagOfferDto;
}
