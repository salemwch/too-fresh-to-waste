import { OfferStatus } from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { OFFER_PAUSE_SCOPES, type OfferPauseScope } from '../schemas/offer.schema';

/** An offer's last pause; it says why the offer is paused only while its status is `paused`. */
export class OfferPauseDto {
  @ApiProperty({
    enum: OFFER_PAUSE_SCOPES,
    description:
      "`offer`: that offer was paused; `shop`: the whole shop was paused; `owner`: the shop's owner's account is not active",
  })
  scope!: OfferPauseScope;

  @ApiProperty({ type: String, format: 'date-time' })
  at!: string;

  @ApiPropertyOptional({ type: String, description: 'Who paused it (user id)' })
  by?: string;
}

/** `PATCH /offers/:id/pause` and `/resume`: the offer's sale state after the change. */
export class OfferPauseStateDto {
  @ApiProperty({ type: String })
  _id!: string;

  @ApiProperty({
    enum: OfferStatus,
    description: '`paused` after a pause; `active` or `sold_out` (by the bags left) after a resume',
  })
  status!: OfferStatus;

  @ApiProperty({ type: Boolean, description: 'Shown to customers; a pause does not change it' })
  isActive!: boolean;

  @ApiPropertyOptional({ type: () => OfferPauseDto })
  pause?: OfferPauseDto;
}
