import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

import { OfferStatus, OfferType } from '../schemas/offer.schema';
import {
  REPEATABLE_VALUES,
  USUAL_OFFERS_MAX,
  YESTERDAY_OFFERS_MAX,
  type Repeatable,
} from '../utils/offer-shortcuts.util';

import { OfferCardPickupSlotDto, OfferCardPricingDto } from './offer-list.dto';

/**
 * The query of `GET /offers/my-offers/shortcuts`, applied with
 * `strictValidation()`: any other parameter answers 400. `establishmentId` is
 * read and documented by `@ObjectIdQuery` (a malformed id answers
 * `INVALID_ID`); it is declared here only so the strict pipe accepts it.
 */
export class MyOffersShortcutsQueryDto {
  @IsOptional()
  @IsString()
  establishmentId?: string | undefined;
}

export class OfferShortcutEstablishmentDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, description: 'Empty when the shop is no longer listed' })
  name!: string;
}

/** One offer a merchant may put back on sale from a shortcut. */
export class OfferShortcutDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  title!: string;

  @ApiProperty({ enum: OfferType })
  type!: OfferType;

  @ApiProperty({ type: String, required: false, description: 'First image only' })
  image?: string | undefined;

  @ApiProperty({ type: () => OfferCardPricingDto })
  pricing!: OfferCardPricingDto;

  @ApiProperty({ type: Number, description: 'Bags of the last window' })
  totalQuantity!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  availableFrom!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  availableUntil!: string;

  @ApiProperty({ type: [OfferCardPickupSlotDto] })
  pickupTimeSlots!: OfferCardPickupSlotDto[];

  @ApiProperty({ enum: OfferStatus })
  status!: OfferStatus;

  @ApiProperty({ type: Number, minimum: 0, description: 'Times it came back on sale' })
  comebackCount!: number;

  @ApiProperty({ type: () => OfferShortcutEstablishmentDto })
  establishment!: OfferShortcutEstablishmentDto;

  @ApiProperty({
    enum: REPEATABLE_VALUES,
    description:
      'yes: may be reactivated now; on_sale: still on sale in its window; collecting: a customer still holds a reservation',
  })
  repeatable!: Repeatable;
}

/** `GET /offers/my-offers/shortcuts`: the usual offers row and "Repeat yesterday". */
export class OfferShortcutsDto {
  @ApiProperty({
    type: [OfferShortcutDto],
    description: `At most ${USUAL_OFFERS_MAX}, most reused first`,
  })
  usual!: OfferShortcutDto[];

  @ApiProperty({
    type: [OfferShortcutDto],
    description: `Windows that overlapped the previous Tunisia day, earliest first; at most ${YESTERDAY_OFFERS_MAX}`,
  })
  yesterday!: OfferShortcutDto[];

  @ApiProperty({
    type: Boolean,
    description: `More than ${YESTERDAY_OFFERS_MAX} offers ran yesterday`,
  })
  truncated!: boolean;
}
