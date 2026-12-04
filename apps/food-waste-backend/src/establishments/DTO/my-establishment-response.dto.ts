import {
  EstablishmentStatus,
  EstablishmentType,
  SHOP_TRADING_BLOCK_CODES,
  type ShopTradingBlockCode,
} from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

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
    description:
      'Whether this paused shop may reopen now: PATCH /establishments/{id}/orders/resume would take orders again. False for a shop that is not paused (nothing to reopen) and for a paused shop the platform keeps from trading (`block`). It is about the shop’s own pause only and says nothing about resuming an offer’s sale (`resumeSale` on a day’s bags, PATCH /offers/{id}/resume).',
  })
  canResume!: boolean;
}

/** Where the shop is, as its dashboard shows it. */
export class MyEstablishmentAddressDto {
  @ApiPropertyOptional({ type: String, example: '1 Rue de Marseille' })
  street?: string;

  @ApiPropertyOptional({ type: String, example: 'Tunis' })
  city?: string;

  @ApiPropertyOptional({ type: String, example: '1000' })
  postalCode?: string;
}

/** One day of the shop's opening hours. */
export class MyEstablishmentDayHoursDto {
  @ApiPropertyOptional({ type: String, example: '08:00' })
  open?: string;

  @ApiPropertyOptional({ type: String, example: '19:00' })
  close?: string;

  @ApiProperty({ type: Boolean })
  closed!: boolean;
}

/** The shop's opening hours, by weekday; a day never set is left out. */
export class MyEstablishmentBusinessHoursDto {
  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  monday?: MyEstablishmentDayHoursDto;

  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  tuesday?: MyEstablishmentDayHoursDto;

  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  wednesday?: MyEstablishmentDayHoursDto;

  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  thursday?: MyEstablishmentDayHoursDto;

  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  friday?: MyEstablishmentDayHoursDto;

  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  saturday?: MyEstablishmentDayHoursDto;

  @ApiPropertyOptional({ type: () => MyEstablishmentDayHoursDto })
  sunday?: MyEstablishmentDayHoursDto;
}

/** What the dashboard shows of one uploaded legal document. */
export class MyEstablishmentDocumentDto {
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  uploadedAt?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'An administrator verified it.' })
  verified?: boolean;
}

/**
 * The shop's legal documents: for each one uploaded, its object path in the
 * private bucket (never a URL: read it through
 * GET /establishments/{id}/documents/{documentType}/url) and what the
 * dashboard shows of it. A document never uploaded is left out.
 */
export class MyEstablishmentLegalDocumentsDto {
  @ApiPropertyOptional({ type: String })
  businessLicenseUrl?: string;

  @ApiPropertyOptional({ type: () => MyEstablishmentDocumentDto })
  businessLicenseMetadata?: MyEstablishmentDocumentDto;

  @ApiPropertyOptional({ type: String })
  foodSafetyLicenseUrl?: string;

  @ApiPropertyOptional({ type: () => MyEstablishmentDocumentDto })
  foodSafetyLicenseMetadata?: MyEstablishmentDocumentDto;

  @ApiPropertyOptional({ type: String })
  insuranceDocumentUrl?: string;

  @ApiPropertyOptional({ type: () => MyEstablishmentDocumentDto })
  insuranceDocumentMetadata?: MyEstablishmentDocumentDto;

  @ApiPropertyOptional({ type: String })
  taxCertificateUrl?: string;

  @ApiPropertyOptional({ type: () => MyEstablishmentDocumentDto })
  taxCertificateMetadata?: MyEstablishmentDocumentDto;

  @ApiPropertyOptional({ type: String })
  ownerIdDocumentUrl?: string;

  @ApiPropertyOptional({ type: () => MyEstablishmentDocumentDto })
  ownerIdDocumentMetadata?: MyEstablishmentDocumentDto;
}

/**
 * One of the caller's shops (`GET /establishments/my-establishment`), as its
 * dashboard reads it (`toMyEstablishment`): exactly these fields, never the
 * stored document. An optional field the shop never set is left out; a
 * counter or a flag never set reads its default.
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

  @ApiPropertyOptional({ type: String })
  description?: string;

  @ApiPropertyOptional({ type: String, enum: EstablishmentType })
  type?: EstablishmentType;

  @ApiPropertyOptional({ type: () => MyEstablishmentAddressDto })
  address?: MyEstablishmentAddressDto;

  @ApiPropertyOptional({ type: String, example: '+21671000000' })
  phoneNumber?: string;

  @ApiPropertyOptional({ type: String })
  email?: string;

  @ApiPropertyOptional({ type: String })
  website?: string;

  @ApiProperty({ type: [String], description: 'Storage paths of the shop’s photos.' })
  images!: string[];

  @ApiProperty({ type: [String] })
  cuisineTypes!: string[];

  @ApiPropertyOptional({ type: () => MyEstablishmentBusinessHoursDto })
  businessHours?: MyEstablishmentBusinessHoursDto;

  @ApiProperty({ type: Boolean })
  acceptsReservations!: boolean;

  @ApiProperty({ type: Boolean, description: 'An administrator verified the shop.' })
  isVerified!: boolean;

  @ApiProperty({ type: Number, minimum: 0, maximum: 5 })
  averageRating!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  totalReviews!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  completedOrders!: number;

  @ApiPropertyOptional({ type: String, description: 'Why an administrator refused the shop.' })
  rejectionReason?: string;

  @ApiPropertyOptional({ type: () => MyEstablishmentLegalDocumentsDto })
  legalDocuments?: MyEstablishmentLegalDocumentsDto;

  @ApiProperty({ type: String, enum: ['trial', 'paid', 'suspended'] })
  subscriptionStatus!: 'trial' | 'paid' | 'suspended';

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  trialEndsAt?: string;

  @ApiPropertyOptional({ type: String, enum: ['standard', 'pro'] })
  subscriptionTier?: 'standard' | 'pro';

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  subscriptionExpiresAt?: string;

  @ApiPropertyOptional({
    type: String,
    example: 'boulangerie-el-menzah-ariana',
    description:
      "The address of the shop's public page, `/m/{publicSlug}` (served by GET /public/merchants/{slug}). Sent only while that page shows: an ACTIVE shop (a lapsed subscription included) or one suspended for its subscription. Left out for a shop that is pending, rejected, closed, deleted or suspended for cause, and for one not yet given an address (it gets one when first approved).",
  })
  publicSlug?: string;
}
