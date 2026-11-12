import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { OrderStatus } from '../../orders/schemas/order.schema';
import {
  DRIVER_REPORT_ADMIN_NOTE_MAX,
  DRIVER_REPORT_KINDS,
  DRIVER_REPORT_NOTE_MAX,
  DRIVER_REPORT_REASONS,
  DRIVER_REPORT_REVIEW_STATUSES,
  MAX_DRIVER_REPORTS_PER_ORDER,
  type DriverReportKind,
  type DriverReportReason,
  type DriverReportReviewStatus,
} from '../constants/driver-report.constants';
import { DELIVERY_FAILURE_REASONS } from '../dto/driver-cash.dto';
import { GeoPoint, GeoPointSchema } from './geo-point';

/** A row's reason: a report's, or the failed delivery's (`DELIVERY_FAILURE_REASONS`). */
export const DRIVER_REPORT_ROW_REASONS = [
  ...new Set([...DRIVER_REPORT_REASONS, ...DELIVERY_FAILURE_REASONS]),
] as const;
export type DriverReportRowReason = DriverReportReason | (typeof DELIVERY_FAILURE_REASONS)[number];

/**
 * Something a driver reported on a delivery, with where he was. Not
 * `OrderIssue`, which is the customer-to-store case flow. Location is personal
 * data: shown to admins only (`DriverReportsAdminController`).
 *
 * Distances are computed on the server from the order's customer pin and
 * store position at write time; null when the order holds no such point.
 * Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (T4).
 */
@Schema({ timestamps: true, collection: 'driver_reports' })
export class DriverReport {
  @Prop({ type: Types.ObjectId, ref: 'Order', required: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  driverId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Establishment', required: true })
  establishmentId!: Types.ObjectId;

  @Prop({ type: String, enum: DRIVER_REPORT_KINDS, required: true })
  kind!: DriverReportKind;

  /**
   * The id the driver app gave this report (UUID v4), so a retried request is
   * the same report. REPORT rows only; a FAILURE row has none (`fail` is
   * idempotent through the order's status).
   */
  @Prop({ type: String, default: undefined })
  clientReportId?: string;

  /**
   * This report's place in the driver's cap on the order, 1 to
   * MAX_DRIVER_REPORTS_PER_ORDER. Unique per order and driver
   * (`uniq_driver_reports_slot`), so two reports racing for the last place
   * cannot both take it. REPORT rows only; FAILURE rows and rows written before
   * the cap was numbered carry none.
   */
  @Prop({ type: Number, min: 1, max: MAX_DRIVER_REPORTS_PER_ORDER, default: undefined })
  slot?: number;

  @Prop({ type: String, enum: DRIVER_REPORT_ROW_REASONS, required: true })
  reason!: DriverReportRowReason;

  @Prop({ type: String, maxlength: DRIVER_REPORT_NOTE_MAX, default: null })
  note!: string | null;

  /** Null only on a FAILURE from an app that sends no position. */
  @Prop({ type: GeoPointSchema, default: null })
  position!: GeoPoint | null;

  @Prop({ type: Number, min: 0, default: null })
  accuracyMeters!: number | null;

  @Prop({ type: Number, min: 0, default: null })
  distanceToCustomerMeters!: number | null;

  @Prop({ type: Number, min: 0, default: null })
  distanceToStoreMeters!: number | null;

  @Prop({ type: String, enum: Object.values(OrderStatus), required: true })
  orderStatusAtReport!: OrderStatus;

  @Prop({ type: String, enum: DRIVER_REPORT_REVIEW_STATUSES, default: 'OPEN' })
  reviewStatus!: DriverReportReviewStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  reviewedBy!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  reviewedAt!: Date | null;

  @Prop({ type: String, maxlength: DRIVER_REPORT_ADMIN_NOTE_MAX, default: null })
  adminNote!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export type DriverReportDocument = HydratedDocument<DriverReport>;
export const DriverReportSchema = SchemaFactory.createForClass(DriverReport);

/** The admin list, newest first. */
DriverReportSchema.index({ createdAt: -1 }, { name: 'idx_driver_reports_recent' });
/** One order's reports (detail, the per-driver cap). */
DriverReportSchema.index({ orderId: 1, createdAt: -1 }, { name: 'idx_driver_reports_order' });
/**
 * One report per id the driver app sent: a retry, or two copies racing, is the
 * report already stored (`DriverReportsService.create`). Partial: FAILURE rows
 * and rows written before the id existed carry none, and are not one null each.
 */
DriverReportSchema.index(
  { driverId: 1, clientReportId: 1 },
  {
    name: 'uniq_driver_reports_client_id',
    unique: true,
    partialFilterExpression: { clientReportId: { $type: 'string' } },
  },
);
/**
 * The cap as a constraint, not a count: one row per place, so no more than
 * MAX_DRIVER_REPORTS_PER_ORDER reports per order and driver however many
 * arrive at once (`DriverReportsService.create`). Partial for the same reason
 * as the id index.
 */
DriverReportSchema.index(
  { orderId: 1, driverId: 1, slot: 1 },
  {
    name: 'uniq_driver_reports_slot',
    unique: true,
    partialFilterExpression: { slot: { $type: 'number' } },
  },
);
/** The admin list filtered to what is still open. */
DriverReportSchema.index({ reviewStatus: 1, createdAt: -1 }, { name: 'idx_driver_reports_review' });
