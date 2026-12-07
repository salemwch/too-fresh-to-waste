import {
  ESTABLISHMENT_SUSPENSION_KINDS,
  SUSPENSION_OPEN_ORDER_CHOICES,
  type EstablishmentSuspensionKind,
  type SuspensionOpenOrderChoice,
} from '@foodwaste/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsString,
  MaxLength,
  IsBoolean,
  IsDate,
  IsDateString,
  IsInt,
  IsIn,
  Min,
  Max,
} from 'class-validator';

/** The fields the admin shop list can be sorted by; each becomes a `$sort` field name. */
export const ESTABLISHMENT_SORT_KEYS = ['createdAt', 'updatedAt', 'name', 'status'] as const;

export type EstablishmentSortKey = (typeof ESTABLISHMENT_SORT_KEYS)[number];

import {
  EstablishmentStatus,
  EstablishmentType,
} from '../../common/interfaces/establishment.interface';

export class ApproveEstablishmentDto {
  @ApiProperty({
    description: 'Approval decision',
    example: true,
  })
  @IsNotEmpty()
  @IsBoolean()
  approved!: boolean;

  @ApiPropertyOptional({
    description: 'Reason for approval or rejection',
    example: 'All documents verified and business license is valid',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    description: 'Internal admin notes',
    example: 'Verified SIRET number with INSEE database',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNotes?: string;

  @ApiPropertyOptional({
    description: 'Send notification to establishment owner',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  sendNotification?: boolean = true;
}

export class UpdateEstablishmentStatusDto {
  @ApiProperty({
    enum: EstablishmentStatus,
    description: 'New establishment status',
    example: EstablishmentStatus.SUSPENDED,
  })
  @IsNotEmpty()
  @IsEnum(EstablishmentStatus)
  status!: EstablishmentStatus;

  @ApiProperty({
    description: 'Reason for status change',
    example: 'Multiple customer complaints about food quality',
    maxLength: 500,
  })
  @IsNotEmpty()
  @IsString()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    description: 'Internal admin notes',
    example: 'Requires re-inspection before reactivation',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNotes?: string;

  @ApiPropertyOptional({
    description: 'Send notification to establishment owner',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  sendNotification?: boolean = true;

  @ApiPropertyOptional({
    description: 'Automatic reactivation date (for temporary suspensions)',
    example: '2024-12-31T23:59:59.999Z',
  })
  @IsOptional()
  // JSON carries a string; without the transform the service received a
  // string and failed on reactivationDate.getTime(), after the suspension had
  // already been saved.
  @Type(() => Date)
  @IsDate()
  reactivationDate?: Date;

  @ApiPropertyOptional({
    description:
      'What a suspension is for (SUSPENDED only; default administrative). A safety suspension always cancels the open orders.',
    enum: ESTABLISHMENT_SUSPENSION_KINDS,
    enumName: 'EstablishmentSuspensionKind',
  })
  @IsOptional()
  @IsIn(ESTABLISHMENT_SUSPENSION_KINDS)
  suspensionKind?: EstablishmentSuspensionKind;

  @ApiPropertyOptional({
    description:
      'What a suspension does with the open orders (SUSPENDED only; default cancel): cancel them, refunded and the customers told, or keep them for the store to finish.',
    enum: SUSPENSION_OPEN_ORDER_CHOICES,
    enumName: 'SuspensionOpenOrderChoice',
  })
  @IsOptional()
  @IsIn(SUSPENSION_OPEN_ORDER_CHOICES)
  openOrders?: SuspensionOpenOrderChoice;
}

export class EstablishmentSearchDto {
  @ApiPropertyOptional({
    description: 'Search term for name or description',
    example: 'Pizza Restaurant',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    enum: EstablishmentStatus,
    description: 'Filter by establishment status',
    example: EstablishmentStatus.PENDING,
  })
  @IsOptional()
  @IsEnum(EstablishmentStatus)
  status?: EstablishmentStatus;

  @ApiPropertyOptional({
    enum: EstablishmentType,
    description: 'Filter by establishment type',
    example: EstablishmentType.RESTAURANT,
  })
  @IsOptional()
  @IsEnum(EstablishmentType)
  type?: EstablishmentType;

  @ApiPropertyOptional({
    description: 'Filter by city',
    example: 'Paris',
  })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({
    description: 'Filter by verification status',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  isVerified?: boolean;

  @ApiPropertyOptional({
    description: 'Filter by active status',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    description: 'Sort field',
    enum: ESTABLISHMENT_SORT_KEYS,
    default: 'createdAt',
  })
  @IsOptional()
  @IsIn(ESTABLISHMENT_SORT_KEYS)
  sortBy?: EstablishmentSortKey = 'createdAt';

  @ApiPropertyOptional({
    description: 'Sort order',
    example: 'desc',
  })
  @IsOptional()
  @IsEnum(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';

  @ApiPropertyOptional({
    description: 'Page number',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Items per page',
    example: 20,
  })
  @IsOptional()
  @Type(() => Number)
  limit?: number = 20;
}

export class ExtendTrialDto {
  @ApiPropertyOptional({
    description: 'New trial end date (ISO string). If omitted, extendByDays must be provided.',
    example: '2026-06-11T23:59:59.999Z',
  })
  @IsOptional()
  @IsDateString()
  trialEndsAt?: string;

  @ApiPropertyOptional({
    description: 'Shortcut: extend the current trial by N days. Ignored if trialEndsAt is set.',
    example: 30,
    minimum: 1,
    maximum: 365,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  extendByDays?: number;

  @ApiPropertyOptional({
    description: 'Internal admin notes for audit log',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNotes?: string;

  @ApiPropertyOptional({
    description: 'Send notification to merchant owner',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  sendNotification?: boolean = true;
}

export class MarkAsPaidDto {
  @ApiPropertyOptional({
    description:
      'Billing period being granted. Monthly is 30 days, yearly is 365. ' +
      'Defaults to monthly — the shorter grant, so an omitted value cannot ' +
      'hand out a free year.',
    enum: ['monthly', 'yearly'],
    example: 'monthly',
  })
  @IsOptional()
  @IsIn(['monthly', 'yearly'])
  cycle?: 'monthly' | 'yearly';

  @ApiPropertyOptional({
    description: 'Subscription tier being granted. Defaults to standard.',
    enum: ['standard', 'pro'],
    example: 'standard',
  })
  @IsOptional()
  @IsIn(['standard', 'pro'])
  tier?: 'standard' | 'pro';

  @ApiPropertyOptional({
    description: 'Internal admin notes for audit log',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNotes?: string;

  @ApiPropertyOptional({
    description: 'Send notification to merchant owner',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  sendNotification?: boolean = true;
}

export class EstablishmentStatsDto {
  @ApiPropertyOptional({
    description: 'Start date for statistics (ISO string)',
    example: '2024-01-01T00:00:00.000Z',
  })
  @IsOptional()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'End date for statistics (ISO string)',
    example: '2024-12-31T23:59:59.999Z',
  })
  @IsOptional()
  endDate?: string;

  @ApiPropertyOptional({
    description: 'Include detailed breakdown',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  includeDetails?: boolean = false;
}

/** The answer of `DELETE /admin/establishments/:establishmentId/publishing-stop`. */
export class PublishingStopLiftDto {
  @ApiProperty({
    description:
      'True when an administrator’s cancel had stopped the shop’s publications today and the shop may publish again now; false when nothing stopped it today (nothing is changed or recorded).',
    example: true,
  })
  lifted!: boolean;
}
