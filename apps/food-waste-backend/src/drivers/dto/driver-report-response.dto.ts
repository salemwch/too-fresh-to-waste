import { ApiProperty, type ApiPropertyOptions } from '@nestjs/swagger';

import { OrderStatus } from '@foodwaste/shared';

import type { LatLng } from '../../common/utils/geo.util';
import {
  DRIVER_REPORT_KINDS,
  DRIVER_REPORT_REVIEW_STATUSES,
  type DriverReportKind,
  type DriverReportReviewStatus,
} from '../constants/driver-report.constants';
import { DELIVERY_FAILURE_REASONS, DELIVERY_RECOVERIES } from './driver-cash.dto';
import {
  DRIVER_REPORT_ROW_REASONS,
  type DriverReportRowReason,
} from '../schemas/driver-report.schema';

/**
 * What the report routes answer. Positions are `{ lat, lng }` here, never the
 * stored GeoJSON `[lng, lat]`, so no client reads the pair backwards. Every
 * absent value is `null`, never a missing key.
 *
 * A nullable nested object is written inline (`nullableObject`), not as a
 * `$ref`: OpenAPI 3.0 has no nullable reference, and `{ nullable, allOf }`
 * without a `type` is refused by the contract check
 * (`test/helpers/api-contract.ts`, Ajv strict).
 */

const ORDER_STATUSES = Object.values(OrderStatus);

type InlineProperty = {
  type: 'string' | 'number';
  nullable?: true;
  format?: string;
  enum?: readonly string[];
};

/** A nullable object of plain fields, every field present, the key itself always sent. */
const nullableObject = (
  properties: Record<string, InlineProperty>,
  description?: string,
): ApiPropertyOptions =>
  ({
    type: 'object',
    nullable: true,
    properties,
    required: Object.keys(properties),
    // The property itself is always present (null or an object).
    selfRequired: true,
    ...(description ? { description } : {}),
  }) as ApiPropertyOptions;

const LAT_LNG: Record<string, InlineProperty> = {
  lat: { type: 'number' },
  lng: { type: 'number' },
};
const DATE_TIME: InlineProperty = { type: 'string', format: 'date-time' };

/** One stored report (or FAILURE row), as the driver and the admin read it. */
export class DriverReportDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  orderId!: string;

  @ApiProperty({ type: String })
  driverId!: string;

  @ApiProperty({ type: String })
  establishmentId!: string;

  @ApiProperty({ enum: DRIVER_REPORT_KINDS, enumName: 'DriverReportKind' })
  kind!: DriverReportKind;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "The app's id for a REPORT (its retries answer this row); null on a FAILURE row.",
  })
  clientReportId!: string | null;

  @ApiProperty({
    enum: DRIVER_REPORT_ROW_REASONS,
    enumName: 'DriverReportRowReason',
    description: "A report's reason, or on a FAILURE row the failed delivery's reason.",
  })
  reason!: DriverReportRowReason;

  @ApiProperty({ type: String, nullable: true })
  note!: string | null;

  @ApiProperty(
    nullableObject(LAT_LNG, 'Null only on a FAILURE row from an app that sent no position.'),
  )
  position!: LatLng | null;

  @ApiProperty({ type: Number, nullable: true })
  accuracyMeters!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: "Whole metres from the customer's checkout pin; null when the order has none.",
  })
  distanceToCustomerMeters!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Whole metres from the store; null when the order has no store position.',
  })
  distanceToStoreMeters!: number | null;

  @ApiProperty({ enum: ORDER_STATUSES, enumName: 'OrderStatus' })
  orderStatusAtReport!: OrderStatus;

  @ApiProperty({ enum: DRIVER_REPORT_REVIEW_STATUSES, enumName: 'DriverReportReviewStatus' })
  reviewStatus!: DriverReportReviewStatus;

  @ApiProperty({ type: String, nullable: true })
  reviewedBy!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  reviewedAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  adminNote!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

/** A row of the admin list: the report with its order, driver and store named. */
export class DriverReportListItemDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  orderId!: string;

  @ApiProperty({ type: String, nullable: true })
  orderNumber!: string | null;

  @ApiProperty({ type: String })
  driverId!: string;

  @ApiProperty({ type: String, nullable: true })
  driverName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  storeName!: string | null;

  @ApiProperty({ enum: DRIVER_REPORT_KINDS, enumName: 'DriverReportKind' })
  kind!: DriverReportKind;

  @ApiProperty({ enum: DRIVER_REPORT_ROW_REASONS, enumName: 'DriverReportRowReason' })
  reason!: DriverReportRowReason;

  @ApiProperty({ type: Number, nullable: true })
  distanceToCustomerMeters!: number | null;

  @ApiProperty({ enum: ORDER_STATUSES, enumName: 'OrderStatus' })
  orderStatusAtReport!: OrderStatus;

  @ApiProperty({ enum: DRIVER_REPORT_REVIEW_STATUSES, enumName: 'DriverReportReviewStatus' })
  reviewStatus!: DriverReportReviewStatus;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export interface DriverReportDeliveryFailure {
  reason: (typeof DELIVERY_FAILURE_REASONS)[number];
  faultParty: 'CUSTOMER' | 'MERCHANT' | 'DRIVER';
  recovery: (typeof DELIVERY_RECOVERIES)[number];
  notes: string | null;
  recordedAt: string;
}

export interface DriverReportInstruction {
  payMerchant: number;
  collectFromCustomer: number;
  driverKeeps: number;
  frozenAt: string;
}

export class DriverReportOrderDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String })
  orderNumber!: string;

  @ApiProperty({ enum: ORDER_STATUSES, enumName: 'OrderStatus' })
  status!: OrderStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  createdAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  driverAssignedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  driverPickedUpAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deliveredAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  cancelledAt!: string | null;

  @ApiProperty(
    nullableObject(
      {
        reason: { type: 'string', enum: DELIVERY_FAILURE_REASONS },
        faultParty: { type: 'string', enum: ['CUSTOMER', 'MERCHANT', 'DRIVER'] },
        recovery: { type: 'string', enum: DELIVERY_RECOVERIES },
        notes: { type: 'string', nullable: true },
        recordedAt: DATE_TIME,
      },
      'Why the delivery failed; null unless it did.',
    ),
  )
  deliveryFailure!: DriverReportDeliveryFailure | null;

  @ApiProperty(
    nullableObject(
      {
        payMerchant: { type: 'number' },
        collectFromCustomer: { type: 'number' },
        driverKeeps: { type: 'number' },
        frozenAt: DATE_TIME,
      },
      'The money figures frozen at pickup; null before it.',
    ),
  )
  driverInstruction!: DriverReportInstruction | null;
}

export class DriverReportDriverDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  phone!: string | null;
}

export class DriverReportCustomerDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  firstName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  phone!: string | null;
}

export interface DriverReportAddress {
  street: string | null;
  city: string | null;
  postalCode: string | null;
  country: string | null;
}

/** The store as the order recorded it (address and position at order time). */
export class DriverReportStoreDto {
  @ApiProperty({ type: String })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty(
    nullableObject({
      street: { type: 'string', nullable: true },
      city: { type: 'string', nullable: true },
      postalCode: { type: 'string', nullable: true },
      country: { type: 'string', nullable: true },
    }),
  )
  address!: DriverReportAddress | null;

  @ApiProperty(nullableObject(LAT_LNG))
  position!: LatLng | null;
}

export class DriverTrailPointDto {
  @ApiProperty({ type: Number })
  lat!: number;

  @ApiProperty({ type: Number })
  lng!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  at!: string;
}

/** `GET /admin/driver-reports/:id`: everything the review map and the call need. */
export class DriverReportDetailDto {
  @ApiProperty({ type: () => DriverReportDto })
  report!: DriverReportDto;

  @ApiProperty({ type: () => DriverReportOrderDto })
  order!: DriverReportOrderDto;

  @ApiProperty({ type: () => DriverReportDriverDto })
  driver!: DriverReportDriverDto;

  @ApiProperty({ type: () => DriverReportCustomerDto })
  customer!: DriverReportCustomerDto;

  @ApiProperty({ type: () => DriverReportStoreDto })
  store!: DriverReportStoreDto;

  @ApiProperty(nullableObject(LAT_LNG, "The customer's checkout pin; null when none was stored."))
  customerPin!: LatLng | null;

  @ApiProperty({
    type: () => DriverTrailPointDto,
    isArray: true,
    description:
      "The reporting driver's route on this order, oldest first: his latest 1000 points at most. " +
      "Another driver's points on the order (before a reassignment) are never included.",
  })
  trail!: DriverTrailPointDto[];

  @ApiProperty({
    type: Boolean,
    description: 'True when the driver has more points on this order than were sent.',
  })
  trailTruncated!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'True when the report is older than the trail retention (90 days): an empty trail means ' +
      'expired, not that the app sent no position.',
  })
  trailExpired!: boolean;

  @ApiProperty({
    type: () => DriverReportDto,
    isArray: true,
    description: 'The other reports and failure on the same order, newest first.',
  })
  otherReports!: DriverReportDto[];
}
