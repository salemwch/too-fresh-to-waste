import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsMongoId } from 'class-validator';

/** At most this many orders in one expiry approval, as the admin bulk routes allow. */
export const APPROVE_EXPIRATION_MAX_ORDERS = 100;

/**
 * Body of PATCH /orders/approve-expiration. Read with a bare `@Body('orderIds')`
 * before, so a missing or malformed list reached the service and answered 500.
 */
export class ApproveExpirationDto {
  @ApiProperty({
    type: [String],
    description: `The orders to approve for expiry: 1 to ${APPROVE_EXPIRATION_MAX_ORDERS} order ids. Orders the caller does not handle are left out.`,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(APPROVE_EXPIRATION_MAX_ORDERS)
  @IsMongoId({ each: true })
  orderIds!: string[];
}

/** Body of PATCH /orders/:id/approve-pickup-extension. */
export class ApprovePickupExtensionDto {
  @ApiProperty({
    type: Boolean,
    description: "true grants the customer's request for more time, false declines it.",
  })
  @IsBoolean()
  approved!: boolean;
}
