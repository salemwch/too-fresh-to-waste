import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDefined, IsEnum, IsOptional, IsString, Matches } from 'class-validator';

/**
 * A payment reference as a provider issues one: a Konnect id (24 hex
 * characters) or the stub's `stub-<millimes>-<hex>`. Letters, digits, `-` and
 * `_` only, so it stays one path segment of the provider's URL.
 */
export const PAYMENT_REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export class InitiateSubscriptionDto {
  @ApiProperty({
    enum: ['standard', 'pro'],
    description: 'Subscription tier',
  })
  @IsEnum(['standard', 'pro'])
  tier!: 'standard' | 'pro';

  @ApiProperty({
    enum: ['monthly', 'yearly'],
    description: 'Billing cycle',
  })
  @IsEnum(['monthly', 'yearly'])
  cycle!: 'monthly' | 'yearly';

  @ApiPropertyOptional({
    description: 'Establishment ID (required if merchant owns multiple)',
  })
  @IsOptional()
  @IsString()
  establishmentId?: string;
}

export class SubscriptionStatusResponseDto {
  @ApiProperty()
  subscriptionStatus!: 'trial' | 'paid' | 'suspended';

  @ApiPropertyOptional()
  subscriptionTier?: 'standard' | 'pro';

  @ApiPropertyOptional()
  subscriptionCycle?: 'monthly' | 'yearly';

  @ApiPropertyOptional()
  trialEndsAt?: Date;

  @ApiPropertyOptional()
  subscriptionExpiresAt?: Date;

  @ApiProperty()
  canPublishOffers!: boolean;
}

export class InitiatePaymentResponseDto {
  @ApiProperty({ description: 'Konnect payment page URL to redirect the merchant to' })
  payUrl!: string;

  @ApiProperty({ description: 'Konnect payment reference for tracking' })
  paymentRef!: string;
}

/** `GET /subscriptions/verify`: the reference Konnect sent the merchant back with. */
export class VerifyPaymentQueryDto {
  @ApiProperty({
    description: 'The payment reference from the provider redirect',
    pattern: PAYMENT_REF_PATTERN.source,
    example: '6a7cc8351442e84477d1aea1',
  })
  @IsDefined()
  @IsString()
  @Matches(PAYMENT_REF_PATTERN)
  paymentRef!: string;
}
