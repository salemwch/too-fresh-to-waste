import type { OrderCancellationCode } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { SYSTEM_ACTOR_EMAIL, SYSTEM_ACTOR_ID } from '../../common/constants/system-actor.constant';
import {
  Establishment,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  ADMIN_STOP_STATUSES,
  newTradingStop,
  storeStopCode,
} from '../../establishments/utils/store-trading.util';
import {
  noticeLocale,
  storeStoppedDriverOrderCancelledCopy,
  storeStoppedOrderCancelledCopy,
} from '../../notifications/i18n/notification-copy';
import { NotificationService } from '../../notifications/services/notification.service';
import { CacheService } from '../../common/services/cache.service';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { forgetStoreReads } from '../../establishments/utils/forget-store-reads.util';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../../notifications/types/notification.types';
import { OffersService } from '../../offers/offers.service';
import { OrdersService, type StoreStopCancellation } from '../../orders/order.service';
import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import { AdminAction } from '../interfaces/admin-analytics.interface';
import { AdminAuditService } from './admin-audit.service';

/** What settling a stop did. */
export interface StoreStopResult {
  offersWithdrawn: number;
  cancelled: StoreStopCancellation[];
  /** Orders that could not be cancelled; unchanged, the sweep tries again. */
  failed: string[];
}

/**
 * Who audits what a settle cancels. `caller`: a request that writes its own
 * audit entry with the result (the admin status change), so the settle adds
 * none. `system` (the scan, the sweep, the scheduled reactivation): the
 * settle writes one entry under the system actor when it cancels an order.
 */
export type StoreStopAudit = 'caller' | 'system';

export interface StoreStopSettleOptions {
  audit?: StoreStopAudit;
}

/** The stored reason text of each order a stop cancels (the code says it for reports). */
const CANCELLATION_TEXT: Readonly<Record<OrderCancellationCode, string>> = {
  TRIAL_EXPIRED: 'The shop’s free trial ended',
  SUBSCRIPTION_EXPIRED: 'The shop’s subscription ended',
  STORE_SUSPENDED: 'The shop was suspended',
};

/** Stores settled per sweep run; the next run takes the rest. */
const SWEEP_BATCH = 50;

/** Owed notices told per sweep run, oldest first; the next run takes the rest. */
const NOTICE_BATCH = 100;

type NoticeRecipient = 'customer' | 'driver';

/**
 * The Bull job id of one channel of one order's notice to one recipient.
 * Deterministic, so queueing a notice again (a run that crashed after
 * queueing, before the order was stamped) adds no second job while the
 * first is kept (`NotificationService.enqueueNotification`). Hyphens only.
 */
export const storeStopNoticeJobId = (
  orderId: string,
  recipient: NoticeRecipient,
  type: NotificationType,
): string => `store-stop-${orderId}-${recipient}-${type}`;

/** One owed notice and the name of the store it is about. */
interface NoticeToTell {
  order: StoreStopCancellation;
  storeName: string;
}

/**
 * The store fields `storeStopCode` reads, with the stop itself. The owner
 * hold (`ownerHold`) is left out on purpose: it is not a stop. A stop cancels
 * and refunds the store's open orders; the hold keeps every booked order
 * (owner, 2026-12-05) and only takes the offers off sale.
 */
const TRADING_FIELDS = 'status subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop';
type TradingFields = Pick<
  Establishment,
  'status' | 'subscriptionStatus' | 'trialEndsAt' | 'subscriptionExpiresAt' | 'tradingStop'
>;

/**
 * Every read here sees soft-deleted stores too (the schema's find hook
 * leaves them out): a store deleted with open orders is stopped like any
 * other, so its orders are cancelled, refunded and told.
 */
const WITH_DELETED = { includeDeleted: true } as const;

/** A settle that did nothing yet; filled as it works. */
const nothingDone = (): StoreStopResult => ({ offersWithdrawn: 0, cancelled: [], failed: [] });

/**
 * What happens when a store stops trading, whatever stopped it: an admin
 * suspension, closure or rejection, the end of its trial or paid period (the
 * scan), or a store found stopped with no record (the sweep).
 *
 * The stop is written on the store first (`tradingStop`, in the same write as
 * the change that stopped it), then settled: its ACTIVE and SOLD_OUT offers
 * are withdrawn, its open orders cancelled unless an admin chose to keep
 * them, each customer (and each driver it unassigns) is told in their
 * language, and `settledAt` is stamped. A crash part way leaves the stop
 * unsettled, and `settlePending` (the store-stop sweep) finishes it.
 *
 * Notices are owed on the order, not on the stop: the cancellation claim
 * marks the order `storeStopNoticePending`, so a notice survives a crash and
 * whatever then becomes of the stop (cleared by a reactivation, an extension
 * or a payment); `tellPendingNotices` tells them across stores. Each order's
 * notice is told under a lease (`storeStopNoticeClaimedAt`, compare-and-set
 * when absent or expired): every channel is queued under its own Bull job id
 * (`storeStopNoticeJobId`), and only then is the order stamped
 * `storeStopNoticeAt` and no longer owed. A channel that cannot be queued
 * gives the lease back; a run that crashed holding it leaves it to expire,
 * and the next run claims it again, its re-queued jobs a no-op in Bull while
 * the first ones are kept.
 *
 * Every step is idempotent: the offer update matches only live offers, each
 * order claim matches only open orders, each notice is stamped once.
 */
@Injectable()
export class StoreStopService {
  private readonly logger = new Logger(StoreStopService.name);

  constructor(
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly offersService: OffersService,
    private readonly ordersService: OrdersService,
    private readonly notificationService: NotificationService,
    private readonly auditService: AdminAuditService,
    private readonly cacheService: CacheService,
    private readonly storePages: StorePageRevalidationService,
  ) {}

  /**
   * Settles the stop the caller just recorded on the store, and never
   * throws: a failure is logged and the stop stays unsettled for the sweep,
   * so the caller's own change, its audit, its events and its notices still
   * happen. What it did before a failure is still returned (the orders it
   * cancelled are in the caller's audit). Used by the admin status change,
   * the scheduled reactivation, the trial / subscription scan and the admin
   * trial extension and payment.
   */
  async settleSafely(
    establishmentId: string,
    options: StoreStopSettleOptions = {},
  ): Promise<StoreStopResult> {
    const result = nothingDone();
    try {
      await this.run(establishmentId, options, result);
    } catch (error) {
      this.logger.error(
        `Store ${establishmentId} stopped; settling it failed and the sweep will finish it`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    return result;
  }

  /**
   * Settles the store's stop, if it has one not yet settled. Null when there
   * was nothing to do: no stop, already settled, or the store trades again
   * (reactivated, trial extended, paid) - then the customers of orders an
   * earlier run cancelled are still told, the stop is removed, and nothing
   * is cancelled.
   *
   * Re-checked while it works: before each order it cancels, the store is
   * read again, and the work stops once the store trades again or a newer
   * stop replaced this one (whose own settle decides for the orders left,
   * with its own choice). This stop is then left unsettled: the next sweep
   * drops it, or no longer finds it.
   *
   * Not settled while a cancellation failed or a notice was not told (it
   * could not be queued, or another run holds its lease): the sweep tries
   * again. Throws when a store write fails; what it cancelled before that
   * is audited all the same (`audit: 'system'`).
   */
  async settle(
    establishmentId: string,
    options: StoreStopSettleOptions = {},
  ): Promise<StoreStopResult | null> {
    const result = nothingDone();
    const settled = await this.run(establishmentId, options, result);
    return settled ? result : null;
  }

  /** `settle`, filling `result` as it goes, so a throw part way still reports what it did. */
  private async run(
    establishmentId: string,
    options: StoreStopSettleOptions,
    result: StoreStopResult,
  ): Promise<boolean> {
    const id = new Types.ObjectId(establishmentId);
    const store = await this.establishmentModel
      .findById(id)
      .setOptions(WITH_DELETED)
      .select(`name ${TRADING_FIELDS}`)
      .lean<TradingFields & Pick<Establishment, 'name'>>()
      .exec();
    const stop = store?.tradingStop;
    if (!store || !stop || stop.settledAt) {
      return false;
    }
    // Compare-and-set on `at`: a newer stop recorded meanwhile is its own.
    const thisStop = { _id: id, 'tradingStop.at': stop.at };
    if (storeStopCode(store) === null) {
      const untold = await this.notifyCancelled(establishmentId, store.name);
      if (untold > 0) {
        // Kept until everyone is told: the sweep comes back for them.
        await this.markTried(id);
        return false;
      }
      await this.establishmentModel.updateOne(thisStop, { $unset: { tradingStop: '' } }).exec();
      return false;
    }

    const reason =
      stop.code === 'STORE_SUSPENDED' && stop.reason?.trim()
        ? `${CANCELLATION_TEXT.STORE_SUSPENDED}: ${stop.reason.trim()}`
        : CANCELLATION_TEXT[stop.code];
    try {
      result.offersWithdrawn = await this.offersService.deactivateEstablishmentOffers(
        establishmentId,
        reason,
      );
      const stillStopped = async (): Promise<boolean> => {
        const current = await this.establishmentModel
          .findOne(thisStop)
          .setOptions(WITH_DELETED)
          .select(TRADING_FIELDS)
          .lean<TradingFields>()
          .exec();
        return current !== null && storeStopCode(current) !== null;
      };
      const { cancelled, failed, interrupted } = stop.cancelOpenOrders
        ? await this.ordersService.cancelOpenOrdersOfStore(
            establishmentId,
            { code: stop.code, reason },
            stillStopped,
          )
        : { cancelled: [], failed: [], interrupted: false };
      result.cancelled.push(...cancelled);
      result.failed.push(...failed);

      // Every cancelled order of the store nobody has told yet, this run's and
      // any a crashed run left, whatever this stop's own choice.
      const untold = await this.notifyCancelled(establishmentId, store.name);

      const summary = `Store ${establishmentId} stopped (${stop.code}): ${result.offersWithdrawn} offer(s) withdrawn, ${cancelled.length} order(s) cancelled`;
      if (interrupted) {
        this.logger.log(
          `${summary}; it trades again or a newer stop replaced this one, the other orders were left`,
        );
      } else if (failed.length > 0 || untold > 0) {
        // Tried and not finished: the sweep takes the least recently tried
        // store first, so one whose refunds keep failing never blocks the rest.
        await this.establishmentModel
          .updateOne(thisStop, { $set: { 'tradingStop.lastTriedAt': new Date() } })
          .exec();
        this.logger.error(
          `${summary}; left for the sweep: ${failed.length} order(s) not cancelled (${failed.join(', ')}), ${untold} notice(s) not told`,
        );
      } else {
        await this.establishmentModel
          .updateOne(
            { ...thisStop, 'tradingStop.settledAt': { $exists: false } },
            { $set: { 'tradingStop.settledAt': new Date() } },
          )
          .exec();
        this.logger.log(summary);
      }
    } finally {
      // Whatever happened after them, the orders cancelled are audited once.
      if ((options.audit ?? 'system') === 'system' && result.cancelled.length > 0) {
        await this.auditSystemSettle(establishmentId, stop.code, reason, result);
      }
    }
    return true;
  }

  /**
   * Settles every stop a crash or a failed order left unsettled, `limit` per
   * run. Never-tried stops first, then the least recently tried
   * (`tradingStop.lastTriedAt`), so stores whose orders keep failing cannot
   * take every slot of every run. One store's failure never stops the rest.
   */
  async settlePending(limit: number = SWEEP_BATCH): Promise<number> {
    const unsettled = {
      'tradingStop.at': { $exists: true },
      'tradingStop.settledAt': { $exists: false },
    };
    const pending = await this.establishmentModel
      .find(unsettled)
      .setOptions(WITH_DELETED)
      .select('_id')
      .sort({ 'tradingStop.lastTriedAt': 1, _id: 1 })
      .limit(limit)
      .lean()
      .exec();
    let settled = 0;
    for (const { _id } of pending) {
      try {
        if (await this.settle(_id.toString())) {
          settled++;
        }
      } catch (error) {
        this.logger.error(
          `Settling the stop of store ${_id.toString()} failed; the next sweep tries again`,
          error instanceof Error ? error.stack : String(error),
        );
        await this.markTried(_id);
      }
    }
    return settled;
  }

  /**
   * Records a stop on every store that is stopped (`storeStopCode`: an admin
   * status, a suspended subscription, a trial or paid period ended by the
   * clock) and has none, whoever stopped it: a writer that records none (the
   * version serving before stops were recorded, during a deploy), or a crash.
   * `{ code, at: now, cancelOpenOrders: true }`, compare-and-set on
   * `tradingStop` still absent, so a stop recorded meanwhile (an admin's
   * "keep the orders" choice among them) is never replaced; then settled.
   * `limit` per run, the next run takes the rest; converges on every deploy.
   *
   * @returns how many stops it recorded
   */
  async recordMissingStops(limit: number = SWEEP_BATCH): Promise<number> {
    const now = new Date();
    const stopped = await this.establishmentModel
      .find({
        tradingStop: { $exists: false },
        $or: [
          { status: { $in: [...ADMIN_STOP_STATUSES] } },
          { subscriptionStatus: 'suspended' },
          { subscriptionStatus: 'trial', trialEndsAt: { $lte: now } },
          {
            subscriptionStatus: 'paid',
            $or: [{ subscriptionExpiresAt: { $lte: now } }, { subscriptionExpiresAt: null }],
          },
        ],
      })
      .setOptions(WITH_DELETED)
      .select(`${TRADING_FIELDS} googlePlaceId publicSlug`)
      .sort({ _id: 1 })
      .limit(limit)
      .lean<
        Array<TradingFields & { _id: Types.ObjectId; googlePlaceId?: string; publicSlug?: string }>
      >()
      .exec();
    let recorded = 0;
    for (const store of stopped) {
      const code = storeStopCode(store, now);
      if (code === null) {
        // Unreachable by the filter: each arm is a stop.
        continue;
      }
      try {
        const written = await this.establishmentModel
          .updateOne(
            { _id: store._id, tradingStop: { $exists: false } },
            { $set: { tradingStop: newTradingStop(code, now) } },
          )
          .exec();
        if (written.modifiedCount !== 1) {
          continue;
        }
        recorded++;
        // The stop decides what its public page shows (`publicPageState`).
        await forgetStoreReads(
          { cacheService: this.cacheService, storePages: this.storePages, logger: this.logger },
          {
            id: store._id.toString(),
            googlePlaceId: store.googlePlaceId,
            publicSlug: store.publicSlug,
          },
        );
        this.logger.warn(
          `Store ${store._id.toString()} was stopped (${code}) with no stop recorded; recorded and settling`,
        );
        await this.settleSafely(store._id.toString());
      } catch (error) {
        this.logger.error(
          `Could not record the stop of store ${store._id.toString()}; the next sweep tries again`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return recorded;
  }

  /**
   * Tells the oldest `limit` owed notices of any store, whatever became of
   * its stop: one a reactivation, an extension or a payment cleared before
   * the sweep came back would otherwise never be told.
   *
   * @returns how many orders it told
   */
  async tellPendingNotices(limit: number = NOTICE_BATCH): Promise<number> {
    const pending = await this.ordersService.findPendingStoreStopNotices(limit);
    if (pending.length === 0) {
      return 0;
    }
    const names = await this.storeNames(pending.map(order => order.establishmentId));
    const { told } = await this.tell(
      pending.map(order => ({ order, storeName: names.get(order.establishmentId) ?? '' })),
    );
    return told;
  }

  /** Puts a stop not finished behind the others in the sweep's order; never throws. */
  private async markTried(id: Types.ObjectId): Promise<void> {
    try {
      await this.establishmentModel
        .updateOne(
          { _id: id, 'tradingStop.settledAt': { $exists: false } },
          { $set: { 'tradingStop.lastTriedAt': new Date() } },
        )
        .exec();
    } catch (error) {
      this.logger.error(
        `Could not mark the stop of store ${id.toString()} as tried`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * One audit entry, under the system actor, for what a settle no request
   * audits (the scan, the sweep, a scheduled reactivation) cancelled. Never
   * throws: the orders are cancelled either way, and the failure is logged.
   */
  private async auditSystemSettle(
    establishmentId: string,
    code: OrderCancellationCode,
    reason: string,
    result: StoreStopResult,
  ): Promise<void> {
    try {
      await this.auditService.logEstablishmentAction({
        adminId: SYSTEM_ACTOR_ID,
        adminEmail: SYSTEM_ACTOR_EMAIL,
        action: AdminAction.ESTABLISHMENT_SUSPENDED,
        establishmentId,
        newValue: {
          stopCode: code,
          offersWithdrawn: result.offersWithdrawn,
          cancelledOrders: result.cancelled.map(order => order.orderNumber),
          ordersLeftForSweep: result.failed,
        },
        reason,
        userAgent: 'store-stop-sweep',
      });
    } catch (error) {
      this.logger.error(
        `Could not audit the orders the stop of store ${establishmentId} cancelled`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * Tells every owed notice of this store (`tell`). Never throws: orders it
   * could not read count as untold, so the stop stays unsettled and the
   * cancellations already made are still audited.
   *
   * @returns how many orders are still untold (at least 1 when they could not be read)
   */
  private async notifyCancelled(establishmentId: string, storeName: string): Promise<number> {
    try {
      const untold = await this.ordersService.findUnnoticedStoreStopCancellations(establishmentId);
      const { left } = await this.tell(untold.map(order => ({ order, storeName })));
      return left;
    } catch (error) {
      this.logger.error(
        `Could not tell the customers of the cancelled orders of store ${establishmentId}; the sweep tries again`,
        error instanceof Error ? error.message : String(error),
      );
      return 1;
    }
  }

  /**
   * Tells each owed notice once: one push and one email to the customer, and
   * to the driver it unassigned, each in their language (read in one query).
   * Per order: the lease is claimed (null: another run holds it, or it was
   * told meanwhile; counted as left), every channel queued, and only then
   * the order stamped. A channel that cannot be queued gives the lease back;
   * a stamp that fails after queueing keeps it, to expire.
   */
  private async tell(notices: readonly NoticeToTell[]): Promise<{ told: number; left: number }> {
    if (notices.length === 0) {
      return { told: 0, left: 0 };
    }
    const languages = await this.languagesOf(
      notices.flatMap(({ order }) =>
        order.driverId ? [order.customerId, order.driverId] : [order.customerId],
      ),
    );

    let told = 0;
    let left = 0;
    for (const { order, storeName } of notices) {
      const claimedAt = await this.ordersService.claimStoreStopNotice(order.orderId);
      if (!claimedAt) {
        left++;
        continue;
      }
      try {
        await this.queueNotices(storeName, order, languages);
      } catch (error) {
        left++;
        this.logger.error(
          `Could not queue the notices of cancelled order ${order.orderId}; the next run sends them`,
          error instanceof Error ? error.message : String(error),
        );
        try {
          await this.ordersService.releaseStoreStopNotice(order.orderId, claimedAt);
        } catch (releaseError) {
          this.logger.error(
            `Could not give back the notice lease of order ${order.orderId}; it is sent once the lease runs out`,
            releaseError instanceof Error ? releaseError.message : String(releaseError),
          );
        }
        continue;
      }
      try {
        await this.ordersService.markStoreStopNoticeTold(order.orderId, claimedAt);
        told++;
      } catch (error) {
        left++;
        this.logger.error(
          `Queued the notices of cancelled order ${order.orderId} but could not stamp it; once its lease runs out it is queued again, a no-op in Bull while the jobs are kept`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return { told, left };
  }

  /** The name of each store; a store that cannot be found is left out. */
  private async storeNames(establishmentIds: readonly string[]): Promise<Map<string, string>> {
    const stores = await this.establishmentModel
      .find({ _id: { $in: [...new Set(establishmentIds)].map(e => new Types.ObjectId(e)) } })
      .setOptions(WITH_DELETED)
      .select('name')
      .lean<Array<{ _id: Types.ObjectId; name: string }>>()
      .exec();
    return new Map(stores.map(store => [store._id.toString(), store.name]));
  }

  /** The stored language of each user; English for everyone when they cannot be read. */
  private async languagesOf(userIds: readonly string[]): Promise<Map<string, unknown>> {
    const languages = new Map<string, unknown>();
    try {
      const users = await this.userModel
        .find({ _id: { $in: [...new Set(userIds)].map(u => new Types.ObjectId(u)) } })
        .select('preferences.language')
        .lean<Array<{ _id: Types.ObjectId; preferences?: { language?: string } }>>()
        .exec();
      for (const user of users) {
        languages.set(user._id.toString(), user.preferences?.language);
      }
    } catch (error) {
      // English for everyone rather than no notice at all.
      this.logger.warn(
        'Could not read the recipients’ languages; notices go out in English',
        error instanceof Error ? error.message : String(error),
      );
    }
    return languages;
  }

  /**
   * Queues one order's notices, each channel under its own job id; throws
   * when one cannot be queued. The driver's is an account notice
   * (DRIVER_ORDER_CANCELLED), so their preferences do not hold it back.
   */
  private async queueNotices(
    storeName: string,
    order: StoreStopCancellation,
    languages: ReadonlyMap<string, unknown>,
  ): Promise<void> {
    const copy = storeStoppedOrderCancelledCopy(noticeLocale(languages.get(order.customerId)), {
      storeName,
      orderNumber: order.orderNumber,
      refunded: order.refunded,
    });
    await this.queueBoth(order.orderId, 'customer', {
      trigger: NotificationTrigger.ORDER_CANCELLED,
      target: { userId: order.customerId },
      payload: {
        title: copy.title,
        body: copy.body,
        data: { trigger: NotificationTrigger.ORDER_CANCELLED, orderId: order.orderId },
      },
      priority: NotificationPriority.HIGH,
    });
    if (order.driverId) {
      const driverCopy = storeStoppedDriverOrderCancelledCopy(
        noticeLocale(languages.get(order.driverId)),
        { storeName, orderNumber: order.orderNumber },
      );
      await this.queueBoth(order.orderId, 'driver', {
        trigger: NotificationTrigger.DRIVER_ORDER_CANCELLED,
        target: { userId: order.driverId },
        payload: {
          title: driverCopy.title,
          body: driverCopy.body,
          data: { trigger: NotificationTrigger.DRIVER_ORDER_CANCELLED, orderId: order.orderId },
        },
        priority: NotificationPriority.HIGH,
      });
    }
  }

  /** One notice by push and by email, each under its own job id. */
  private async queueBoth(
    orderId: string,
    recipient: NoticeRecipient,
    notice: Omit<ISendNotificationRequest, 'type'>,
  ): Promise<void> {
    for (const type of [NotificationType.PUSH, NotificationType.EMAIL]) {
      await this.notificationService.enqueueNotification(
        { ...notice, type },
        { jobId: storeStopNoticeJobId(orderId, recipient, type) },
      );
    }
  }
}
