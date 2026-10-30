import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type NotificationEngineSettingsDocument = NotificationEngineSettings & Document;

/**
 * One row per saved version of the engine's settings and the admin's wording.
 * Append-only: a save inserts `version = base + 1` and the unique index turns
 * a concurrent save on the same base into E11000 (409 for the caller).
 * Version 0 is the code defaults and is never stored. Values are read through
 * `clampSettings` and `parseCopyOverride`, never trusted as stored.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'notification_engine_settings',
})
export class NotificationEngineSettings {
  @Prop({ type: Number, required: true, unique: true })
  version!: number;

  @Prop({ type: Object, required: true })
  settings!: Record<string, unknown>;

  /** `{ favorite_back?: CopyOverride }`. */
  @Prop({ type: Object, default: () => ({}) })
  copy!: Record<string, unknown>;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: String, required: true, maxlength: 500 })
  reason!: string;

  /** The version a rollback copied. */
  @Prop({ type: Number })
  restoredFrom?: number;

  createdAt?: Date;
}

export const NotificationEngineSettingsSchema = SchemaFactory.createForClass(
  NotificationEngineSettings,
);
