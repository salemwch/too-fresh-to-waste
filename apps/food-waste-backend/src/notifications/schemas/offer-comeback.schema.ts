import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { COMEBACK_REASONS, type ComebackReason } from '../../offers/utils/orderable.util';

export const EPISODE_STATUSES = ['open', 'done'] as const;
export type EpisodeStatus = (typeof EPISODE_STATUSES)[number];

/**
 * Why an episode ended, the first rule that applied (plan 1C, Task 2), or
 * `superseded` when a later comeback of the same offer opened its own.
 * `invalid_facts`: dispatch would refuse every push about the offer as it
 * stands. `wave_failed`: its wave threw on MAX_WAVE_RUNS claims in a row.
 */
export const EPISODE_STOP_REASONS = [
  'superseded',
  'flag_off',
  'type_disabled',
  'not_orderable',
  'pickup_ending',
  'shop_inactive',
  'invalid_facts',
  'max_waves',
  'nobody_left',
  'wave_failed',
] as const;
export type EpisodeStopReason = (typeof EPISODE_STOP_REASONS)[number];

/** Claims of one wave that may throw in a row before the episode ends `wave_failed`. */
export const MAX_WAVE_RUNS = 5;

/** Episodes are kept this long after they end. */
export const EPISODE_RETENTION_DAYS = 30;

export type ComebackEpisodeDocument = ComebackEpisode & Document;

/**
 * One comeback of one offer (`<offerId>:<seq>`, the offer's `comeback` stamp)
 * and the favourite-back waves it plans. Created only by
 * `ComebackEpisodes.discover` from a committed stamp; advanced and ended only
 * by `WavePlanner`. The send key, not the episode, stops a person hearing
 * twice in a day.
 */
@Schema({ timestamps: true, collection: 'offer_comebacks' })
export class ComebackEpisode {
  @Prop({ type: Types.ObjectId, ref: 'Offer', required: true })
  offerId!: Types.ObjectId;

  /** The offer's `comeback.seq` this episode announces. */
  @Prop({ type: Number, required: true, min: 1 })
  seq!: number;

  @Prop({ type: String, enum: [...COMEBACK_REASONS], required: true })
  reason!: ComebackReason;

  /** The stamp's `comeback.at`. */
  @Prop({ type: Date, required: true })
  comebackAt!: Date;

  @Prop({ type: String, enum: [...EPISODE_STATUSES], required: true })
  status!: EpisodeStatus;

  /** Waves planned so far (0 .. maxWaves). */
  @Prop({ type: Number, required: true, min: 0 })
  wave!: number;

  /** When the next wave is due. */
  @Prop({ type: Date, required: true })
  nextWaveAt!: Date;

  /** The planner holding it; also its fencing token (each claim writes a later instant). */
  @Prop({ type: Date })
  leaseUntil?: Date;

  /** Claims of the current wave that threw, in a row; dropped once a wave is planned or deferred. */
  @Prop({ type: Number, min: 0 })
  failedRuns?: number;

  @Prop({ type: String, enum: [...EPISODE_STOP_REASONS] })
  stopReason?: EpisodeStopReason;

  @Prop({ type: Date })
  doneAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ComebackEpisodeSchema = SchemaFactory.createForClass(ComebackEpisode);

/** One episode per comeback: a second discovery of the same stamp changes nothing. */
ComebackEpisodeSchema.index({ offerId: 1, seq: 1 }, { unique: true, name: 'episode_key' });
/** The planner's claim: open episodes by when their next wave is due. */
ComebackEpisodeSchema.index({ status: 1, nextWaveAt: 1 }, { name: 'episode_due' });
ComebackEpisodeSchema.index(
  { doneAt: 1 },
  { expireAfterSeconds: EPISODE_RETENTION_DAYS * 86_400, name: 'episode_ttl' },
);

/** An episode as a lean read returns it. */
export interface EpisodeDoc {
  _id: Types.ObjectId;
  offerId: Types.ObjectId;
  seq: number;
  reason: ComebackReason;
  comebackAt: Date;
  status: EpisodeStatus;
  wave: number;
  nextWaveAt: Date;
  leaseUntil?: Date;
  failedRuns?: number;
  stopReason?: EpisodeStopReason;
  doneAt?: Date;
}
