import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** A shop's own pause, as its staff see it (`Establishment.ordersPause`). */
export class ShopOrdersPauseDto {
  @ApiProperty({ type: String, format: 'date-time' })
  at!: string;

  @ApiProperty({ type: String, description: 'Who paused it (user id)' })
  by!: string;
}

/** `PATCH /establishments/:id/orders/pause` and `/resume`: the shop's state after the change. */
export class ShopPauseStateDto {
  @ApiProperty({ type: String })
  _id!: string;

  @ApiProperty({ type: Boolean, description: 'true after a pause, false after a resume' })
  paused!: boolean;

  @ApiPropertyOptional({ type: () => ShopOrdersPauseDto, description: 'Present while paused' })
  ordersPause?: ShopOrdersPauseDto;

  @ApiProperty({
    type: Number,
    description: 'Offers this change took off sale (pause) or put back on sale (resume)',
  })
  offersChanged!: number;
}
