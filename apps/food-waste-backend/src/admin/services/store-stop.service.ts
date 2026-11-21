import type { OrderCancellationCode } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  Establishment,
  type EstablishmentDocument,
  type TradingStop,
} from '../../establishments/schemas/establishment.schema';
import { storeStopCode } from '../../establishments/utils/store-trading.util';
import {
  noticeLocale,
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

/** What settling a stop did. */
export interface StoreStopResult {
  offersWithdrawn: number;
  cancelled: StoreStopCancellation[];
  /** Orders that could not be cancelled; unchanged, the sweep tries again. */
  failed: string[];
}

/** The stored reason text of each order a stop cancels (the code says it for reports). */
const CANCELLATION_TEXT: Readonly<Record<OrderCancellationCode, string>> = {
  TRIAL_EXPIRED: 'The shop’s free trial ended',
  SUBSCRIPTION_EXPIRED: 'The shop’s subscription ended',
  STORE_SUSPENDED: 'The shop was suspended',
};

/** Stores settled per sweep run; the next run takes the rest. */
const SWEEP_BATCH = 50;

/**
 * What happens when a store stops trading, whatever stopped it: an admin
 * suspension, or the end of its trial or paid period (the scan).
 *
 * The stop is written on the store first (`tradingStop`), then settled:
 * its ACTIVE and SOLD_OUT offers are withdrawn, its open orders cancelled
 * unless an admin chose to keep them, each customer is told in their
 * language, and `settledAt` is stamped. A crash part way leaves the stop
 * unsettled, and `settlePending` (the store-stop sweep) finishes it. Every
 * step is idempotent: the offer update matches only live offers, each order
 * claim matches only open orders, and a customer is told only by the call
 * whose claim cancelled their order.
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
  ) {}

  /**
   * Records the stop on the store, replacing any earlier one, then settles
   * it. The record must succeed (it throws otherwise); a settle failure is
   * logged and left to the sweep, so the caller's own change stands.
   */
  async stop(
    establishmentId: string,
    stop: Omit<TradingStop, 'settledAt'>,
  ): Promise<StoreStopResult> {
    await this.establishmentModel
      .updateOne({ _id: new Types.ObjectId(establishmentId) }, { $set: { tradingStop: stop } })
      .exec();
    try {
      const result = await this.settle(establishmentId);
      return result ?? { offersWithdrawn: 0, cancelled: [], failed: [] };
    } catch (error) {
      this.logger.error(
        `Store ${establishmentId} stopped; settling it failed and the sweep will finish it`,
        error instanceof Error ? error.stack : String(error),
      );
      return { offersWithdrawn: 0, cancelled: [], failed: [] };
    }
  }

  /**
   * Settles the store's stop, if it has one not yet settled. Null when there
   * was nothing to do: no stop, already settled, or the store trades again
   * (reactivated, trial extended, paid) - then the stop is removed and
   * nothing is cancelled.
   */
  async settle(establishmentId: string): Promise<StoreStopResult | null> {
    const id = new Types.ObjectId(establishmentId);
    const store = await this.establishmentModel
      .findById(id)
      .select('name status subscriptionStatus trialEndsAt subscriptionExpiresAt tradingStop')
      .lean<
        Pick<
          Establishment,
          | 'name'
          | 'status'
          | 'subscriptionStatus'
          | 'trialEndsAt'
          | 'subscriptionExpiresAt'
          | 'tradingStop'
        >
      >()
      .exec();
    const stop = store?.tradingStop;
    if (!store || !stop || stop.settledAt) {
      return null;
    }
    // Compare-and-set on `at`: a newer stop recorded meanwhile is its own.
    const thisStop = { _id: id, 'tradingStop.at': stop.at };
    if (storeStopCode(store) === null) {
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
    const { cancelled, failed } = stop.cancelOpenOrders
      ? await this.ordersService.cancelOpenOrdersOfStore(establishmentId, {
          code: stop.code,
          reason,
        })
      : { cancelled: [], failed: [] };

    await this.notifyCustomers(store.name, cancelled);

    if (failed.length === 0) {
      await this.establishmentModel
        .updateOne(
          { ...thisStop, 'tradingStop.settledAt': { $exists: false } },
          { $set: { 'tradingStop.settledAt': new Date() } },
        )
        .exec();
    }
    this.logger.log(
      `Store ${establishmentId} stopped (${stop.code}): ${offersWithdrawn} offer(s) withdrawn, ${cancelled.length} order(s) cancelled${
        failed.length > 0 ? `, ${failed.length} left for the sweep` : ''
      }`,
    );
    return { offersWithdrawn, cancelled, failed };
  }

  /** Settles every stop a crash or a failed order left unsettled. One store's failure never stops the rest. */
  async settlePending(): Promise<number> {
    const pending = await this.establishmentModel
      .find({ 'tradingStop.at': { $exists: true }, 'tradingStop.settledAt': { $exists: false } })
      .select('_id')
      .limit(SWEEP_BATCH)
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
      }
    }
    return settled;
  }

  /**
   * One push and one email per cancelled order, in the customer's language.
   * Queued (retried by the queue); a failure is logged and never undoes the
   * cancellation. Languages are read in one query.
   */
  private async notifyCustomers(
    storeName: string,
    cancelled: readonly StoreStopCancellation[],
  ): Promise<void> {
    if (cancelled.length === 0) {
      return;
    }
    const languages = new Map<string, unknown>();
    try {
      const customers = await this.userModel
        .find({
          _id: {
            $in: [...new Set(cancelled.map(c => c.customerId))].map(c => new Types.ObjectId(c)),
          },
        })
        .select('preferences.language')
        .lean<Array<{ _id: Types.ObjectId; preferences?: { language?: string } }>>()
        .exec();
      for (const customer of customers) {
        languages.set(customer._id.toString(), customer.preferences?.language);
      }
    } catch (error) {
      // English for everyone rather than no notice at all.
      this.logger.warn(
        'Could not read the customers’ languages; notices go out in English',
        error instanceof Error ? error.message : String(error),
      );
    }

    for (const order of cancelled) {
      const copy = storeStoppedOrderCancelledCopy(noticeLocale(languages.get(order.customerId)), {
        storeName,
        orderNumber: order.orderNumber,
        refunded: order.refunded,
      });
      for (const type of [NotificationType.PUSH, NotificationType.EMAIL]) {
        try {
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
        } catch (error) {
          this.logger.error(
            `Could not queue the ${type} notice for cancelled order ${order.orderId}`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }
}
