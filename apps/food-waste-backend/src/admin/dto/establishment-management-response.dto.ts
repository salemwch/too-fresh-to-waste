import {
  ESTABLISHMENT_LOCATION_SOURCES,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentLocationSource,
} from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { nullableObject } from '../../common/dto/nullable-object';
import type {
  IEstablishmentOwner,
  ITodayPublishingStop,
} from '../../common/interfaces/establishment.interface';

/**
 * The admin establishment routes' answers, documented so the admin website
 * reads generated types (`ApiSchemas`) instead of mirroring them by hand. Each
 * class describes what `EstablishmentMapper` builds from the stored document.
 */

export class AdminEstablishmentCoordinatesDto {
  @ApiProperty({ type: Number, description: '0 when none is stored.' })
  latitude!: number;

  @ApiProperty({ type: Number, description: '0 when none is stored.' })
  longitude!: number;
}

export class AdminEstablishmentAddressDto {
  @ApiProperty({ type: String })
  street!: string;

  @ApiProperty({ type: String })
  city!: string;

  @ApiProperty({ type: String })
  postalCode!: string;

  @ApiProperty({ type: String })
  country!: string;

  @ApiProperty({ type: () => AdminEstablishmentCoordinatesDto })
  coordinates!: AdminEstablishmentCoordinatesDto;
}

export class AdminEstablishmentResponseDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  name!: string;

  @ApiProperty({ type: String })
  description!: string;

  @ApiProperty({ type: String, description: "The establishment's contact email." })
  email!: string;

  @ApiProperty({ type: String, description: "The establishment's phone number." })
  phone!: string;

  @ApiProperty({ enum: EstablishmentType, enumName: 'EstablishmentType' })
  type!: EstablishmentType;

  @ApiProperty({ enum: EstablishmentStatus, enumName: 'EstablishmentStatus' })
  status!: EstablishmentStatus;

  @ApiProperty({
    enum: ESTABLISHMENT_LOCATION_SOURCES,
    description: '`manual`: entered by hand at sign-up, no Google place.',
  })
  locationSource!: EstablishmentLocationSource;

  @ApiProperty({ type: () => AdminEstablishmentAddressDto })
  address!: AdminEstablishmentAddressDto;

  @ApiProperty({ type: Boolean })
  isVerified!: boolean;

  @ApiPropertyOptional({ type: Date })
  verifiedAt?: Date;

  @ApiProperty({ type: Number, description: '0 with no review.' })
  averageRating!: number;

  @ApiProperty({ type: Number })
  totalReviews!: number;

  @ApiProperty({ type: String })
  ownerId!: string;

  @ApiProperty(
    nullableObject(
      {
        id: { type: 'string' },
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        email: { type: 'string' },
      },
      "The owner's account, sent by the reads that look it up (search, pending approvals, detail). Null on an action's answer and when the account is gone.",
    ),
  )
  owner!: IEstablishmentOwner | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: Date, description: 'Sent by the search and the detail.' })
  lastOrderAt?: Date;

  @ApiPropertyOptional({ type: Date, description: 'Sent by the search and the detail.' })
  lastOfferCreatedAt?: Date;

  @ApiPropertyOptional({ type: Date, description: 'Sent by the search and the detail.' })
  ownerLastLoginAt?: Date;

  @ApiPropertyOptional({
    type: Date,
    description: 'The latest of the three above. Sent by the search and the detail.',
  })
  lastActivityAt?: Date;

  @ApiProperty({ enum: ['trial', 'paid', 'suspended'] })
  subscriptionStatus!: 'trial' | 'paid' | 'suspended';

  @ApiPropertyOptional({ type: Date })
  trialEndsAt?: Date;

  @ApiPropertyOptional({ enum: ['monthly', 'yearly'] })
  subscriptionCycle?: 'monthly' | 'yearly';

  @ApiPropertyOptional({ enum: ['standard', 'pro'] })
  subscriptionTier?: 'standard' | 'pro';

  @ApiPropertyOptional({ type: Date })
  subscriptionExpiresAt?: Date;
}

/** `GET /admin/establishments/:id`. */
export class AdminEstablishmentDetailResponseDto extends AdminEstablishmentResponseDto {
  @ApiProperty(
    nullableObject(
      {
        at: { type: 'string', format: 'date-time' },
        cancelledOfferId: { type: 'string' },
        cancelledOfferTitle: {
          type: 'string',
          nullable: true,
          description: 'Null when the offer is gone.',
        },
        stoppedByEmail: {
          type: 'string',
          nullable: true,
          description: "Null when the administrator's account is gone.",
        },
      },
      "Today's stop of the shop's publications: an administrator cancelled one of its offers today, so it puts nothing more on sale until tomorrow, unless an administrator lifts it (DELETE /admin/establishments/{establishmentId}/publishing-stop). Null when nothing stops it today (a stop from an earlier day has ended).",
    ),
  )
  publishingStop!: ITodayPublishingStop | null;
}

/** `GET /admin/establishments/search`. */
export class AdminEstablishmentListResponseDto {
  @ApiProperty({ type: () => [AdminEstablishmentResponseDto] })
  establishments!: AdminEstablishmentResponseDto[];

  @ApiProperty({ type: Number })
  total!: number;

  @ApiProperty({ type: Number })
  page!: number;

  @ApiProperty({ type: Number })
  limit!: number;

  @ApiProperty({ type: Number })
  totalPages!: number;
}

/** `GET /admin/establishments/overview`. */
export class AdminEstablishmentOverviewResponseDto {
  @ApiProperty({ type: Number })
  total!: number;

  @ApiProperty({ type: Number })
  pending!: number;

  @ApiProperty({ type: Number })
  active!: number;

  @ApiProperty({ type: Number })
  suspended!: number;

  @ApiProperty({ type: Number })
  rejected!: number;

  @ApiProperty({ type: Number, description: 'Active establishments updated in the last 30 days.' })
  activeLastThirtyDays!: number;
}

/** `GET /admin/establishments/:id/stats`: the orders and offers created in the period. */
export class AdminEstablishmentStatsResponseDto {
  @ApiProperty({ type: Number })
  totalOrders!: number;

  @ApiProperty({ type: Number })
  completedOrders!: number;

  @ApiProperty({ type: Number })
  cancelledOrders!: number;

  @ApiProperty({
    type: Number,
    description: 'Completed orders out of all, in percent (0 to 100, two decimals).',
  })
  completionRate!: number;

  @ApiProperty({ type: Number, description: 'TND.' })
  totalRevenue!: number;

  @ApiProperty({ type: Number, description: 'TND.' })
  averageOrderValue!: number;

  @ApiProperty({ type: Number })
  totalOffers!: number;

  @ApiProperty({ type: Number })
  activeOffers!: number;

  @ApiProperty({ type: Number })
  soldOutOffers!: number;

  @ApiProperty({ type: Number })
  expiredOffers!: number;

  @ApiProperty({ type: Date })
  periodStart!: Date;

  @ApiProperty({ type: Date })
  periodEnd!: Date;
}
