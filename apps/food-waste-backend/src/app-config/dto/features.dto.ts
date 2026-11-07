import { ApiProperty } from '@nestjs/swagger';

/**
 * The effective value of every switch a client hides something for. The server
 * enforces each one itself; a client that cannot read this still gets refused.
 */
export class FeaturesResponseDto {
  @ApiProperty({
    type: Boolean,
    description: 'Online payment (FEATURE_ONLINE_PAYMENT). Off unless exactly "true".',
  })
  onlinePayment!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'New delivery orders (FEATURE_DELIVERY_ORDERS). Existing delivery orders are not affected.',
  })
  deliveryOrders!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'Every Google sign-in (FEATURE_GOOGLE_SIGN_IN).',
  })
  googleSignIn!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'New accounts through Google: false when FEATURE_GOOGLE_SIGNUP or FEATURE_NEW_SIGNUPS is off.',
  })
  googleSignup!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'Public sign-up by email and Google (FEATURE_NEW_SIGNUPS).',
  })
  newSignups!: boolean;
}
