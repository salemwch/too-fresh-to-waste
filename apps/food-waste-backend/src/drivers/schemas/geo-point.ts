import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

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
 *
 * Not a `*.schema.ts` file on purpose: the schema registry would read the
 * export as a model of its own. Used by the driver profile, reports and trail.
 */
@Schema({ _id: false })
export class GeoPoint {
  @Prop({ type: String, enum: ['Point'], required: true })
  type!: 'Point';

  @Prop({ type: [Number], required: true })
  coordinates!: [number, number];
}

export const GeoPointSchema = SchemaFactory.createForClass(GeoPoint);
