import {
  EstablishmentStatus,
  SHOP_TRADING_BLOCK_CODES,
  type ShopTradingBlockCode,
} from '@foodwaste/shared';
import { ApiProperty } from '@nestjs/swagger';

/**
 * Where the shop stands for orders now (`shopOrdersState`), computed on each
 * answer from the functions its pause and resume routes decide with.
 */
export class ShopOrdersStateDto {
  @ApiProperty({
    type: String,
    // OpenAPI 3.0: a nullable enum lists null among its values, or null is refused.
    enum: [...SHOP_TRADING_BLOCK_CODES, null],
    nullable: true,
    example: null,
    description:
      'Why the platform keeps the shop from trading (not approved, suspended, trial or paid period ended): the code the resume route refuses with. Null when it may trade.',
  })
  block!: ShopTradingBlockCode | null;

  @ApiProperty({ type: Boolean, description: 'The shop paused its own orders.' })
  paused!: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: null,
    description: 'When the shop paused its orders; null when it is not paused.',
  })
  pausedAt!: string | null;

  @ApiProperty({
    type: Boolean,
    description:
      "An administrator stopped the shop's publications for today (Tunis day): nothing goes on sale until tomorrow or until an administrator lifts it.",
  })
  publishingStopped!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'PATCH /establishments/{id}/orders/pause would pause the shop now.',
  })
  canPause!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'PATCH /establishments/{id}/orders/resume would take orders again now.',
  })
  canResume!: boolean;
}

/**
 * One of the caller's shops (`GET /establishments/my-establishment`). The
 * stored establishment's other fields come too; only these are documented.
 */
export class MyEstablishmentDto {
  @ApiProperty({ type: String, example: '665f1c2b9d3e4a0012345678' })
  _id!: string;

  @ApiProperty({ type: String, example: 'Boulangerie du Lac' })
  name!: string;

  @ApiProperty({ type: String, enum: EstablishmentStatus })
  status!: EstablishmentStatus;

  @ApiProperty({ type: () => ShopOrdersStateDto })
  ordersState!: ShopOrdersStateDto;
}
