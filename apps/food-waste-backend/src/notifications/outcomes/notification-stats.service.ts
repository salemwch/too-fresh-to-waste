import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { DateTime } from 'luxon';
import { Model } from 'mongoose';

import { APP_LOCALES, type AppLocale } from '../../common/i18n/request-locale';
import { isRecord } from '../../common/utils/is-record.util';
import { isDuplicateKeyError } from '../../common/utils/mongo.utils';
import {
  type FailReason,
  type SkipReason,
  tunisDayOf,
  type UnknownReason,
} from '../engine/ledger/send-ledger';
import { NotificationStat, NotificationStatDocument } from '../schemas/notification-stat.schema';

/** The plain counters, each over `sent` in the rates. */
export const STAT_COUNTERS = [
  'sent',
  'opened',
  'attributedAfterOpen',
  'attributedWithoutOpen',
  'purchasedAfterOpen',
  'purchasedWithoutOpen',
  'purchaseReversed',
  'optOutConsentRevoked',
  'optOutPushDisabled',
  'osPermissionRevoked',
  'favoriteRemoved',
] as const;
export type StatCounter = (typeof STAT_COUNTERS)[number];

/** What one transition adds one to. Reasons come from the ledger's fixed lists, never from input. */
export type StatField =
  StatCounter | `skipped.${SkipReason}` | `failed.${FailReason}` | `unknown.${UnknownReason}`;

/** A day's bucket. No user id. */
export interface StatsKey {
  /** The Tunis calendar day, `YYYY-MM-DD`. */
  day: string;
  messageType: string;
  copyVersion: number | null;
  locale: AppLocale | null;
}

/** A send row's fields its bucket is read from. */
export interface StatsKeyFields {
  type: string;
  copyVersion?: number | undefined;
  locale?: AppLocale | undefined;
}

/** The bucket of a send row on the Tunis day of `at` (its `sentAt` once sent, else when it ended). */
export function statsKeyOf(row: StatsKeyFields, at: Date): StatsKey {
  return {
    day: tunisDayOf(at),
    messageType: row.type,
    copyVersion: row.copyVersion ?? null,
    locale: row.locale ?? null,
  };
}

/** The longest range the admin may read at once, both ends included. */
export const STATS_MAX_RANGE_DAYS = 92;

export type StatCounts = Record<StatCounter, number> & {
  skipped: Record<string, number>;
  failed: Record<string, number>;
  unknown: Record<string, number>;
};

export interface StatRates {
  open: number;
  /** Orders placed after a push (owner ruling R2), after an open or without one. */
  attributed: number;
  /** Successful purchases (completed and paid), net of the ones refunded since. */
  purchase: number;
  optOut: number;
  optOutConsentRevoked: number;
  optOutPushDisabled: number;
  osPermissionRevoked: number;
  favoriteRemoved: number;
}

export interface StatsRow {
  day: string;
  messageType: string;
  copyVersion: number | null;
  locale: AppLocale | null;
  counts: StatCounts;
  rates: StatRates;
}

export interface StatsRead {
  from: string;
  to: string;
  total: { counts: StatCounts; rates: StatRates };
  rows: StatsRow[];
}

/** `YYYY-MM-DD` as the stored label (UTC midnight of that date); null when it is no calendar day. */
export function dayLabelOf(day: string): Date | null {
  const parsed = DateTime.fromFormat(day, 'yyyy-MM-dd', { zone: 'utc' });
  return parsed.isValid ? parsed.toJSDate() : null;
}

const ratio = (part: number, sent: number): number => (sent > 0 ? part / sent : 0);

/** Counts over `sent`: zeros, never NaN, when nothing was sent. */
export function ratesOf(counts: StatCounts): StatRates {
  const { sent } = counts;
  const attributed = counts.attributedAfterOpen + counts.attributedWithoutOpen;
  // A reversal is counted on the row, so in the bucket, of a purchase already
  // counted there: below 0 only if an increment was lost.
  const purchase = Math.max(
    0,
    counts.purchasedAfterOpen + counts.purchasedWithoutOpen - counts.purchaseReversed,
  );
  const optOut = counts.optOutConsentRevoked + counts.optOutPushDisabled;
  return {
    open: ratio(counts.opened, sent),
    attributed: ratio(attributed, sent),
    purchase: ratio(purchase, sent),
    optOut: ratio(optOut, sent),
    optOutConsentRevoked: ratio(counts.optOutConsentRevoked, sent),
    optOutPushDisabled: ratio(counts.optOutPushDisabled, sent),
    osPermissionRevoked: ratio(counts.osPermissionRevoked, sent),
    favoriteRemoved: ratio(counts.favoriteRemoved, sent),
  };
}

const emptyCounts = (): StatCounts => ({
  sent: 0,
  opened: 0,
  attributedAfterOpen: 0,
  attributedWithoutOpen: 0,
  purchasedAfterOpen: 0,
  purchasedWithoutOpen: 0,
  purchaseReversed: 0,
  optOutConsentRevoked: 0,
  optOutPushDisabled: 0,
  osPermissionRevoked: 0,
  favoriteRemoved: 0,
  skipped: {},
  failed: {},
  unknown: {},
});

const countOf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

/** A stored reason map, lean (a plain object); anything else is empty. */
const byReason = (value: unknown): Record<string, number> =>
  isRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([reason, n]) => [reason, countOf(n)]))
    : {};

const add = (into: Record<string, number>, from: Record<string, number>): void => {
  for (const [reason, n] of Object.entries(from)) {
    into[reason] = (into[reason] ?? 0) + n;
  }
};

/**
 * The daily outcome counters (plan 1C, Task 4). `increment` is called once
 * per send-row transition, only after the write that made it matched: the
 * engine's end of a row, and each `OutcomeRecorder` once-write. Rates read
 * `sent` rows only; skipped, failed and unknown are counts by reason.
 */
@Injectable()
export class NotificationStatsService {
  private readonly logger = new Logger(NotificationStatsService.name);

  constructor(
    @InjectModel(NotificationStat.name)
    private readonly statModel: Model<NotificationStatDocument>,
  ) {}

  /**
   * Adds one to `field` in the key's bucket, creating it. Two first writes
   * at once: the unique key lets one insert, the other retries as an update.
   * A failure is logged, never thrown: the transition it counts stands, and
   * a lost increment costs one statistic.
   */
  async increment(key: StatsKey, field: StatField): Promise<void> {
    const day = dayLabelOf(key.day);
    if (day === null) {
      this.logger.error(`Stats: ${key.day} is not a day; ${field} not counted`);
      return;
    }
    const filter = {
      day,
      messageType: key.messageType,
      copyVersion: key.copyVersion,
      locale: key.locale,
    };
    const write = async () => {
      await this.statModel.updateOne(filter, { $inc: { [field]: 1 } }, { upsert: true }).exec();
    };
    try {
      try {
        await write();
      } catch (error) {
        if (!isDuplicateKeyError(error)) {
          throw error;
        }
        await write();
      }
    } catch (error) {
      this.logger.error(
        `Stats: ${field} not counted: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Every bucket from `from` to `to` (Tunis days, both included), with the totals; zeros when there is none. */
  async read(from: string, to: string): Promise<StatsRead> {
    const start = dayLabelOf(from);
    const end = dayLabelOf(to);
    const docs =
      start === null || end === null
        ? []
        : await this.statModel
            .find({ day: { $gte: start, $lte: end } })
            .sort({ day: 1, messageType: 1, copyVersion: 1, locale: 1 })
            .lean<Record<string, unknown>[]>()
            .exec();
    const total = emptyCounts();
    const rows = docs.map(doc => {
      const counts = emptyCounts();
      for (const counter of STAT_COUNTERS) {
        counts[counter] = countOf(doc[counter]);
        total[counter] += counts[counter];
      }
      counts.skipped = byReason(doc['skipped']);
      counts.failed = byReason(doc['failed']);
      counts.unknown = byReason(doc['unknown']);
      add(total.skipped, counts.skipped);
      add(total.failed, counts.failed);
      add(total.unknown, counts.unknown);
      const day = doc['day'] instanceof Date ? doc['day'].toISOString().slice(0, 10) : '';
      const copyVersion = typeof doc['copyVersion'] === 'number' ? doc['copyVersion'] : null;
      const locale = APP_LOCALES.find(known => known === doc['locale']) ?? null;
      const row: StatsRow = {
        day,
        messageType: String(doc['messageType']),
        copyVersion,
        locale,
        counts,
        rates: ratesOf(counts),
      };
      return row;
    });
    return { from, to, total: { counts: total, rates: ratesOf(total) }, rows };
  }
}
