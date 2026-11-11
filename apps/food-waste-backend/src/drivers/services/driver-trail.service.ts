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

    const last = await this.trailModel
      .findOne({ orderId: held._id })
      .sort({ at: -1 })
      .select('at')
      .lean<{ at: Date }>();
    if (last && at.getTime() - last.at.getTime() < DRIVER_TRAIL_MIN_INTERVAL_MS) {
      return;
    }

    await this.trailModel.create({
      orderId: held._id,
      driverId: new Types.ObjectId(driverId),
      position: toGeoPoint(point),
      at,
    });
  }

  /** One order's trail in time order, at most 1000 points. */
  async trailFor(orderId: Types.ObjectId): Promise<TrailPoint[]> {
    const rows = await this.trailModel
      .find({ orderId })
      .sort({ at: 1 })
      .limit(DRIVER_TRAIL_READ_LIMIT)
      .select('position at')
      .lean<Array<{ position: { coordinates?: unknown } | null; at: Date }>>();

    return rows.flatMap(row => {
      const point = fromGeoPoint(row.position);
      return point ? [{ ...point, at: row.at }] : [];
    });
  }
}
