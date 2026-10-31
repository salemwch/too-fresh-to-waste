import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

import { APP_LOCALES, type AppLocale } from '../../common/i18n/request-locale';

export type NotificationStatDocument = NotificationStat & Document;

/** Daily counters are kept this long (spec "Rollout and retention"). */
export const NOTIFICATION_STATS_RETENTION_DAYS = 730;

/**
 * One day's outcome counters for one message type, wording version and
 * locale (plan 1C, Task 4). No user id: the key is all it knows of who.
 * Written only by `NotificationStatsService.increment`, once per send-row
 * transition (the engine's end, `OutcomeRecorder`'s once-writes).
 *
 * `day` is the Tunis calendar day as UTC midnight of that date
 * (`2026-10-30` is `2026-10-30T00:00:00Z`): a label, not an instant, kept as
 * a Date so the 24-month TTL can read it. A `sent` row counts on the Tunis
 * day of its `sentAt`, with every outcome after it; a row that ended
 * otherwise counts on the Tunis day it ended. A row that ended before
 * dispatch has no wording version or locale: those are null.
 */
@Schema({ timestamps: true, versionKey: false, collection: 'notification_stats' })
export class NotificationStat {
  @Prop({ type: Date, required: true })
  day!: Date;

  @Prop({ type: String, required: true })
  messageType!: string;

  @Prop({ type: Number, default: null })
  copyVersion!: number | null;

  @Prop({ type: String, enum: [...APP_LOCALES, null], default: null })
  locale!: AppLocale | null;

  @Prop({ type: Number })
  sent?: number;

  @Prop({ type: Number })
  opened?: number;

  /** Orders placed after the push (owner ruling R2), opened first. */
  @Prop({ type: Number })
  attributedAfterOpen?: number;

  @Prop({ type: Number })
  attributedWithoutOpen?: number;

  /** Attributed orders completed and paid: successful purchases. */
  @Prop({ type: Number })
  purchasedAfterOpen?: number;

  @Prop({ type: Number })
  purchasedWithoutOpen?: number;

  /** Successful purchases refunded afterwards. */
  @Prop({ type: Number })
  purchaseReversed?: number;

  @Prop({ type: Number })
  optOutConsentRevoked?: number;

  @Prop({ type: Number })
  optOutPushDisabled?: number;

  @Prop({ type: Number })
  osPermissionRevoked?: number;

  @Prop({ type: Number })
  favoriteRemoved?: number;

  /** By `SkipReason`. */
  @Prop({ type: Map, of: Number, default: undefined })
  skipped?: Map<string, number>;

  /** By `FailReason`. */
  @Prop({ type: Map, of: Number, default: undefined })
  failed?: Map<string, number>;

  /** By `UnknownReason`. */
  @Prop({ type: Map, of: Number, default: undefined })
  unknown?: Map<string, number>;
}

export const NotificationStatSchema = SchemaFactory.createForClass(NotificationStat);

/** One document per key: what `increment` upserts, and the admin's range read (its `day` prefix). */
NotificationStatSchema.index(
  { day: 1, messageType: 1, copyVersion: 1, locale: 1 },
  { unique: true, name: 'stat_key' },
);
NotificationStatSchema.index(
  { day: 1 },
  { expireAfterSeconds: NOTIFICATION_STATS_RETENTION_DAYS * 86_400, name: 'stat_ttl' },
);
