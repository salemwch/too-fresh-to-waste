import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type NotificationEngineStateDocument = NotificationEngineState & Document;

/**
 * What the engine remembers between ticks, one document per message type
 * (`_id` is the type). `flagOffSeenAt` is the last tick that saw the type's
 * feature flag off: comebacks stamped before it are never announced, so
 * turning the flag on does not replay the day it was off. Downtime does not
 * move it.
 */
@Schema({ timestamps: true, collection: 'notification_engine_state' })
export class NotificationEngineState {
  @Prop({ type: String, required: true })
  _id!: string;

  @Prop({ type: Date })
  flagOffSeenAt?: Date;
}

export const NotificationEngineStateSchema = SchemaFactory.createForClass(NotificationEngineState);
