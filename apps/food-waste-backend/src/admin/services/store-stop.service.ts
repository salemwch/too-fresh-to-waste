import type { OrderCancellationCode } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { SYSTEM_ACTOR_EMAIL, SYSTEM_ACTOR_ID } from '../../common/constants/system-actor.constant';
import {
  Establishment,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { storeStopCode } from '../../establishments/utils/store-trading.util';
import {
  noticeLocale,
  storeStoppedDriverOrderCancelledCopy,
  storeStoppedOrderCancelledCopy,
} from '../../notifications/i18n/notification-copy';
import { NotificationService } from '../../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../../notifications/types/notification.types';
import { OffersService } from '../../offers/offers.service';
import { OrdersService, type StoreStopCancellation } from '../../orders/order.service';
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

/** The store fields `storeStopCode` reads, with the stop itself. */
const TRADING_FIELDS = 'status subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop';
type TradingFields = Pick<
  Establishment,
  'status' | 'subscriptionStatus' | 'trialEndsAt' | 'subscriptionExpiresAt' | 'tradingStop'
>;

/** A settle that did nothing, or could not finish. */
const nothingDone = (): StoreStopResult => ({ offersWithdrawn: 0, cancelled: [], failed: [] });

/**
 * What happens when a store stops trading, whatever stopped it: an admin
 * suspension, closure or rejection, or the end of its trial or paid period
 * (the scan).
 *
 * The stop is written on the store first (`tradingStop`, in the same write as
 * the change that stopped it), then settled: its ACTIVE and SOLD_OUT offers
 * are withdrawn, its open orders cancelled unless an admin chose to keep
 * them, each customer (and each driver it unassigns) is told in their
 * language, and `settledAt` is stamped. A crash part way leaves the stop
 * unsettled, and `settlePending` (the store-stop sweep) finishes it. Every
 * step is idempotent: the offer update matches only live offers, each order
 * claim matches only open orders, and each notice is claimed on its order
 * (`storeStopNoticeAt`) before it is queued, so it goes once, and goes even
 * when the run that cancelled the order crashed before telling anyone.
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
  ) {}

  /**
   * Settles the stop the caller just recorded on the store, and never
   * throws: a failure is logged and the stop stays unsettled for the sweep,
   * so the caller's own change, its audit, its events and its notices still
   * happen. Used by the admin status change, the scheduled reactivation and
   * the trial / subscription scan.
   */
  async settleSafely(
    establishmentId: string,
    options: StoreStopSettleOptions = {},
  ): Promise<StoreStopResult> {
    try {
      const result = await this.settle(establishmentId, options);
      return result ?? nothingDone();
    } catch (error) {
      this.logger.error(
        `Store ${establishmentId} stopped; settling it failed and the sweep will finish it`,
        error instanceof Error ? error.stack : String(error),
      );
      return nothingDone();
    }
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
   * Not settled while a cancellation failed or a notice could not be
   * queued: the sweep tries again.
   */
  async settle(
    establishmentId: string,
    options: StoreStopSettleOptions = {},
  ): Promise<StoreStopResult | null> {
    const id = new Types.ObjectId(establishmentId);
    const store = await this.establishmentModel
      .findById(id)
      .select(`name ${TRADING_FIELDS}`)
      .lean<TradingFields & Pick<Establishment, 'name'>>()
      .exec();
    const stop = store?.tradingStop;
    if (!store || !stop || stop.settledAt) {
      return null;
    }
    // Compare-and-set on `at`: a newer stop recorded meanwhile is its own.
    const thisStop = { _id: id, 'tradingStop.at': stop.at };
    if (storeStopCode(store) === null) {
      const untold = await this.notifyCancelled(establishmentId, store.name);
      if (untold > 0) {
        // Kept until everyone is told: the sweep comes back for them.
        await this.markTried(id);
        return null;
      }
      await this.establishmentModel.updateOne(thisStop, { $unset: { tradingStop: '' } }).exec();
      return null;
    }

    const reason =
      stop.code === 'STORE_SUSPENDED' && stop.reason?.trim()
        ? `${CANCELLATION_TEXT.STORE_SUSPENDED}: ${stop.reason.trim()}`
        : CANCELLATION_TEXT[stop.code];
    const offersWithdrawn = await this.offersService.deactivateEstablishmentOffers(
      establishmentId,
      reason,
    );
    const stillStopped = async (): Promise<boolean> => {
      const current = await this.establishmentModel
        .findOne(thisStop)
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

    // Every cancelled order of the store nobody has told yet, this run's and
    // any a crashed run left, whatever this stop's own choice.
    const untold = await this.notifyCancelled(establishmentId, store.name);

    const summary = `Store ${establishmentId} stopped (${stop.code}): ${offersWithdrawn} offer(s) withdrawn, ${cancelled.length} order(s) cancelled`;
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
        `${summary}; left for the sweep: ${failed.length} order(s) not cancelled (${failed.join(', ')}), ${untold} notice(s) not queued`,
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

    const result: StoreStopResult = { offersWithdrawn, cancelled, failed };
    if ((options.audit ?? 'system') === 'system' && cancelled.length > 0) {
      await this.auditSystemSettle(establishmentId, stop.code, reason, result);
    }
    return result;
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
   * Tells everyone an order of this store that a stop cancelled concerns
   * and who has not been told yet: one push and one email to the customer,
   * one push to the driver it unassigned, each in their language. Each
   * order's notice is claimed first (compare-and-set on the order), so two
   * runs never both send it; a notice that cannot be queued gives its claim
   * back for the next settle. Languages are read in one query.
   *
   * Never throws: orders it could not read or claim count as untold, so the
   * stop stays unsettled and the cancellations already made are still
   * audited.
   *
   * @returns how many orders are still untold (at least 1 when they could not be read)
   */
  private async notifyCancelled(establishmentId: string, storeName: string): Promise<number> {
    try {
      const left = await this.tellUntold(establishmentId, storeName);
      return left;
    } catch (error) {
      this.logger.error(
        `Could not tell the customers of the cancelled orders of store ${establishmentId}; the sweep tries again`,
        error instanceof Error ? error.message : String(error),
      );
      return 1;
    }
  }

  private async tellUntold(establishmentId: string, storeName: string): Promise<number> {
    const untold = await this.ordersService.findUnnoticedStoreStopCancellations(establishmentId);
    if (untold.length === 0) {
      return 0;
    }
    const languages = await this.languagesOf(
      untold.flatMap(order =>
        order.driverId ? [order.customerId, order.driverId] : [order.customerId],
      ),
    );

    let left = 0;
    for (const order of untold) {
      const claimedAt = await this.ordersService.claimStoreStopNotice(order.orderId);
      if (!claimedAt) {
        continue;
      }
      try {
        await this.queueNotices(storeName, order, languages);
      } catch (error) {
        left++;
        this.logger.error(
          `Could not queue the notices of cancelled order ${order.orderId}; the next settle sends them`,
          error instanceof Error ? error.message : String(error),
        );
        try {
          await this.ordersService.releaseStoreStopNotice(order.orderId, claimedAt);
        } catch (releaseError) {
          this.logger.error(
            `Could not give back the notice claim of order ${order.orderId}; its notice is lost`,
            releaseError instanceof Error ? releaseError.message : String(releaseError),
          );
        }
      }
    }
    return left;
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

  /** Queues one order's notices; throws when one cannot be queued. */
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
    for (const type of [NotificationType.PUSH, NotificationType.EMAIL]) {
      await this.notificationService.queueNotification({
        type,
        trigger: NotificationTrigger.ORDER_CANCELLED,
        target: { userId: order.customerId },
        payload: {
          title: copy.title,
          body: copy.body,
          data: { trigger: NotificationTrigger.ORDER_CANCELLED, orderId: order.orderId },
        },
        priority: NotificationPriority.HIGH,
      });
    }
    if (order.driverId) {
      const driverCopy = storeStoppedDriverOrderCancelledCopy(
        noticeLocale(languages.get(order.driverId)),
        { storeName, orderNumber: order.orderNumber },
      );
      await this.notificationService.queueNotification({
        type: NotificationType.PUSH,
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
}
