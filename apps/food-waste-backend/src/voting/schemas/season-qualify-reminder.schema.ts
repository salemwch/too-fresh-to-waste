import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

/**
 * One "save more bags to qualify" push owed or sent to a player in a season
 * (`SeasonQualifyReminderService`). Written before the push, so a player gets
 * at most one per season: a crash between the write and the push loses that
 * reminder, never sends two. A nudge, not an obligation like the winner push,
 * so there is no retry.
 */
@Schema({ collection: 'seasonqualifyreminders' })
export class SeasonQualifyReminder {
  @Prop({ type: Types.ObjectId, required: true })
  cycleId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  userId!: Types.ObjectId;

  /** The bags still missing when the reminder was decided. */
  @Prop({ type: Number, required: true })
  bagsToQualify!: number;

  /** How the push went: `sent`, or the reason it was not. */
  @Prop({ type: String, default: null })
  outcome?: string | null;

  @Prop({ type: Date, required: true })
  createdAt!: Date;
}

export type SeasonQualifyReminderDocument = SeasonQualifyReminder & Document;
export const SeasonQualifyReminderSchema = SchemaFactory.createForClass(SeasonQualifyReminder);

/** One per player per season: a second run, or a second worker, writes nothing. */
SeasonQualifyReminderSchema.index({ cycleId: 1, userId: 1 }, { unique: true });
