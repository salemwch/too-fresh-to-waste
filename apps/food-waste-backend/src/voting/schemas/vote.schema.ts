import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema()
export class Vote {
  @Prop({ type: Types.ObjectId, ref: 'VotingCycle', required: true })
  cycleId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  prizeId!: Types.ObjectId;

  /**
   * The voter's points when they voted. Votes once weighed this much; since
   * 2026-11-22 every vote counts one (owner: one person, one vote), and it is
   * kept as a record only.
   */
  @Prop({ type: Number, default: 0 })
  pointsSnapshot!: number;

  @Prop({ type: Date, required: true })
  votedAt!: Date;
}

export type VoteDocument = Vote & Document;
export const VoteSchema = SchemaFactory.createForClass(Vote);

VoteSchema.index({ cycleId: 1, userId: 1 }, { unique: true });
VoteSchema.index({ cycleId: 1, prizeId: 1 });
