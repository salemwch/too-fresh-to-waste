import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

/** How long a draft outlives a freeze that never finished (a crash and no resume). */
export const SEASON_STANDING_DRAFT_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * One account read by a season's freeze, before it is ranked.
 *
 * The freeze reads every loyalty account in batches, outside any transaction
 * (a single transaction over hundreds of thousands of accounts outlives
 * MongoDB's transaction lifetime). It reads them in `_id` order, which never
 * moves, so each account is read exactly once even while points keep changing,
 * and writes each one here as it stood when read. Once every account is read,
 * one server-side aggregation ranks the drafts into `SeasonStanding`. A freeze
 * that stops part way resumes from the last account it read
 * (`VotingCycle.standingsFreeze.lastAccountId`): what it already read stays.
 *
 * Disposable: deleted once the season closes, and by the TTL when a freeze is
 * abandoned. Nothing but the freeze reads it.
 */
@Schema({ collection: 'seasonstandingdrafts' })
export class SeasonStandingDraft {
  @Prop({ type: Types.ObjectId, required: true })
  cycleId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  userId!: Types.ObjectId;

  /** The loyalty account's `_id`: the older account wins a tie (`LEADERBOARD_SORT`). */
  @Prop({ type: Types.ObjectId, required: true })
  accountId!: Types.ObjectId;

  @Prop({ type: Number, required: true })
  totalPoints!: number;

  @Prop({ type: Number, required: true, default: 0 })
  totalBagsSaved!: number;

  @Prop({ type: Date, required: true })
  createdAt!: Date;
}

export type SeasonStandingDraftDocument = SeasonStandingDraft & Document;
export const SeasonStandingDraftSchema = SchemaFactory.createForClass(SeasonStandingDraft);

/** One draft per account per season: a resumed or doubled batch writes nothing new. */
SeasonStandingDraftSchema.index({ cycleId: 1, userId: 1 }, { unique: true });
/** The ranking order, so the ranking aggregation reads it without a sort. */
SeasonStandingDraftSchema.index({ cycleId: 1, totalPoints: -1, accountId: 1 });
/** An abandoned freeze's drafts. */
SeasonStandingDraftSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: SEASON_STANDING_DRAFT_TTL_SECONDS },
);
