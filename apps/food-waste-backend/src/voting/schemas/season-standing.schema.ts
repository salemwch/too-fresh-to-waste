import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

/** How a winner push was settled (`SeasonStanding.winnerNoticeOutcome`). */
export const WINNER_NOTICE_OUTCOMES = {
  /** FCM accepted it. */
  SENT: 'sent',
  /** The winner turned push notifications off (the master switch). */
  PUSH_DISABLED: 'push_disabled',
  /** The winner turned leaderboard pushes off, with push itself on. */
  CATEGORY_OFF: 'category_off',
  /** The winner has no registered device. */
  NO_DEVICE: 'no_device',
  /**
   * Push was not configured on the server (Firebase did not come up). No
   * longer written: such a push stays owed and is retried inside the window
   * (a redeploy with working credentials sends it). Kept for rows settled so
   * before.
   */
  PUSH_UNAVAILABLE: 'push_unavailable',
  /** The account was closed, suspended or blocked after the close. */
  ACCOUNT_CLOSED: 'account_closed',
  /**
   * Any other failure a retry cannot change. Not expected for a push to a
   * stored user id (an invalid target, no email address); kept so a new
   * permanent failure still settles instead of retrying for a week.
   */
  UNDELIVERABLE: 'undeliverable',
  /** Not sent within the notice window; dropped, never sent late. */
  EXPIRED: 'expired',
} as const;

export type WinnerNoticeOutcome =
  (typeof WINNER_NOTICE_OUTCOMES)[keyof typeof WINNER_NOTICE_OUTCOMES];

/**
 * One account's place on the leaderboard at the moment its season closed.
 *
 * Written once per account by the season's freeze, which runs in batches
 * before the status change that closes the season (COMPLETED or EXPIRED); the
 * season reads as closed only once every row is written. The ranking is never
 * updated: who won a closed season, and the rank a discount is claimed at, are
 * read from here. Only the winner push bookkeeping below changes after the close.
 * The live leaderboard ranks on `LoyaltyAccount.totalPoints`, which keeps
 * moving after the close, so ranking a closed season live let someone notified
 * as a winner be refused later and someone who was not claim instead.
 *
 * A collection of its own rather than an array on the cycle: every ranked
 * account has a row (the discount claim needs anyone's rank, not only the
 * winners'), and that is unbounded.
 */
@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class SeasonStanding {
  @Prop({ type: Types.ObjectId, ref: 'VotingCycle', required: true })
  cycleId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId!: Types.ObjectId;

  /** 1-based, under `LEADERBOARD_SORT`; unique within the season. */
  @Prop({ type: Number, required: true, min: 1 })
  rank!: number;

  /** `LoyaltyAccount.totalPoints` at the close. */
  @Prop({ type: Number, required: true, default: 0 })
  totalPoints!: number;

  /** `LoyaltyAccount.totalBagsSaved` at the close: the discount's entry price. */
  @Prop({ type: Number, required: true, default: 0 })
  totalBagsSaved!: number;

  /**
   * This prize winner is owed the "you won" push. Set by the ranking, before
   * the closing write, on the first `recipientCount` ranks of a season with a
   * winning prize; owed only once the season is closed
   * (`VotingCycle.standingsFrozenAt`). Cleared once the push went out
   * (`winnerNotifiedAt`), could not (no device), or the notice window closed.
   * See SeasonWinnerNotifier.
   */
  @Prop({ type: Boolean, default: false })
  winnerNoticePending?: boolean;

  /** When the winner push went out, or was settled as undeliverable. */
  @Prop({ type: Date, default: null })
  winnerNotifiedAt?: Date | null;

  /**
   * How the winner push was settled: sent, or why it could not be and will
   * not be retried (`WinnerNoticeOutcome`). Null while owed, and on a row that
   * was never owed one.
   */
  @Prop({ type: String, enum: Object.values(WINNER_NOTICE_OUTCOMES), default: null })
  winnerNoticeOutcome?: WinnerNoticeOutcome | null;

  /**
   * How many times the sweep queued this owed push again, and when it may
   * next (`nextSweepAt`: the wait doubles, at most six hours). Missing: never
   * swept, read first. So seasons whose pushes fail every time cannot fill
   * every sweep and keep a newer season's winners waiting.
   */
  @Prop({ type: Number })
  winnerNoticeSweptCount?: number;

  @Prop({ type: Date })
  winnerNoticeNextSweepAt?: Date | null;

  /**
   * When the row was ranked, just before the closing write; a close that
   * failed and was retried ranks again. The winner push window counts from
   * the close itself, `VotingCycle.standingsFrozenAt` (D-2).
   */
  createdAt?: Date;
}

export type SeasonStandingDocument = SeasonStanding & Document;
export const SeasonStandingSchema = SchemaFactory.createForClass(SeasonStanding);

/** One row per account per season: a second freeze of the same season fails here. */
SeasonStandingSchema.index({ cycleId: 1, userId: 1 }, { unique: true });
/** Winners are the first `recipientCount` ranks; one account per rank. */
SeasonStandingSchema.index({ cycleId: 1, rank: 1 }, { unique: true });
/**
 * Winner pushes still owed (SeasonWinnerNotifier.sendOwed). Partial: only the
 * few winners not yet told.
 */
SeasonStandingSchema.index(
  { createdAt: 1 },
  {
    name: 'winner_notice_pending',
    partialFilterExpression: { winnerNoticePending: true },
  },
);
