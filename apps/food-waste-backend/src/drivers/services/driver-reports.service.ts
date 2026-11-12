import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import { OrderStatus } from '@foodwaste/shared';

import { appError } from '../../common/errors';
import { isDuplicateKeyError } from '../../common/utils/mongo.utils';
import type { LatLng } from '../../common/utils/geo.util';
import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  MAX_DRIVER_REPORTS_PER_ORDER,
  type DriverReportKind,
  type DriverReportReason,
  type DriverReportReviewStatus,
} from '../constants/driver-report.constants';
import type {
  DriverReportDetailDto,
  DriverReportDto,
  DriverReportListItemDto,
  DriverReportOrderDto,
} from '../dto/driver-report-response.dto';
import {
  DriverReport,
  DriverReportDocument,
  type DriverReportRowReason,
} from '../schemas/driver-report.schema';
import {
  customerPinOf,
  distanceMeters,
  fromGeoPoint,
  storePointOf,
  toGeoPoint,
  type OrderPoints,
} from '../utils/driver-location.util';
import { DRIVER_TRAIL_RETENTION_SECONDS } from '../schemas/driver-trail-point.schema';
import { DriverTrailService } from './driver-trail.service';

import type { DeliveryFailureReason } from './driver-cash.service';

/** The statuses a driver may report in: from accept to finish. */
const REPORTABLE_STATUSES: readonly OrderStatus[] = [
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
];

/** A position as the driver app sends it. */
export interface ReportedPosition extends LatLng {
  accuracyMeters?: number;
}

/** The order fields a report row is written from. */
type ReportedOrder = OrderPoints & {
  _id: Types.ObjectId;
  establishmentId: Types.ObjectId;
  status: OrderStatus;
};

type StoredReport = DriverReport & { _id: Types.ObjectId };

const iso = (value: Date | null | undefined): string | null =>
  value instanceof Date ? value.toISOString() : null;

/** "First Last", either half alone, or null; `join` writes a missing half as "". */
const fullName = (user: { firstName?: string; lastName?: string } | undefined): string | null => {
  const name = [user?.firstName, user?.lastName].join(' ').trim();
  return name === '' ? null : name;
};

/**
 * Driver reports: a problem on a delivery that does not end it (`REPORT`), and
 * the row a failed delivery writes in its own transaction (`FAILURE`). Each
 * keeps the driver's position and the server-computed distances to the
 * customer's pin and to the store. Admins list, read and mark them reviewed.
 *
 * Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (T4, T6).
 */
@Injectable()
export class DriverReportsService {
  constructor(
    @InjectModel(DriverReport.name) private readonly reportModel: Model<DriverReportDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly driverTrail: DriverTrailService,
  ) {}

  // ─── Driver ───────────────────────────────────────────────────────────────

  /**
   * A report on this driver's order while he holds it. Never touches the
   * order. Any other order (not his, not held, unknown) is DRIVER_ORDER_NOT_YOURS,
   * as every driver action answers, so a driver learns nothing about an order
   * that is not his.
   *
   * The cap is held by the database, not by the count: each report takes the
   * next numbered place (`slot`), and `uniq_driver_reports_slot` lets only one
   * report into each. A report that loses a place to another counts again and
   * tries the next one, so two reports racing for the 20th give one 20th and
   * one DRIVER_REPORT_LIMIT_REACHED. Each try aims past the place it lost, so
   * the loop ends within MAX_DRIVER_REPORTS_PER_ORDER tries whatever the count
   * says (rows from before the places were numbered count, but hold none).
   *
   * Idempotent per `clientReportId`: a repeat (a retry, or a copy racing this
   * one into the unique index) answers the report already stored, unchanged,
   * whatever the order's status is now, and is never a second row, so it never
   * counts toward the cap twice. The same id on another order is refused
   * (DRIVER_REPORT_ID_REUSED): one id names one report.
   */
  async create(
    orderId: string,
    driverId: string,
    input: { clientReportId: string; reason: DriverReportReason; note?: string } & ReportedPosition,
  ): Promise<DriverReportDto> {
    const driver = new Types.ObjectId(driverId);
    const orderObjectId = new Types.ObjectId(orderId);

    const earlier = await this.existing(driver, input.clientReportId, orderObjectId);
    if (earlier) {
      return earlier;
    }

    const order = await this.orderModel
      .findOne({
        _id: orderObjectId,
        driverId: driver,
        status: { $in: REPORTABLE_STATUSES },
      })
      .select('_id establishmentId status deliveryAddress establishmentAddress')
      .lean<ReportedOrder>();
    if (!order) {
      throw new NotFoundException(appError('DRIVER_ORDER_NOT_YOURS'));
    }

    let lostSlot = 0;
    for (;;) {
      const filed = await this.reportModel.countDocuments({
        orderId: order._id,
        driverId: driver,
        kind: 'REPORT',
      });
      const slot = Math.max(filed, lostSlot) + 1;
      if (slot > MAX_DRIVER_REPORTS_PER_ORDER) {
        throw new ConflictException(appError('DRIVER_REPORT_LIMIT_REACHED'));
      }

      try {
        const created = await this.reportModel.create({
          ...this.row(order, driver, 'REPORT', input.reason, input.note, input),
          clientReportId: input.clientReportId,
          slot,
        });
        return DriverReportsService.toDto(created.toObject<StoredReport>());
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        // A copy of this report won the race into `uniq_driver_reports_client_id`.
        const winner = await this.existing(driver, input.clientReportId, orderObjectId);
        if (winner) {
          return winner;
        }
        // Another report took this place (`uniq_driver_reports_slot`).
        lostSlot = slot;
      }
    }
  }

  /**
   * The report this driver already stored under this id, or null. On another
   * order it is DRIVER_REPORT_ID_REUSED, never that order's report.
   */
  private async existing(
    driverId: Types.ObjectId,
    clientReportId: string,
    orderId: Types.ObjectId,
  ): Promise<DriverReportDto | null> {
    const row = await this.reportModel.findOne({ driverId, clientReportId }).lean<StoredReport>();
    if (!row) {
      return null;
    }
    if (!row.orderId.equals(orderId)) {
      throw new ConflictException(appError('DRIVER_REPORT_ID_REUSED'));
    }
    return DriverReportsService.toDto(row);
  }

  /**
   * The FAILURE row of a failed delivery, inside `DriverCashService.onFailed`'s
   * transaction: the failure and its row commit together or not at all. The
   * order passed is the one that transaction just cancelled, so its status at
   * the time was OUT_FOR_DELIVERY (the only status `fail` accepts).
   */
  async recordFailure(
    order: ReportedOrder,
    driverId: string,
    input: { reason: DeliveryFailureReason; note?: string; position?: ReportedPosition },
    session: ClientSession,
  ): Promise<void> {
    await this.reportModel.create(
      [
        this.row(
          // Field by field: a Mongoose document does not spread into its fields.
          {
            _id: order._id,
            establishmentId: order.establishmentId,
            status: OrderStatus.OUT_FOR_DELIVERY,
            ...(order.deliveryAddress ? { deliveryAddress: order.deliveryAddress } : {}),
            ...(order.establishmentAddress
              ? { establishmentAddress: order.establishmentAddress }
              : {}),
          },
          new Types.ObjectId(driverId),
          'FAILURE',
          input.reason,
          input.note,
          input.position ?? null,
        ),
      ],
      { session },
    );
  }

  private row(
    order: ReportedOrder,
    driverId: Types.ObjectId,
    kind: DriverReportKind,
    reason: DriverReportRowReason,
    note: string | undefined,
    position: ReportedPosition | null,
  ): Partial<DriverReport> {
    const at = position ? { lat: position.lat, lng: position.lng } : null;
    return {
      orderId: order._id,
      driverId,
      establishmentId: order.establishmentId,
      kind,
      reason,
      // Both DTOs trim the note (SanitizeText): a blank one arrives as "".
      note: note || null,
      position: at ? toGeoPoint(at) : null,
      accuracyMeters: position?.accuracyMeters ?? null,
      distanceToCustomerMeters: distanceMeters(at, customerPinOf(order)),
      distanceToStoreMeters: distanceMeters(at, storePointOf(order)),
      orderStatusAtReport: order.status,
      reviewStatus: 'OPEN',
    };
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  /**
   * Newest first. The order numbers, driver names and store names of the page
   * are read with one `$in` query each, never per row.
   */
  async list(query: {
    reviewStatus?: DriverReportReviewStatus;
    kind?: DriverReportKind;
    page: number;
    limit: number;
  }): Promise<{ data: DriverReportListItemDto[]; total: number; page: number; limit: number }> {
    const filter = {
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
    };
    const [rows, total] = await Promise.all([
      this.reportModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .select(
          'orderId driverId establishmentId kind reason distanceToCustomerMeters orderStatusAtReport reviewStatus createdAt',
        )
        .lean<StoredReport[]>(),
      this.reportModel.countDocuments(filter),
    ]);

    if (rows.length === 0) {
      return { data: [], total, page: query.page, limit: query.limit };
    }

    const unique = (ids: Types.ObjectId[]): Types.ObjectId[] => [
      ...new Map(ids.map(id => [id.toString(), id])).values(),
    ];
    const [orders, drivers, stores] = await Promise.all([
      this.orderModel
        .find({ _id: { $in: unique(rows.map(r => r.orderId)) } })
        .select('orderNumber')
        .lean<Array<{ _id: Types.ObjectId; orderNumber: string }>>(),
      this.userModel
        .find({ _id: { $in: unique(rows.map(r => r.driverId)) } })
        .select('firstName lastName')
        .lean<Array<{ _id: Types.ObjectId; firstName?: string; lastName?: string }>>(),
      this.establishmentModel
        .find({ _id: { $in: unique(rows.map(r => r.establishmentId)) } })
        .select('name')
        .lean<Array<{ _id: Types.ObjectId; name?: string }>>(),
    ]);
    const byId = <T extends { _id: Types.ObjectId }>(docs: T[]): Map<string, T> =>
      new Map(docs.map(doc => [doc._id.toString(), doc]));
    const orderById = byId(orders);
    const driverById = byId(drivers);
    const storeById = byId(stores);

    return {
      data: rows.map(row => ({
        id: row._id.toString(),
        orderId: row.orderId.toString(),
        orderNumber: orderById.get(row.orderId.toString())?.orderNumber ?? null,
        driverId: row.driverId.toString(),
        driverName: fullName(driverById.get(row.driverId.toString())),
        storeName: storeById.get(row.establishmentId.toString())?.name ?? null,
        kind: row.kind,
        reason: row.reason,
        distanceToCustomerMeters: row.distanceToCustomerMeters ?? null,
        orderStatusAtReport: row.orderStatusAtReport,
        reviewStatus: row.reviewStatus,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * The report and everything the review map and the follow-up call need.
   * The trail is the reporting driver's only, his latest points; once the
   * report is older than the trail's retention its points are gone, which
   * `trailExpired` tells apart from a driver whose app sent no heartbeat.
   */
  async detail(reportId: string, now: Date = new Date()): Promise<DriverReportDetailDto> {
    const report = await this.reportModel.findById(reportId).lean<StoredReport>();
    if (!report) {
      throw new NotFoundException(appError('DRIVER_REPORT_NOT_FOUND'));
    }

    const order = await this.orderModel
      .findById(report.orderId)
      .select(
        'orderNumber status customerId createdAt driverAssignedAt driverPickedUpAt deliveredAt cancelledAt deliveryFailure driverInstruction deliveryAddress establishmentAddress',
      )
      .lean<OrderDocument & OrderPoints>();
    if (!order) {
      // Orders are never removed; a report naming a missing one is an integrity failure.
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    const [people, store, trail, others] = await Promise.all([
      this.userModel
        .find({ _id: { $in: [report.driverId, order.customerId] } })
        .select('firstName lastName phoneNumber')
        .lean<
          Array<{
            _id: Types.ObjectId;
            firstName?: string;
            lastName?: string;
            phoneNumber?: string;
          }>
        >(),
      this.establishmentModel
        .findById(report.establishmentId)
        .select('name')
        .lean<{ _id: Types.ObjectId; name?: string }>(),
      this.driverTrail.trailFor(report.orderId, report.driverId),
      this.reportModel
        .find({ orderId: report.orderId, _id: { $ne: report._id } })
        .sort({ createdAt: -1, _id: -1 })
        .lean<StoredReport[]>(),
    ]);
    const driver = people.find(p => p._id.equals(report.driverId));
    const customer = people.find(p => p._id.equals(order.customerId));
    const address = order.establishmentAddress;

    return {
      report: DriverReportsService.toDto(report),
      order: DriverReportsService.orderSummary(order),
      driver: {
        id: report.driverId.toString(),
        name: fullName(driver),
        phone: driver?.phoneNumber ?? null,
      },
      customer: {
        id: order.customerId.toString(),
        firstName: customer?.firstName?.trim() ? customer.firstName : null,
        phone: customer?.phoneNumber ?? null,
      },
      store: {
        id: report.establishmentId.toString(),
        name: store?.name ?? null,
        address: address
          ? {
              street: address.street ?? null,
              city: address.city ?? null,
              postalCode: address.postalCode ?? null,
              country: address.country ?? null,
            }
          : null,
        position: storePointOf(order),
      },
      customerPin: customerPinOf(order),
      trail: trail.points.map(point => ({
        lat: point.lat,
        lng: point.lng,
        at: point.at.toISOString(),
      })),
      trailTruncated: trail.truncated,
      trailExpired:
        now.getTime() - report.createdAt.getTime() > DRIVER_TRAIL_RETENTION_SECONDS * 1000,
      otherReports: others.map(other => DriverReportsService.toDto(other)),
    };
  }

  /**
   * Marks an OPEN report reviewed, by this admin, now. Never touches the order.
   *
   * Once: the claim filters on `reviewStatus: 'OPEN'`, so a second review (a
   * repeat, or another admin racing this one) never overwrites the first
   * reviewer, time or note. It answers the report as the first review left
   * it, unchanged.
   */
  async review(
    reportId: string,
    adminId: string,
    input: { adminNote?: string },
  ): Promise<DriverReportDto> {
    const updated = await this.reportModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(reportId), reviewStatus: 'OPEN' },
        {
          $set: {
            reviewStatus: 'REVIEWED',
            reviewedBy: new Types.ObjectId(adminId),
            reviewedAt: new Date(),
            ...(input.adminNote !== undefined ? { adminNote: input.adminNote } : {}),
          },
        },
        { new: true, runValidators: true },
      )
      .lean<StoredReport>();
    if (updated) {
      return DriverReportsService.toDto(updated);
    }

    const reviewed = await this.reportModel.findById(reportId).lean<StoredReport>();
    if (!reviewed) {
      throw new NotFoundException(appError('DRIVER_REPORT_NOT_FOUND'));
    }
    return DriverReportsService.toDto(reviewed);
  }

  // ─── Views ────────────────────────────────────────────────────────────────

  static toDto(row: StoredReport): DriverReportDto {
    return {
      id: row._id.toString(),
      orderId: row.orderId.toString(),
      driverId: row.driverId.toString(),
      establishmentId: row.establishmentId.toString(),
      kind: row.kind,
      clientReportId: row.clientReportId ?? null,
      reason: row.reason,
      note: row.note ?? null,
      position: fromGeoPoint(row.position),
      accuracyMeters: row.accuracyMeters ?? null,
      distanceToCustomerMeters: row.distanceToCustomerMeters ?? null,
      distanceToStoreMeters: row.distanceToStoreMeters ?? null,
      orderStatusAtReport: row.orderStatusAtReport,
      reviewStatus: row.reviewStatus,
      reviewedBy: row.reviewedBy ? row.reviewedBy.toString() : null,
      reviewedAt: iso(row.reviewedAt),
      adminNote: row.adminNote ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private static orderSummary(order: OrderDocument): DriverReportOrderDto {
    const failure = order.deliveryFailure;
    const instruction = order.driverInstruction;
    // Written by `timestamps: true`; the Order class does not declare it.
    const { createdAt } = order as unknown as { createdAt?: Date };
    return {
      id: order._id.toString(),
      orderNumber: order.orderNumber,
      status: order.status,
      createdAt: iso(createdAt),
      driverAssignedAt: iso(order.driverAssignedAt),
      driverPickedUpAt: iso(order.driverPickedUpAt),
      deliveredAt: iso(order.deliveredAt),
      cancelledAt: iso(order.cancelledAt),
      deliveryFailure: failure
        ? {
            reason: failure.reason,
            faultParty: failure.faultParty,
            recovery: failure.recovery,
            notes: failure.notes ?? null,
            recordedAt: failure.recordedAt.toISOString(),
          }
        : null,
      driverInstruction: instruction
        ? {
            payMerchant: instruction.payMerchant,
            collectFromCustomer: instruction.collectFromCustomer,
            driverKeeps: instruction.driverKeeps,
            frozenAt: instruction.frozenAt.toISOString(),
          }
        : null,
    };
  }
}
