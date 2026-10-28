import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * GeoJSON Point, `[lng, lat]`.
 *
 * Its own sub-schema because one of its fields is literally named `type`.
 * Declared inline (`type: { type: { type: String } }`), Mongoose read the
 * whole thing as a nested path, so every new profile was saved with
 * `{ type: { type: 'Point', coordinates: [] } }` - which the 2dsphere index
 * refuses, failing every driver creation (2026-10-27).
 *
 * As a single-nested subdocument it is absent until set, so a new profile
 * carries no position until the app reports one.
 */
@Schema({ _id: false })
export class GeoPoint {
  @Prop({ type: String, enum: ['Point'], required: true })
  type!: 'Point';

  @Prop({ type: [Number], required: true })
  coordinates!: [number, number];
}

const GeoPointSchema = SchemaFactory.createForClass(GeoPoint);

@Schema({ timestamps: true })
export class DriverProfile {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, unique: true })
  userId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  idCardNumber!: string;

  @Prop({ type: String, required: true })
  address!: string;

  /**
   * Availability switch. Offline drivers are excluded from the available-orders
   * pool and from new-order push notifications. Drivers start offline so a
   * freshly created account never receives dispatches before opting in.
   */
  @Prop({ type: Boolean, default: false })
  isOnline!: boolean;

  @Prop({ type: Date })
  lastOnlineAt?: Date;

  /**
   * Last reported position, GeoJSON Point [lng, lat]. Written by the driver
   * app heartbeat while online. Powers nearby-driver push targeting and the
   * customer's live delivery tracking.
   */
  @Prop({ type: GeoPointSchema })
  lastKnownLocation?: GeoPoint;

  @Prop({ type: Date })
  lastLocationAt?: Date;
}

export const DriverProfileSchema = SchemaFactory.createForClass(DriverProfile);
export type DriverProfileDocument = HydratedDocument<DriverProfile>;

/**
 * Geo index for "which online drivers are near this establishment" push targeting.
 * Sparse — drivers who never reported a location are simply not indexed.
 */
DriverProfileSchema.index({ lastKnownLocation: '2dsphere' }, { sparse: true });

/** Supports the online-driver scan used by the new-order dispatch notifier. */
DriverProfileSchema.index({ isOnline: 1 });
