import {
  CycleStatus,
  DEFAULT_SEASON_DISCOUNT_PERCENT,
  DEFAULT_SEASON_MINIMUM_BAGS,
  MAX_SEASON_DISCOUNT_PERCENT,
  MIN_SEASON_DISCOUNT_PERCENT,
  PrizeCategory,
} from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

/**
 * Optional per-language variants of one admin-authored string.
 *
 * `_id: false` because these are values, not documents - a translation has no
 * identity of its own and does not want an ObjectId in every prize.
 */
@Schema({ _id: false })
export class LocalisedTextSchemaClass {
  @Prop({ type: String })
  fr?: string;

  @Prop({ type: String })
  ar?: string;
}

export const LocalisedTextSchema = SchemaFactory.createForClass(LocalisedTextSchemaClass);

@Schema()
export class PrizeOption {
  _id!: Types.ObjectId;

  /**
   * The default, and the English copy. Required: every prize must render
   * something, so resolution always has a floor to fall back to.
   */
  @Prop({ required: true })
  name!: string;

  /**
   * French and Arabic variants, both optional.
   *
   * Optional rather than required on purpose. Prize names are content an admin
   * types, not chrome we ship, so there is no message file to put them in - but
   * forcing three versions of every name and description would mean thirty
   * required inputs for a five-prize cycle. An admin fills the languages they
   * care about; `resolveLocalisedText` gives every other reader the default.
   *
   * Being optional is also what makes this migration-free: existing cycles have
   * no variants and keep rendering exactly as they did.
   */
  @Prop({ type: LocalisedTextSchema })
  nameI18n?: LocalisedTextSchemaClass;

  @Prop({ required: true })
  description!: string;

  @Prop({ type: LocalisedTextSchema })
  descriptionI18n?: LocalisedTextSchemaClass;

  @Prop({ type: String })
  imageUrl?: string;

  @Prop({ required: true, enum: PrizeCategory })
  category!: PrizeCategory;

  @Prop({ required: true })
  value!: string;
}

export const PrizeOptionSchema = SchemaFactory.createForClass(PrizeOption);

@Schema({ _id: false })
export class VotingWinner {
  @Prop({ type: Types.ObjectId, required: true })
  prizeId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  totalWeightedVotes!: number;

  @Prop({ required: true })
  voterCount!: number;

  @Prop({ type: Date, required: true })
  announcedAt!: Date;
}

export const VotingWinnerSchema = SchemaFactory.createForClass(VotingWinner);

/** Bags a season needs when its cycle was stored before the target existed. */
export const DEFAULT_SEASON_BAG_TARGET = 30000;

/**
 * A freeze of the season's standings in progress (`SeasonStandingsService`).
 *
 * Set when a freeze starts and removed by the write that closes the season,
 * or, with its ranking, by a run whose close no longer applies (the goal met
 * during an expiry), so a season carries one only while it is still in play
 * (ACTIVE or TALLYING): readers never see a season closed on a half-written
 * ranking.
 */
@Schema({ _id: false })
export class StandingsFreeze {
  /** The status the season closes from: a freeze started for another close is stale. */
  @Prop({ type: String, required: true })
  from!: string;

  /** The freeze run holding it; only that run writes progress or closes. */
  @Prop({ type: String, required: true })
  runId!: string;

  @Prop({ type: Date, required: true })
  startedAt!: Date;

  /** Written with every batch. A holder silent past the lease has died; another takes over. */
  @Prop({ type: Date, required: true })
  heartbeatAt!: Date;

  /** The last loyalty account read, in `_id` order: a resumed freeze reads after it. */
  @Prop({ type: Types.ObjectId, default: null })
  lastAccountId?: Types.ObjectId | null;
}

export const StandingsFreezeSchema = SchemaFactory.createForClass(StandingsFreeze);

@Schema({ timestamps: true })
export class VotingCycle {
  @Prop({ required: true })
  name!: string;

  @Prop({ type: Date, required: true })
  cycleStartDate!: Date;

  @Prop({ type: Date, required: true })
  cycleEndDate!: Date;

  /**
   * Bags the community must save for the season's prize to unlock.
   *
   * The default is not decoration. `required` is a write validator, so it does
   * nothing for documents already stored, and without a default Mongoose has
   * nothing to hydrate a missing path with — cycles written before this field
   * existed came back `undefined` and crashed the admin voting page on
   * `.toLocaleString()`. A default makes every future read safe; the cycles
   * already written are handled by
   * `scripts/migrations/backfill-season-bag-target.ts`.
   */
  @Prop({ required: true, default: DEFAULT_SEASON_BAG_TARGET })
  seasonBagTarget!: number;

  @Prop({ type: Date })
  seasonGoalMetAt?: Date | undefined;

  @Prop({ type: Date })
  ballotOpensAt?: Date | undefined;

  @Prop({ type: Date })
  ballotClosesAt?: Date | undefined;

  @Prop({ required: true })
  cycleNumber!: number;

  @Prop({
    type: String,
    enum: Object.values(CycleStatus),
    default: CycleStatus.DRAFT,
  })
  status!: string;

  /**
   * Bags a player must save during the season to vote in it and to win its
   * grand prize (owner, 2026-10-26). A season created without one stores
   * DEFAULT_SEASON_MINIMUM_BAGS (18).
   */
  @Prop({ default: DEFAULT_SEASON_MINIMUM_BAGS })
  minimumBags!: number;

  /**
   * How many of the **leaderboard's** top ranks win the voted prize.
   *
   * Admin-configurable per cycle — the default is 3, but a season can be run
   * with 5. Not the number of voters: see `SeasonStandingsService.winners`.
   */
  @Prop({ default: 3 })
  recipientCount!: number;

  /**
   * The discount, in percent, that every ranked player who does not win the
   * grand prize earns this season (see `PrizeClaimService.claimDiscount`).
   *
   * Admin-set per season. The `default` is what makes seasons stored before
   * the field existed read 10, the percent they were run at, with no
   * migration: every reader of it hydrates the document (none reads it through
   * `.lean()` or an aggregation). A claim copies the value
   * (`PrizeClaim.discountPercent`), and once a season has a discount claim the
   * admin can no longer change it (`VotingService.updateCycle`).
   */
  @Prop({
    type: Number,
    required: true,
    default: DEFAULT_SEASON_DISCOUNT_PERCENT,
    min: MIN_SEASON_DISCOUNT_PERCENT,
    max: MAX_SEASON_DISCOUNT_PERCENT,
  })
  discountPercent!: number;

  @Prop({ type: [PrizeOptionSchema] })
  prizes!: PrizeOption[];

  /**
   * Auto mode (owner, 2026-11-18): when the season ends, the next half-year
   * starts by itself as a copy of this one (`SeasonRolloverService`). Off,
   * nothing starts until the admin starts a season. Never locked: an admin
   * turning it on after the close starts the next season at the next check.
   * The default makes a season stored before the field read as on.
   */
  @Prop({ type: Boolean, default: true })
  autoNextSeason!: boolean;

  @Prop({ type: VotingWinnerSchema })
  winner?: VotingWinner | undefined;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  createdBy!: Types.ObjectId;

  @Prop({ type: Boolean, default: null })
  isLive?: boolean | null;

  @Prop({ type: Boolean, default: false })
  snapshotReady!: boolean;

  /**
   * When the eligibility list of the open vote was last written. The list
   * only feeds `totalEligible` (the vote counts the voter's bags itself); the
   * cron refreshes it every ELIGIBILITY_REFRESH_MS while voting is open.
   */
  @Prop({ type: Date })
  eligibilityRefreshedAt?: Date | undefined;

  @Prop({ default: 0 })
  seasonBagProgress!: number;

  @Prop({ type: Types.ObjectId })
  winnerPrizeId?: Types.ObjectId | undefined;

  /**
   * When the season's leaderboard was frozen into `SeasonStanding`: set in
   * the same write as the status change that closes the season (COMPLETED or
   * EXPIRED). From then on its winners and its claim ranks are read from that
   * record, never from live points, and its winner pushes are owed for
   * SEASON_WINNER_NOTICE_WINDOW_MS from this instant.
   *
   * Null on every season closed before the record existed. Those are still
   * ranked live (`SeasonStandingsService.winners`), because no stored record
   * says who stood where at their close.
   */
  @Prop({ type: Date, default: null })
  standingsFrozenAt!: Date | null;

  /**
   * The grand prize winners, best rank first, decided by the close: the
   * first `recipientCount` ranks whose bags in the season reach `minimumBags`
   * (owner, 2026-10-26; `SeasonStandingsService.winners`). Empty when the
   * vote elected no prize. Absent on a season closed before it existed, whose
   * winners are worked out from its standings on each read.
   *
   * Not selected by default: the season is sent to every player
   * (`GET voting/active`), and who won is not theirs to read.
   */
  @Prop({ type: [{ type: Types.ObjectId }], default: undefined, select: false })
  grandPrizeWinnerIds?: Types.ObjectId[] | undefined;

  /** The freeze in progress, if any; see `StandingsFreeze`. */
  @Prop({ type: StandingsFreezeSchema })
  standingsFreeze?: StandingsFreeze | null;

  /**
   * When the current tally attempt started: set by the move to TALLYING and by
   * each catch-up attempt (`VotingCron.finishStuckTally`). The stuck-tally wait
   * counts from it, not from `updatedAt`, which an admin edit moves.
   */
  @Prop({ type: Date })
  tallyStartedAt?: Date | null;

  /** Catch-up attempts at a stuck tally; the cron stops at MAX_TALLY_ATTEMPTS. */
  @Prop({ type: Number })
  tallyAttempts?: number;

  /** Why the last catch-up attempt failed, for the admin. */
  @Prop({ type: String })
  tallyLastError?: string | null;
}

export type VotingCycleDocument = VotingCycle & Document;
export const VotingCycleSchema = SchemaFactory.createForClass(VotingCycle);

VotingCycleSchema.index({ cycleNumber: 1 }, { unique: true });
VotingCycleSchema.index({ status: 1 });
VotingCycleSchema.index({ isLive: 1 }, { unique: true, partialFilterExpression: { isLive: true } });
VotingCycleSchema.index({ winnerPrizeId: 1 }, { sparse: true });
