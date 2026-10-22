import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { SentryService } from '../common/services/sentry.service';
import { SupabaseStorageService } from '../common/services/supabase-storage.service';
import { Order } from '../orders/schemas/order.schema';
import { User } from '../users/schemas/user.schema';

import { OrderIssue } from './schemas/order-issue.schema';
import { PrivateUploadIntent } from './schemas/private-upload-intent.schema';

/** One report as it appears in the consumer's data export. */
export interface OrderIssueExportRow {
  orderNumber: string | null;
  reason: string;
  status: string;
  /** What the consumer wrote, or null (none, or erased). */
  description: string | null;
  /** A photo was attached. The photo itself stays in the private bucket. */
  hadPhoto: boolean;
  reportedAt: Date | null;
}

export interface OrderIssueErasureResult {
  /** Reports of this consumer whose text was cleared by this call. */
  reports: number;
  photosDeleted: number;
  /** Photos the bucket refused to delete: their path is kept so a re-run finishes them. */
  photosKept: number;
}

export interface PrivateUploadSweepResult {
  /** Photos stored by a request that never stored its report, now deleted. */
  orphansDeleted: number;
  /** Intents whose report was stored after all: nothing to delete. */
  intentsSettled: number;
  /** Closed accounts whose erasure was finished by this sweep. */
  erasuresCompleted: number;
  /** Work the sweep could not do this time; the next one tries again. */
  failures: number;
}

/** Bounded like the other export readers in PrivacyComplianceService. */
const EXPORT_LIMIT = 10_000;

/**
 * An intent older than this belongs to a request that is over: the upload has
 * its own 60 s timeout on the phone and the request cannot outlive it by
 * minutes. Younger intents may still be in flight and are left alone.
 */
export const PRIVATE_UPLOAD_INTENT_STALE_MS = 15 * 60 * 1000;

const SWEEP_BATCH = 100;

/** Authors looked up per users query in the closed-account pass. */
const AUTHOR_LOOKUP_CHUNK = 500;

/** Accounts with no one behind them: their report data is erased. */
const CLOSED_STATUSES: ReadonlySet<string> = new Set<string>([
  UserStatus.DELETED,
  UserStatus.ANONYMIZED,
]);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The consumer's personal data in issue reports: the free text and the photo.
 *
 * Erasure keeps the report row (support and audit need to know a problem was
 * reported on that order, by whom is the opaque `consumerId`, as orders keep
 * `customerId`), but deletes the photo from the private bucket and clears the
 * text. Idempotent: a photo the bucket refused keeps its path and is retried
 * by the next call; Supabase answers a delete of a missing object without an
 * error.
 *
 * The hourly sweep finishes what a request could not: photos uploaded by a
 * request that died before storing its report, and erasures that failed or
 * raced a report being stored.
 */
@Injectable()
export class OrderIssuesPrivacyService {
  private readonly logger = new Logger(OrderIssuesPrivacyService.name);

  constructor(
    @InjectModel(OrderIssue.name) private readonly issueModel: Model<OrderIssue>,
    @InjectModel(Order.name) private readonly orderModel: Model<Order>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(PrivateUploadIntent.name)
    private readonly intentModel: Model<PrivateUploadIntent>,
    private readonly storage: SupabaseStorageService,
    private readonly sentry: SentryService,
  ) {}

  /** The consumer's reports for a data export: no signed link, no support fields. */
  async exportForConsumer(userId: string): Promise<OrderIssueExportRow[]> {
    if (!Types.ObjectId.isValid(userId)) {
      return [];
    }
    const issues = await this.issueModel
      .find({ consumerId: new Types.ObjectId(userId) })
      .select('orderId reason status description photoPath createdAt')
      .sort({ createdAt: -1 })
      .limit(EXPORT_LIMIT)
      .lean();
    if (issues.length === 0) {
      return [];
    }
    // One read for every order number, not one per report.
    const orders = await this.orderModel
      .find({ _id: { $in: issues.map(issue => issue.orderId) } })
      .select('orderNumber')
      .lean();
    const numbers = new Map(orders.map(order => [order._id.toString(), order.orderNumber]));
    return issues.map(issue => ({
      orderNumber: numbers.get(issue.orderId.toString()) ?? null,
      reason: issue.reason,
      status: issue.status,
      description: issue.description ?? null,
      hadPhoto: typeof issue.photoPath === 'string' && issue.photoPath !== '',
      reportedAt: issue.createdAt ?? null,
    }));
  }

  /** Deletes the consumer's report photos and clears their text. See the class comment. */
  async eraseForConsumer(userId: string): Promise<OrderIssueErasureResult> {
    if (!Types.ObjectId.isValid(userId)) {
      return { reports: 0, photosDeleted: 0, photosKept: 0 };
    }
    const consumerId = new Types.ObjectId(userId);

    const withPhotos = await this.issueModel
      .find({ consumerId, photoPath: { $type: 'string' } })
      .select('photoPath')
      .lean();
    const deleted: Types.ObjectId[] = [];
    for (const issue of withPhotos) {
      const path = issue.photoPath as string;
      try {
        await this.storage.deletePrivateObject(path);
        deleted.push(issue._id);
      } catch (error) {
        this.logger.error(
          `Erasure for consumer ${userId}: photo ${path} not deleted, path kept so a re-run finishes it: ${messageOf(error)}`,
        );
      }
    }
    if (deleted.length > 0) {
      await this.issueModel.updateMany({ _id: { $in: deleted } }, { $set: { photoPath: null } });
    }

    const cleared = await this.issueModel.updateMany(
      { consumerId, consumerDataErasedAt: null },
      { $set: { description: null, consumerDataErasedAt: new Date() } },
    );

    const result: OrderIssueErasureResult = {
      reports: cleared.matchedCount,
      photosDeleted: deleted.length,
      photosKept: withPhotos.length - deleted.length,
    };
    if (result.reports > 0 || result.photosDeleted > 0) {
      this.logger.log(
        `Erased issue-report data for consumer ${userId}: ${result.reports} report(s), ${result.photosDeleted} photo(s) deleted, ${result.photosKept} kept`,
      );
    }
    return result;
  }

  /**
   * Called right after a report is stored. If its author's account is closed
   * or gone (the erasure ran before this report existed), erase now. A report
   * stored in the instant between an erasure and the account row's removal
   * (complete deletion) still finds the account here; the hourly sweep, which
   * treats a missing account as closed, erases it then.
   */
  async eraseIfConsumerClosed(consumerId: Types.ObjectId): Promise<boolean> {
    const consumer = await this.userModel.findById(consumerId).select('status').lean();
    if (consumer !== null && !CLOSED_STATUSES.has(consumer.status)) {
      return false;
    }
    await this.eraseForConsumer(consumerId.toString());
    return true;
  }

  // ── Upload intents ───────────────────────────────────────────────────────

  /** Before the upload: the photo at `path` may be orphaned until settled. */
  async recordUploadIntent(path: string): Promise<void> {
    await this.intentModel.create({ path });
  }

  /**
   * The report referencing `path` is stored, or the photo is deleted again:
   * nothing is left to clean. Best effort; an intent left behind is settled
   * by the sweep, which sees the report or deletes an already-missing object.
   */
  async settleUploadIntent(path: string): Promise<void> {
    try {
      await this.intentModel.deleteOne({ path });
    } catch (error) {
      this.logger.warn(
        `Upload intent ${path} not removed, the sweep settles it: ${messageOf(error)}`,
      );
    }
  }

  // ── Sweep ────────────────────────────────────────────────────────────────

  /**
   * One pass: stale upload intents, then report data whose author's account
   * is closed or gone. Each item is isolated, so one failure never stops the
   * rest; failures are counted, logged, and reported to Sentry once per pass
   * under one fingerprint.
   */
  async sweep(now: Date = new Date()): Promise<PrivateUploadSweepResult> {
    const result: PrivateUploadSweepResult = {
      orphansDeleted: 0,
      intentsSettled: 0,
      erasuresCompleted: 0,
      failures: 0,
    };
    await this.sweepIntents(now, result);
    await this.sweepClosedAccounts(result);

    if (result.failures > 0) {
      this.sentry.captureMessage(
        `Private upload sweep: ${result.failures} item(s) not cleaned, retried next hour`,
        'warning',
        { privateUploadSweep: { ...result } },
        ['private-upload-sweep-failures'],
      );
    }
    return result;
  }

  private async sweepIntents(now: Date, result: PrivateUploadSweepResult): Promise<void> {
    let intents: Array<{ _id: Types.ObjectId; path: string }>;
    try {
      intents = await this.intentModel
        .find({ createdAt: { $lte: new Date(now.getTime() - PRIVATE_UPLOAD_INTENT_STALE_MS) } })
        .sort({ createdAt: 1 })
        .limit(SWEEP_BATCH)
        .select('path')
        .lean();
    } catch (error) {
      this.logger.error(`Private upload sweep: intents not read: ${messageOf(error)}`);
      result.failures++;
      return;
    }
    if (intents.length === 0) {
      return;
    }

    let referenced: Set<string>;
    try {
      const reports = await this.issueModel
        .find({ photoPath: { $in: intents.map(intent => intent.path) } })
        .select('photoPath')
        .lean();
      referenced = new Set(reports.map(report => report.photoPath as string));
    } catch (error) {
      this.logger.error(`Private upload sweep: reports not read: ${messageOf(error)}`);
      result.failures++;
      return;
    }

    for (const intent of intents) {
      try {
        if (referenced.has(intent.path)) {
          result.intentsSettled++;
        } else {
          // No report references it: the request that uploaded it died first.
          await this.storage.deletePrivateObject(intent.path);
          result.orphansDeleted++;
          this.logger.log(`Deleted orphan photo ${intent.path}`);
        }
        await this.intentModel.deleteOne({ _id: intent._id });
      } catch (error) {
        result.failures++;
        this.logger.error(
          `Private upload sweep: ${intent.path} not cleaned, kept for the next pass: ${messageOf(error)}`,
        );
      }
    }
  }

  /**
   * Starts from the reports, not the users: an account row can be gone
   * (complete deletion, admin hard delete, the 30-day archive), and a pass
   * that started from users would never see its reports again.
   * - a report already erased whose photo the bucket refused: retried;
   * - a report not yet erased whose author is closed (DELETED, ANONYMIZED)
   *   or missing: erased.
   * Served by `{ consumerDataErasedAt: 1, consumerId: 1 }` and the users _id.
   */
  private async sweepClosedAccounts(result: PrivateUploadSweepResult): Promise<void> {
    let consumerIds: Types.ObjectId[];
    try {
      const [keptPhotos, unerased] = await Promise.all([
        this.issueModel.distinct('consumerId', {
          consumerDataErasedAt: { $ne: null },
          photoPath: { $type: 'string' },
        }) as Promise<Types.ObjectId[]>,
        this.issueModel.distinct('consumerId', { consumerDataErasedAt: null }) as Promise<
          Types.ObjectId[]
        >,
      ]);
      const closed = await this.closedOrMissing(unerased);
      const unique = new Map<string, Types.ObjectId>();
      for (const id of [...keptPhotos, ...closed]) {
        unique.set(id.toString(), id);
      }
      consumerIds = [...unique.values()];
    } catch (error) {
      this.logger.error(`Private upload sweep: closed accounts not read: ${messageOf(error)}`);
      result.failures++;
      return;
    }

    for (const consumerId of consumerIds) {
      try {
        const erased = await this.eraseForConsumer(consumerId.toString());
        if (erased.photosKept > 0) {
          result.failures++;
        } else {
          result.erasuresCompleted++;
        }
      } catch (error) {
        result.failures++;
        this.logger.error(
          `Private upload sweep: erasure for consumer ${consumerId.toString()} failed, retried next pass: ${messageOf(error)}`,
        );
      }
    }
  }

  /** The ids among `ids` whose account is closed or no longer exists. */
  private async closedOrMissing(ids: Types.ObjectId[]): Promise<Types.ObjectId[]> {
    const closed: Types.ObjectId[] = [];
    for (let i = 0; i < ids.length; i += AUTHOR_LOOKUP_CHUNK) {
      const chunk = ids.slice(i, i + AUTHOR_LOOKUP_CHUNK);
      const users = await this.userModel
        .find({ _id: { $in: chunk } })
        .select('status')
        .lean();
      const statuses = new Map(users.map(u => [String(u._id), String(u.status)]));
      for (const id of chunk) {
        const status = statuses.get(id.toString());
        if (status === undefined || CLOSED_STATUSES.has(status)) {
          closed.push(id);
        }
      }
    }
    return closed;
  }
}
