import { InjectQueue } from '@nestjs/bull';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bull';
import { Model, Types, isValidObjectId } from 'mongoose';

import { OrderStatus } from '@foodwaste/shared';

import { DEFAULT_DRIVER_MAX_RADIUS_METERS } from '../common/constants/dispatch.constant';
import { CacheService } from '../common/services/cache.service';
import { EventBusService } from '../common/services/event-bus/event-bus.service';
import { TimezoneUtil } from '../common/utils/timezone.util';
import { buildOrderCompletedEvent, idOf } from '../orders/utils/order-completed-event.util';
import { invalidateOrderStatsCaches } from '../orders/utils/order-stats-cache.util';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { AvailableOrdersQueryDto } from './dto/available-orders-query.dto';
import { OrderHistoryQueryDto } from './dto/order-history-query.dto';
import { DriverProfile, DriverProfileDocument } from './schemas/driver-profile.schema';
import type { StorePayLock } from '../orders/utils/commission-model.util';
import {
  CommissionService,
  type EstimateOrderInput,
} from '../payments/services/commission.service';
import { DriverNotificationsService } from './services/driver-notifications.service';
import { DriverReportsService, type ReportedPosition } from './services/driver-reports.service';
import { DriverTrailService } from './services/driver-trail.service';
import {
  DriverCashService,
  type DeliveryFailureReason,
  type DeliveryRecovery,
} from './services/driver-cash.service';
import {
  DELIVERY_TIMEOUT_JOB,
  DELIVERY_TIMEOUT_QUEUE,
  DeliveryTimeoutJobData,
} from './processors/delivery-timeout.constants';

import { appError } from '../common/errors';
/**
 * Statuses in which an order is "in the driver's hands" — the driver has
 * committed to it and no other driver may take it. Used both for the
 * concurrency guard and for active-order recovery.
 */
const DRIVER_ACTIVE_STATUSES: readonly OrderStatus[] = [
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
];

export interface DriverEarningsSummary {
  today: number;
  thisWeek: number;
  thisMonth: number;
  allTime: number;
  deliveriesToday: number;
  deliveriesAllTime: number;
  currency: 'TND';
}

/**
 * What the driver pays the store at pickup, and the part of the order that
 * goes to the store's settlement instead. `locked`: fixed for him since he
 * accepted (`order.storePayLock`); otherwise what accepting now would lock
 * (`CommissionService.quoteStorePay`).
 */
export interface StorePayView {
  payStore: number;
  settlement: number;
  locked: boolean;
}

/**
 * An order as the driver's pool, accept and active order answer it before
 * pickup: the stored order plus `storePay`, and `payMerchantEstimate` (the
 * same `payStore`) for apps from before the lock. After pickup the figure is
 * the frozen `driverInstruction.payMerchant`, so neither is sent.
 */
export type DriverOrderView = Record<string, unknown> & {
  payMerchantEstimate: number;
  storePay: StorePayView;
};

export interface PaginatedOrders {
  orders: OrderDocument[];
  total: number;
  page: number;
  limit: number;
}

@Injectable()
export class DriversService {
  private readonly logger = new Logger(DriversService.name);

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(DriverProfile.name)
    private readonly driverProfileModel: Model<DriverProfileDocument>,
    @InjectQueue(DELIVERY_TIMEOUT_QUEUE) private readonly deliveryTimeoutQueue: Queue,
    private readonly configService: ConfigService,
    private readonly driverNotifications: DriverNotificationsService,
    private readonly driverCash: DriverCashService,
    private readonly eventBus: EventBusService,
    private readonly cacheService: CacheService,
    private readonly commissionService: CommissionService,
    private readonly driverReports: DriverReportsService,
    private readonly driverTrail: DriverTrailService,
  ) {}

  private static readonly CUSTOMER_POPULATE = {
    path: 'customerId',
    select: 'firstName lastName phoneNumber',
  };

  /**
   * The store's name and nothing else: its commission balance and round are
   * its own business (owner, 2026-11-11), never a driver's.
   */
  private static readonly STORE_NAME_POPULATE = {
    path: 'establishmentId',
    select: 'name',
  };

  // ===========================================================================
  // Profile — availability and location
  // ===========================================================================

  /**
   * A DriverProfile is created by the admin alongside the user account, so a
   * missing profile means the account was provisioned incorrectly rather than
   * that the driver simply has not onboarded — surface it rather than silently
   * upserting a profile with empty CIN/address.
   */
  async getProfile(driverId: string): Promise<DriverProfileDocument> {
    const profile = await this.driverProfileModel.findOne({
      userId: new Types.ObjectId(driverId),
    });
    if (!profile) {
      throw new NotFoundException(appError('DRIVER_PROFILE_NOT_FOUND'));
    }
    return profile;
  }

  async setOnlineStatus(driverId: string, isOnline: boolean): Promise<DriverProfileDocument> {
    const profile = await this.driverProfileModel.findOneAndUpdate(
      { userId: new Types.ObjectId(driverId) },
      { $set: { isOnline, ...(isOnline ? { lastOnlineAt: new Date() } : {}) } },
      { new: true },
    );
    if (!profile) {
      throw new NotFoundException(appError('DRIVER_PROFILE_NOT_FOUND'));
    }

    this.logger.log(`Driver ${driverId} went ${isOnline ? 'online' : 'offline'}`);
    return profile;
  }

  /**
   * Location heartbeat from the driver app. Stored as GeoJSON [lng, lat] to
   * match the 2dsphere index. Fed by the app only while the driver is online.
   */
  async updateLocation(driverId: string, lat: number, lng: number): Promise<void> {
    // A raw driver write. It was written to get around the old inline
    // `lastKnownLocation` declaration, which stripped `coordinates`; the field
    // is now a proper GeoPoint sub-schema (schemas/geo-point.ts), and this
    // already writes exactly that shape.
    const result = await this.driverProfileModel.collection.updateOne(
      { userId: new Types.ObjectId(driverId) },
      {
        $set: {
          lastKnownLocation: { type: 'Point', coordinates: [lng, lat] },
          lastLocationAt: new Date(),
          updatedAt: new Date(),
        },
      },
    );
    if (result.matchedCount === 0) {
      throw new NotFoundException(appError('DRIVER_PROFILE_NOT_FOUND'));
    }

    /*
     * The held order's trail (admin report map). Evidence, never a gate: the
     * position is saved above, and a trail that cannot be written is logged,
     * not answered as a failed heartbeat.
     */
    try {
      await this.driverTrail.recordHeartbeat(driverId, { lat, lng });
    } catch (error) {
      this.logger.warn(
        `Trail point not recorded for driver ${driverId}: ${(error as Error).message}`,
      );
    }
  }

  // ===========================================================================
  // Order pool
  // ===========================================================================

  /**
   * The pool a driver may accept from.
   *
   * Returns empty (rather than throwing) when the driver is offline or already
   * carrying an order: both are normal states, not errors, and the app renders
   * a dedicated banner for each. Throwing here would turn an ordinary screen
   * refresh into an error toast.
   */
  async getAvailableOrders(
    query: AvailableOrdersQueryDto,
    driverId: string,
  ): Promise<DriverOrderView[]> {
    const { lat, lng, page = 1, limit = 20 } = query;

    const profile = await this.getProfile(driverId);
    if (!profile.isOnline) {
      return [];
    }

    if (await this.hasReachedConcurrencyLimit(driverId)) {
      return [];
    }

    const bufferMs =
      (this.configService.get<number>('DRIVER_PRE_DISPATCH_BUFFER_MINUTES') ?? 20) * 60_000;
    const maxRadius =
      this.configService.get<number>('DRIVER_MAX_RADIUS_METERS') ??
      DEFAULT_DRIVER_MAX_RADIUS_METERS;
    const now = new Date();

    let orders: OrderDocument[];
    try {
      orders = await this.orderModel
        .find({
          deliveryMode: 'delivery',
          status: OrderStatus.CONFIRMED,
          driverId: null,
          collectionStartTime: { $lte: new Date(now.getTime() + bufferMs) },
          collectionEndTime: { $gte: now },
          'establishmentAddress.coordinates': {
            $near: {
              $geometry: { type: 'Point', coordinates: [lng, lat] },
              $maxDistance: maxRadius,
            },
          },
        })
        .populate(DriversService.CUSTOMER_POPULATE)
        .populate(DriversService.STORE_NAME_POPULATE)
        .skip((page - 1) * limit)
        .limit(limit)
        .exec();
    } catch (err) {
      // $near requires a 2dsphere index. If the index is missing (e.g. fresh
      // database without syncIndexes), log the error and return empty rather
      // than surfacing a 500 to the driver app.
      this.logger.error('getAvailableOrders geo query failed — returning empty', err);
      return [];
    }

    return this.withStorePay(orders, now);
  }

  /**
   * Each order as JSON plus what the driver pays its store (`storePay`). An
   * order he holds answers its lock; the others are quoted from one batched
   * read of their stores (`quoteStorePay`). A Mongoose document would drop a
   * field its schema does not declare, hence the plain object.
   *
   * A quote is never a gate: an order whose store no longer exists (populated
   * as null) is quoted its subtotal without a read, and a failed read quotes
   * every order its subtotal and is logged, so the pool and the active order
   * still answer. Accepting locks the real figure either way.
   */
  private async withStorePay(
    orders: OrderDocument[],
    now: Date = new Date(),
  ): Promise<DriverOrderView[]> {
    const toQuote = orders.filter(order => !DriversService.heldLock(order));
    const inputs: EstimateOrderInput[] = toQuote.map(order => {
      // Populated: the store's `{ _id, name }`, or null once it was deleted.
      const storeId = idOf(order.establishmentId);
      return {
        orderId: order._id.toString(),
        establishmentId: storeId ? new Types.ObjectId(storeId) : null,
        subtotal: order.pricing.subtotal,
        controlledBy: order.paymentControl?.controlledBy,
      };
    });

    let quotes = new Map<string, StorePayLock>();
    if (inputs.length > 0) {
      try {
        quotes = await this.commissionService.quoteStorePay(inputs, now);
      } catch (error) {
        this.logger.error(
          `Store pay quote failed for ${inputs.length} order(s); quoting the subtotal: ${
            (error as Error).message
          }`,
        );
        quotes = this.commissionService.subtotalQuotes(inputs);
      }
    }
    return orders.map(order => {
      const lock = DriversService.heldLock(order);
      // Every order quoted has an entry (both calls' contract).
      const figure = lock ??
        quotes.get(order._id.toString()) ?? { payStore: order.pricing.subtotal, settlement: 0 };
      const storePay: StorePayView = {
        payStore: figure.payStore,
        settlement: figure.settlement,
        locked: lock !== undefined,
      };
      return {
        ...(order.toJSON() as Record<string, unknown>),
        payMerchantEstimate: storePay.payStore,
        storePay,
      };
    });
  }

  /**
   * The lock of an order a driver holds now. Only DRIVER_ASSIGNED counts: a
   * lock left on an order that moved on is history, never a figure to show.
   */
  private static heldLock(order: OrderDocument): OrderDocument['storePayLock'] {
    return order.status === OrderStatus.DRIVER_ASSIGNED ? order.storePayLock : undefined;
  }

  /**
   * The driver's in-progress order, if any. This is what lets the app recover
   * after a restart: DRIVER_ASSIGNED / OUT_FOR_DELIVERY orders are excluded
   * from the available pool, so without this endpoint an active delivery is
   * unreachable once the in-memory navigation param is gone.
   */
  async getActiveOrder(driverId: string): Promise<DriverOrderView | OrderDocument | null> {
    const order = await this.orderModel
      .findOne({
        driverId: new Types.ObjectId(driverId),
        status: { $in: DRIVER_ACTIVE_STATUSES },
      })
      .populate(DriversService.CUSTOMER_POPULATE)
      .populate(DriversService.STORE_NAME_POPULATE)
      .exec();

    if (order?.status !== OrderStatus.DRIVER_ASSIGNED) {
      // None, or picked up: `driverInstruction.payMerchant` is the figure now.
      return order;
    }
    const [view] = await this.withStorePay([order]);
    return view ?? null;
  }

  // ===========================================================================
  // Lifecycle transitions
  // ===========================================================================

  /**
   * CONFIRMED → DRIVER_ASSIGNED, with what the driver pays the store at pickup
   * locked for him (`DriverCashService.onAccept`), returned as `storePay`.
   *
   * The driver has committed to the order but has not collected the food yet;
   * OUT_FOR_DELIVERY is only reached via markPickedUp(). Two drivers racing for
   * the same order cannot both win — the loser gets the ConflictException.
   */
  async acceptOrder(orderId: string, driverId: string): Promise<DriverOrderView> {
    const profile = await this.getProfile(driverId);
    if (!profile.isOnline) {
      throw new ForbiddenException(appError('DRIVER_OFFLINE'));
    }

    if (await this.hasReachedConcurrencyLimit(driverId)) {
      throw new ConflictException(appError('DRIVER_BUSY'));
    }

    const claimed = await this.driverCash.onAccept(orderId, driverId);
    if (!claimed) {
      throw new ConflictException(appError('DRIVER_ORDER_TAKEN'));
    }
    const order = await claimed.populate(DriversService.CUSTOMER_POPULATE);

    await this.scheduleDeliveryTimeout(order._id.toString(), driverId);
    await this.clearOrderStats(order);
    void this.driverNotifications.notifyCustomerDriverAssigned(order);

    const [view] = await this.withStorePay([order]);
    return view as DriverOrderView;
  }

  /**
   * After any status move: clears the cached order figures of the order's
   * merchant, its customer and its point's managers (`invalidateOrderStatsCaches`;
   * a cache outage is logged there, never thrown).
   */
  private async clearOrderStats(order: OrderDocument): Promise<void> {
    await invalidateOrderStatsCaches(
      this.cacheService,
      idOf(order.merchantId),
      idOf(order.customerId),
      idOf(order.establishmentId),
    );
  }

  /**
   * DRIVER_ASSIGNED → OUT_FOR_DELIVERY. The food is now with the driver.
   *
   * In one transaction (DriverCashService.onMerchantPickup): the commission
   * decision, the merchant payment from the float, and the frozen
   * `driverInstruction` the app shows ("PAY MERCHANT: x TND"). The returned
   * order carries that instruction; it is never recalculated on re-open.
   */
  async markPickedUp(orderId: string, driverId: string): Promise<OrderDocument> {
    this.assertOrderId(orderId);
    await this.driverCash.onMerchantPickup(orderId, driverId);
    const order = await this.populatedOrder(orderId);
    await this.clearOrderStats(order);

    void this.driverNotifications.notifyCustomerOrderPickedUp(order);
    return order;
  }

  /**
   * OUT_FOR_DELIVERY → DELIVERED. Terminal success state.
   *
   * `deliveryCode` is the code the customer shows the driver at the door; only
   * the right one delivers. The full amount due is recorded as collected in
   * the same transaction as the status - see DriverCashService.onDelivered.
   *
   * A repeat by this driver with the right code returns the order and does
   * nothing else: the timeout, the notification and `order.completed` belong to
   * the call that delivered it.
   */
  async markDelivered(
    orderId: string,
    driverId: string,
    deliveryCode: string,
  ): Promise<OrderDocument> {
    this.assertOrderId(orderId);
    const deliveredNow = await this.driverCash.onDelivered(orderId, driverId, deliveryCode);
    const order = await this.populatedOrder(orderId);
    if (!deliveredNow) {
      return order;
    }

    await this.cancelDeliveryTimeout(orderId);
    await this.clearOrderStats(order);
    void this.driverNotifications.notifyCustomerOrderDelivered(order);
    await this.emitCompleted(order);

    return order;
  }

  /**
   * A delivered order is a completed sale, exactly like a confirmed pickup:
   * loyalty points, the charity contribution and analytics all hang off this
   * event. It was never emitted here, so none of them happened for deliveries.
   *
   * After the transaction, like the pickup path, and never fatal: the delivery
   * is already recorded, and every listener is idempotent per order.
   */
  private async emitCompleted(order: OrderDocument): Promise<void> {
    try {
      await this.eventBus.emit(
        'order.completed',
        buildOrderCompletedEvent(order, order.deliveredAt ?? new Date()),
      );
    } catch (error) {
      this.logger.error(
        `Failed to emit order.completed for delivered order ${order._id.toString()}: ${
          (error as Error).message
        }`,
      );
    }
  }

  /**
   * OUT_FOR_DELIVERY → CANCELLED with a required reason and recovery status,
   * after the driver has already paid the merchant. See "Failed deliveries"
   * in the commission-settlement model.
   */
  async failDelivery(
    orderId: string,
    driverId: string,
    input: {
      reason: DeliveryFailureReason;
      recovery: DeliveryRecovery;
      notes?: string;
      position?: ReportedPosition;
    },
  ): Promise<OrderDocument> {
    this.assertOrderId(orderId);
    const { position, ...failure } = input;
    // The FAILURE row (admin reports) commits with the failure itself.
    await this.driverCash.onFailed(orderId, driverId, failure, async (failed, session) => {
      await this.driverReports.recordFailure(
        failed,
        driverId,
        {
          reason: failure.reason,
          ...(failure.notes ? { note: failure.notes } : {}),
          ...(position ? { position } : {}),
        },
        session,
      );
    });
    await this.cancelDeliveryTimeout(orderId);
    const order = await this.populatedOrder(orderId);
    await this.clearOrderStats(order);
    return order;
  }

  /** The driver's own cash position: float, what they owe, what they are owed. */
  async getCashSummary(driverId: string) {
    const report = await this.driverCash.reconciliation({ driverId });
    const summary = report.drivers[0] ?? null;
    return summary;
  }

  private assertOrderId(orderId: string): void {
    if (!isValidObjectId(orderId)) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
  }

  private async populatedOrder(orderId: string): Promise<OrderDocument> {
    const order = await this.orderModel
      .findById(orderId)
      .populate(DriversService.CUSTOMER_POPULATE);
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
    return order;
  }

  /**
   * Driver drops the order and it returns to the pool.
   *
   * Allowed from DRIVER_ASSIGNED only. Once the driver has collected the food
   * (OUT_FOR_DELIVERY) they hold the food and the cash, and the commission is
   * already applied, so handing the order to someone else would lose track of
   * both: the drop is refused with DRIVER_ALREADY_COLLECTED and the order goes
   * to ops instead - it shows as STALE_UNDELIVERED on the admin driver-cash
   * reconciliation. The unassignment is recorded.
   */
  async unassignOrder(orderId: string, driverId: string, reason?: string): Promise<OrderDocument> {
    const order = await this.releaseOrder(orderId, driverId, {
      auto: false,
      ...(reason ? { reason } : {}),
    });
    if (!order) {
      const collected = await this.orderModel
        .findOne({
          _id: new Types.ObjectId(orderId),
          driverId: new Types.ObjectId(driverId),
          status: OrderStatus.OUT_FOR_DELIVERY,
        })
        .select('_id status')
        .lean();
      if (collected) {
        throw new ConflictException(appError('DRIVER_ALREADY_COLLECTED'));
      }
      throw new NotFoundException(appError('DRIVER_ORDER_NOT_YOURS'));
    }

    await this.cancelDeliveryTimeout(orderId);
    return order;
  }

  /**
   * Called by the timeout processor when a driver accepted but never completed
   * the delivery. Silently no-ops if the order already moved on — the job and a
   * late manual delivery can race.
   */
  async autoUnassignOnTimeout(orderId: string, driverId: string): Promise<boolean> {
    const order = await this.releaseOrder(orderId, driverId, {
      auto: true,
      reason: 'Delivery not completed within the allowed time',
    });

    if (!order) {
      /*
       * Either the order moved on, or it is OUT_FOR_DELIVERY - which is never
       * auto-released: the merchant has been paid from the float and the food
       * is with this driver. Reconciliation flags it as a stale, undelivered
       * record for an admin instead.
       */
      return false;
    }

    this.logger.warn(`Auto-unassigned order ${orderId} from driver ${driverId} after timeout`);
    return true;
  }

  /**
   * Releases every assignment that is past its timeout, whether or not its
   * delayed job still exists.
   *
   * The delayed job (scheduleDeliveryTimeout) is the punctual path, but it
   * lives only in Redis: if Redis loses its data, the job is gone and the
   * order would sit with a silent driver forever. This sweep finds such orders
   * in MongoDB and releases them through autoUnassignOnTimeout, the same
   * atomic conditional update the job uses, so the two can never both act on
   * one order. OUT_FOR_DELIVERY is never selected (see releaseOrder).
   *
   * @returns how many orders were released
   */
  async releaseOverdueAssignments(now: Date = new Date()): Promise<number> {
    const timeoutMinutes = this.deliveryTimeoutMinutes();
    const cutoff = new Date(now.getTime() - timeoutMinutes * 60_000);

    const overdue = await this.orderModel
      .find({
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId: { $ne: null },
        driverAssignedAt: { $lte: cutoff },
      })
      .select('_id driverId')
      .limit(DriversService.OVERDUE_SWEEP_BATCH)
      .lean<{ _id: Types.ObjectId; driverId: Types.ObjectId }[]>()
      .exec();

    let released = 0;
    for (const order of overdue) {
      const orderId = order._id.toString();
      try {
        if (await this.autoUnassignOnTimeout(orderId, order.driverId.toString())) {
          released += 1;
          // The superseded delayed job keeps this order's id as its job id. Left
          // behind, it would make the next accept's add() a no-op (Bull keeps the
          // existing job), leaving the new assignment without its own punctual
          // timeout, and could release it early.
          await this.cancelDeliveryTimeout(orderId);
        }
      } catch (error) {
        // One failure must not stop the rest of the batch.
        this.logger.error(`Delivery timeout sweep failed for order ${orderId}:`, error);
      }
    }
    return released;
  }

  /**
   * DRIVER_DELIVERY_TIMEOUT_MINUTES as a positive number, else 60. Read by the
   * delayed job and the sweep alike. The env schema validates it at boot; this
   * keeps an empty or malformed value from meaning "release now" (an empty
   * string survived `?? 60` and made the cutoff the current time) or from
   * disabling the sweep with an Invalid Date.
   */
  private deliveryTimeoutMinutes(): number {
    const raw = Number(this.configService.get<number | string>('DRIVER_DELIVERY_TIMEOUT_MINUTES'));
    return Number.isFinite(raw) && raw > 0 ? raw : DriversService.DEFAULT_DELIVERY_TIMEOUT_MINUTES;
  }

  private static readonly DEFAULT_DELIVERY_TIMEOUT_MINUTES = 60;

  /** Bounded per run; the next run takes the rest. */
  private static readonly OVERDUE_SWEEP_BATCH = 200;

  /**
   * Single write path back to the pool, shared by the manual and automatic
   * unassign flows so the audit trail and the counter can never diverge.
   *
   * DRIVER_ASSIGNED only. Once the driver has collected the food
   * (OUT_FOR_DELIVERY) they have also paid the merchant from the TFTW float;
   * putting that order back in the pool would strand the payment and the food
   * with a driver who no longer "has" the order, and the next driver's pickup
   * would find the delivery's cash already recorded. After pickup, a driver who
   * cannot finish reports a failed delivery instead.
   */
  private async releaseOrder(
    orderId: string,
    driverId: string,
    context: { auto: boolean; reason?: string },
  ): Promise<OrderDocument | null> {
    const order = await this.orderModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(orderId),
          driverId: new Types.ObjectId(driverId),
          status: OrderStatus.DRIVER_ASSIGNED,
        },
        {
          $set: {
            status: OrderStatus.CONFIRMED,
            driverId: null,
          },
          // The lock was this driver's: the next one is quoted afresh.
          $unset: { driverAssignedAt: '', driverPickedUpAt: '', storePayLock: '' },
          $inc: { driverCancellationCount: 1 },
          $push: {
            driverUnassignments: {
              driverId: new Types.ObjectId(driverId),
              auto: context.auto,
              at: new Date(),
              ...(context.reason ? { reason: context.reason } : {}),
            },
          },
        },
        { new: true },
      )
      .populate(DriversService.CUSTOMER_POPULATE);

    if (order) {
      await this.clearOrderStats(order);
    }
    return order;
  }

  // ===========================================================================
  // History and earnings
  // ===========================================================================

  async getOrderHistory(driverId: string, query: OrderHistoryQueryDto): Promise<PaginatedOrders> {
    const { page = 1, limit = 20 } = query;
    const filter = {
      driverId: new Types.ObjectId(driverId),
      status: OrderStatus.DELIVERED,
    };

    const [orders, total] = await Promise.all([
      this.orderModel
        .find(filter)
        .sort({ deliveredAt: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(DriversService.CUSTOMER_POPULATE)
        .exec(),
      this.orderModel.countDocuments(filter),
    ]);

    return { orders, total, page, limit };
  }

  /**
   * Earnings roll-up for the driver dashboard.
   *
   * Uses `deliveredAt` (not createdAt) so an order placed yesterday and
   * delivered today counts toward today. Buckets are computed in a single
   * aggregation pass with $facet rather than four round trips.
   *
   * Today, this week (from Monday, the Tunisian working week) and this month
   * are Tunis days. They used to start at the server's midnight, which is UTC
   * in production, so from 00:00 to 01:00 in Tunis the dashboard still showed
   * yesterday, last week or last month.
   */
  async getEarningsSummary(driverId: string): Promise<DriverEarningsSummary> {
    const now = new Date();
    const startOfToday = TimezoneUtil.getStartOfDay(now);
    const startOfWeek = TimezoneUtil.getStartOfWeek(now);
    const startOfMonth = TimezoneUtil.getStartOfMonth(now);

    const sumEarnings = [
      { $group: { _id: null, total: { $sum: '$driverEarnings' }, count: { $sum: 1 } } },
    ];

    const [result] = await this.orderModel.aggregate<{
      today: Array<{ total: number; count: number }>;
      thisWeek: Array<{ total: number; count: number }>;
      thisMonth: Array<{ total: number; count: number }>;
      allTime: Array<{ total: number; count: number }>;
    }>([
      {
        $match: {
          driverId: new Types.ObjectId(driverId),
          status: OrderStatus.DELIVERED,
        },
      },
      {
        $facet: {
          today: [{ $match: { deliveredAt: { $gte: startOfToday } } }, ...sumEarnings],
          thisWeek: [{ $match: { deliveredAt: { $gte: startOfWeek } } }, ...sumEarnings],
          thisMonth: [{ $match: { deliveredAt: { $gte: startOfMonth } } }, ...sumEarnings],
          allTime: sumEarnings,
        },
      },
    ]);

    const round = (value: number): number => parseFloat(value.toFixed(3));
    const bucket = (rows: Array<{ total: number; count: number }> | undefined) =>
      rows?.[0] ?? { total: 0, count: 0 };

    const today = bucket(result?.today);
    const allTime = bucket(result?.allTime);

    return {
      today: round(today.total),
      thisWeek: round(bucket(result?.thisWeek).total),
      thisMonth: round(bucket(result?.thisMonth).total),
      allTime: round(allTime.total),
      deliveriesToday: today.count,
      deliveriesAllTime: allTime.count,
      currency: 'TND',
    };
  }

  // ===========================================================================
  // Internals
  // ===========================================================================

  /**
   * MVP carries one order at a time, matching what Uber Eats and Bolt Food do
   * for new couriers. Raising DRIVER_MAX_CONCURRENT_ORDERS is enough to allow
   * stacking later — no other code depends on the limit being 1.
   */
  private async hasReachedConcurrencyLimit(driverId: string): Promise<boolean> {
    const maxConcurrent = this.configService.get<number>('DRIVER_MAX_CONCURRENT_ORDERS') ?? 1;

    const activeCount = await this.orderModel.countDocuments({
      driverId: new Types.ObjectId(driverId),
      status: { $in: DRIVER_ACTIVE_STATUSES },
    });

    return activeCount >= maxConcurrent;
  }

  /**
   * The job id is the order id, which makes scheduling idempotent and lets
   * cancelDeliveryTimeout() find the job without storing a handle on the order.
   */
  private async scheduleDeliveryTimeout(orderId: string, driverId: string): Promise<void> {
    const timeoutMinutes = this.deliveryTimeoutMinutes();

    try {
      await this.deliveryTimeoutQueue.add(
        DELIVERY_TIMEOUT_JOB,
        { orderId, driverId } satisfies DeliveryTimeoutJobData,
        {
          jobId: orderId,
          delay: timeoutMinutes * 60_000,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    } catch (err) {
      // A queue outage must not block the driver from taking the order — the
      // order simply loses its automatic rescue and needs manual intervention.
      this.logger.error(`Failed to schedule delivery timeout for order ${orderId}`, err);
    }
  }

  private async cancelDeliveryTimeout(orderId: string): Promise<void> {
    try {
      const job = await this.deliveryTimeoutQueue.getJob(orderId);
      await job?.remove();
    } catch (err) {
      // A stale job that fires against a DELIVERED order is a no-op, so a
      // failed removal is harmless.
      this.logger.warn(`Failed to cancel delivery timeout for order ${orderId}`, err);
    }
  }
}
