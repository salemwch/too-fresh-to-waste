import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { OrderStatus } from '@foodwaste/shared';

import type { LatLng } from '../../common/utils/geo.util';
import { Order, OrderDocument } from '../../orders/schemas/order.schema';
import {
  DRIVER_TRAIL_MIN_INTERVAL_MS,
  DRIVER_TRAIL_READ_LIMIT,
  DriverTrailPoint,
  DriverTrailPointDocument,
} from '../schemas/driver-trail-point.schema';
import { fromGeoPoint, toGeoPoint } from '../utils/driver-location.util';

/** The statuses in which the driver holds the order (accepted, not finished). */
const HELD_STATUSES: readonly OrderStatus[] = [
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
];

export interface TrailPoint extends LatLng {
  at: Date;
}

/** A driver's route on an order, and whether older points were left out. */
export interface Trail {
  points: TrailPoint[];
  /** More than `DRIVER_TRAIL_READ_LIMIT` points exist: only the latest are sent. */
  truncated: boolean;
}

/**
 * The route a driver took on an order, from his heartbeats: what the admin
 * sees on a report's map. Spec: `.claude/work/driver-settlement-rounds-and-reports.md` (T5).
 */
@Injectable()
export class DriverTrailService {
  constructor(
    @InjectModel(DriverTrailPoint.name)
    private readonly trailModel: Model<DriverTrailPointDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  /**
   * Appends this heartbeat to the order the driver holds, if any, unless that
   * order's last point is under 20 s old. The held order is found through the
   * `{ driverId, status, createdAt }` order index; the last point through
   * `{ orderId, at }`.
   *
   * Throws what the database throws: the caller decides that a trail is never
   * worth failing a heartbeat for.
   */
  async recordHeartbeat(driverId: string, point: LatLng, at: Date = new Date()): Promise<void> {
    const held = await this.orderModel
      .findOne({ driverId: new Types.ObjectId(driverId), status: { $in: HELD_STATUSES } })
      .select('_id')
      .lean<{ _id: Types.ObjectId }>();
    if (!held) {
      return;
    }

    const driver = new Types.ObjectId(driverId);
    const last = await this.trailModel
      .findOne({ orderId: held._id, driverId: driver })
      .sort({ at: -1 })
      .select('at')
      .lean<{ at: Date }>();
    if (last && at.getTime() - last.at.getTime() < DRIVER_TRAIL_MIN_INTERVAL_MS) {
      return;
    }

    await this.trailModel.create({
      orderId: held._id,
      driverId: driver,
      position: toGeoPoint(point),
      at,
    });
  }

  /**
   * One driver's route on one order, oldest first: his latest
   * `DRIVER_TRAIL_READ_LIMIT` points (read newest first, one more than the
   * limit to know whether any were left out, then reversed). Another driver's
   * points on the same order, before a reassignment, are never mixed in.
   */
  async trailFor(orderId: Types.ObjectId, driverId: Types.ObjectId): Promise<Trail> {
    const rows = await this.trailModel
      .find({ orderId, driverId })
      .sort({ at: -1 })
      .limit(DRIVER_TRAIL_READ_LIMIT + 1)
      .select('position at')
      .lean<Array<{ position: { coordinates?: unknown } | null; at: Date }>>();

    const truncated = rows.length > DRIVER_TRAIL_READ_LIMIT;
    const points = rows
      .slice(0, DRIVER_TRAIL_READ_LIMIT)
      .reverse()
      .flatMap(row => {
        const point = fromGeoPoint(row.position);
        return point ? [{ ...point, at: row.at }] : [];
      });
    return { points, truncated };
  }
}
