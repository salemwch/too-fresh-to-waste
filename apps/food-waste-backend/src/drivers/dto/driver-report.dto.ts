import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { SanitizeText } from '../../common/decorators/sanitize.decorator';
import {
  DRIVER_REPORT_ADMIN_NOTE_MAX,
  DRIVER_REPORT_KINDS,
  DRIVER_REPORT_NOTE_MAX,
  DRIVER_REPORT_REASONS,
  DRIVER_REPORT_REVIEW_STATUSES,
  MAX_ACCURACY_METERS,
  type DriverReportKind,
  type DriverReportReason,
  type DriverReportReviewStatus,
} from '../constants/driver-report.constants';
import { LATITUDE, LONGITUDE } from '../../common/constants/coordinates.constant';

/** `POST /drivers/orders/:id/reports`. The position is required: a report says where the driver was. */
export class CreateDriverReportDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    description:
      'A UUID v4 the app makes once per report and sends again on every retry: a repeat ' +
      'answers 201 with the report already stored, unchanged, and never counts twice.',
  })
  @IsUUID('4')
  clientReportId!: string;

  @ApiProperty({ enum: DRIVER_REPORT_REASONS, enumName: 'DriverReportReason' })
  @IsIn(DRIVER_REPORT_REASONS)
  reason!: DriverReportReason;

  @ApiPropertyOptional({
    type: String,
    maxLength: DRIVER_REPORT_NOTE_MAX,
    description: 'Required (not blank) when the reason is OTHER. Omit it rather than send "".',
  })
  @ValidateIf((dto: CreateDriverReportDto) => dto.reason === 'OTHER' || dto.note !== undefined)
  @SanitizeText()
  @IsString()
  @IsNotEmpty()
  @MaxLength(DRIVER_REPORT_NOTE_MAX)
  note?: string;

  @ApiProperty({ type: Number, minimum: LATITUDE.min, maximum: LATITUDE.max })
  @Type(() => Number)
  @IsLatitude()
  lat!: number;

  @ApiProperty({ type: Number, minimum: LONGITUDE.min, maximum: LONGITUDE.max })
  @Type(() => Number)
  @IsLongitude()
  lng!: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: MAX_ACCURACY_METERS })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_ACCURACY_METERS)
  accuracyMeters?: number;
}

/** `GET /admin/driver-reports`. */
export class DriverReportListQueryDto {
  @ApiPropertyOptional({
    enum: DRIVER_REPORT_REVIEW_STATUSES,
    enumName: 'DriverReportReviewStatus',
  })
  @IsOptional()
  @IsIn(DRIVER_REPORT_REVIEW_STATUSES)
  reviewStatus?: DriverReportReviewStatus;

  @ApiPropertyOptional({ enum: DRIVER_REPORT_KINDS, enumName: 'DriverReportKind' })
  @IsOptional()
  @IsIn(DRIVER_REPORT_KINDS)
  kind?: DriverReportKind;

  @ApiPropertyOptional({ type: Number, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

/** `PATCH /admin/driver-reports/:id`. A report is only ever marked reviewed. */
export class ReviewDriverReportDto {
  @ApiProperty({ enum: ['REVIEWED'], enumName: 'DriverReportReviewAction' })
  @IsIn(['REVIEWED'])
  reviewStatus!: 'REVIEWED';

  @ApiPropertyOptional({ type: String, maxLength: DRIVER_REPORT_ADMIN_NOTE_MAX })
  @IsOptional()
  @SanitizeText()
  @IsString()
  @MaxLength(DRIVER_REPORT_ADMIN_NOTE_MAX)
  adminNote?: string;
}
