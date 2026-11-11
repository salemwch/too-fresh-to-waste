import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { GeoPoint, GeoPointSchema } from './geo-point';

/** Location is personal data: a trail point is kept 90 days, then MongoDB drops it. */
export const DRIVER_TRAIL_RETENTION_SECONDS = 90 * 24 * 60 * 60;

/** At most one point per order in this window (the heartbeat runs more often). */
export const DRIVER_TRAIL_MIN_INTERVAL_MS = 20_000;

/** The most points the admin detail returns for one order (the latest ones). */
export const DRIVER_TRAIL_READ_LIMIT = 1000;

/**
 * One heartbeat of a driver while he holds an order (DRIVER_ASSIGNED or
 * OUT_FOR_DELIVERY): the route the admin sees on the report map. Its own
 * collection, not an array on the order (backend rule: cap or move). Evidence,
 * never a gate: a failed write never fails the heartbeat.
 */
@Schema({ collection: 'driver_trail_points' })
export class DriverTrailPoint {
  @Prop({ type: Types.ObjectId, ref: 'Order', required: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  driverId!: Types.ObjectId;

  @Prop({ type: GeoPointSchema, required: true })
  position!: GeoPoint;

  @Prop({ type: Date, required: true })
  at!: Date;
}

export type DriverTrailPointDocument = HydratedDocument<DriverTrailPoint>;
export const DriverTrailPointSchema = SchemaFactory.createForClass(DriverTrailPoint);

/**
 * One driver's trail on one order in time order (the admin map, latest first
 * then reversed), and his last point there (the 20 s skip). After a
 * reassignment each driver's points stay apart.
 */
DriverTrailPointSchema.index(
  { orderId: 1, driverId: 1, at: 1 },
  { name: 'idx_driver_trail_order_driver_at' },
);
DriverTrailPointSchema.index(
  { at: 1 },
  { name: 'ttl_driver_trail_at', expireAfterSeconds: DRIVER_TRAIL_RETENTION_SECONDS },
);
