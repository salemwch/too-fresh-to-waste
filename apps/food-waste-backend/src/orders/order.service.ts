import * as crypto from 'crypto';

import {
  DEFAULT_CURRENCY,
  ORDER_GRACE_PERIOD_MS,
  UserRole,
  canCancelPaidOrder,
  type OrderCancellationCode,
} from '@foodwaste/shared';
import { InjectQueue } from '@nestjs/bull';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  InternalServerErrorException,
  Logger,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bull';
import { Model, Types, ClientSession, FlattenMaps, PipelineStage } from 'mongoose';

import { buildOrderCompletedEvent, idOf } from './utils/order-completed-event.util';
import {
  MAX_FAILED_CODE_ATTEMPTS,
  isLockedAfterAttempt,
  recordFailedCodeAttempt,
} from './utils/failed-code-attempt.util';
import { invalidateOrderStatsCaches } from './utils/order-stats-cache.util';
import { DELIVERY_CODE_PROJECTION } from './utils/consumer-order-view';
import { announceOrderCreated } from './utils/order-created-event.util';
import { pickupReminderAt } from './services/pickup-reminder.service';
import { EventBusService } from '../common/services/event-bus/event-bus.service';
import { AppLoggerService } from '../common/services/logger.service';
import { CacheService } from '../common/services/cache.service';
import { haversineKm } from '../common/utils/geo.util';
import { perfLog, perfStart } from '../common/utils/perf-log.util';

import {
  DEFAULT_DRIVER_SHARE,
  calculateDeliveryEconomics,
  calculateFoodRevenueSplit,
  calculateOrderPricing,
} from './utils/order-pricing.util';
import { releaseReservation, type SoldOutTransition } from './utils/offer-inventory.util';
import { assertCancellableBeforePickup, claimCancellation } from './utils/order-cancellation.util';
import { isDuplicateIdempotencyKey, orderRequestFingerprint } from './utils/order-idempotency.util';
import { pickupSlotInstant } from './utils/pickup-time.util';
import {
  assertPaymentMatchesFulfilment,
  resolvePaymentControl,
} from './utils/payment-control.util';
import {
  ORDER_LIST_FIELDS,
  ORDER_DETAIL_FIELDS,
  ORDER_COMMISSION_FIELD,
} from '../common/utils/query-optimization.util';
import { RegexSecurityUtil, type WordCondition } from '../common/utils/regex-security.util';
import {
  DELIVERY_ORDER_CREATED,
  DeliveryOrderCreatedEvent,
} from '../drivers/listeners/delivery-order.events';
import {
  Establishment,
  EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import {
  establishmentScopeMatch,
  resolveEstablishmentScope,
  type EstablishmentScope,
} from '../establishments/utils/establishment-scope.util';
import { storeStopCode } from '../establishments/utils/store-trading.util';
import { NotificationService } from '../notifications/services/notification.service';
import { NotificationTrigger } from '../notifications/types/notification.types';
import { Offer, OfferDocument, OfferStatus } from '../offers/schemas/offer.schema';
import { syncSoldOutStatus } from '../offers/utils/offer-stock-status.util';
import { Payment, PaymentDocument, PaymentStatus } from '../payments/schemas/payment.schema';
import {
  KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES,
  paymentExpiresAtFor,
} from '../payments/constants/payment-timeout.constant';
import { KonnectOrderService } from '../payments/services/konnect-order.service';
import {
  REFUND_CASE_OPENED,
  type RefundCaseOpenedEvent,
} from '../order-issues/order-issues.events';
import { CommissionService } from '../payments/services/commission.service';
import { PayoutService } from '../payments/services/payout.service';
import { RefundService } from '../payments/services/refund.service';
import { PaymentAttempt } from '../payments/schemas/payment-attempt.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { WebSocketService } from '../websocket/websocket.service';

import {
  CreateOrderDto,
  ConfirmPickupDto,
  UpdateOrderStatusDto,
  CancelOrderDto,
  OrderQueryDto,
} from './DTO/create-order.dto';
import {
  Order,
  OrderDocument,
  OrderStatus,
  PaymentStatus as OrderPaymentStatus,
  type OrderItem,
} from './schemas/order.schema';
import { itemImpactOf } from '../analytics/utils/item-impact.util';
import { offerCopiesOf } from './utils/order-item-copies.util';
import {
  STORE_STOP_NOTICE_LEASE_MS,
  storeStopNoticeOf,
  type PendingStoreStopNotice,
  type StoreStopCancellation,
  type StoreStopNoticeSource,
} from './utils/store-stop-notice.util';

import { appError } from '../common/errors';
import {
  FeatureFlag,
  isFeatureEnabled,
  isKillSwitchOn,
  KillSwitch,
} from '../app-config/feature-flags';
/**
 * Lean result type for Order documents
 * Use this for results from .lean() queries to maintain type safety
 *
 * Note: When using .lean(), Mongoose returns POJO with FlattenMaps type.
 * We use 'unknown' for _id to accept both ObjectId and FlattenMaps variants.
 */
export type OrderLean = FlattenMaps<Order> & { _id: unknown };

// Core business interfaces for type safety
/** Options for `OrdersService.findById`. */
interface FindByIdOptions {
  /**
   * Loads `commission` (the merchant's frozen commission decision) alongside
   * the default projection. Pass `true` only when the caller already knows
   * the requester is MERCHANT, LOCATION_MANAGER or ADMIN - see
   * `ORDER_COMMISSION_FIELD` and `canSeeCommission` below.
   */
  includeCommission?: boolean;
  /**
   * The requester's point when they are a LOCATION_MANAGER
   * (`req.user.assignedEstablishmentId`). Without it a location manager
   * handles no order (`OrdersService.handlesOrder`).
   */
  assignedEstablishmentId?: string | undefined;
}

/**
 * Whether `role` may see `order.commission` - the merchant's own commission
 * ledger. MERCHANT and LOCATION_MANAGER see their own establishment's
 * earnings; ADMIN sees everything. CONSUMER and DRIVER never do (global
 * constraint: a customer or driver must never receive the merchant's private
 * commission ledger).
 */
function canSeeCommission(role: UserRole | undefined): boolean {
  return (
    role === UserRole.MERCHANT || role === UserRole.LOCATION_MANAGER || role === UserRole.ADMIN
  );
}

interface OrderQueryFilter {
  customerId?: Types.ObjectId;
  merchantId?: Types.ObjectId;
  establishmentId?: Types.ObjectId | { $in: Types.ObjectId[] };
  status?: OrderStatus;
  createdAt?: {
    $gte?: Date;
    $lte?: Date;
  };
  /** The typed search: one condition per word (RegexSecurityUtil.buildWordsSearch). */
  $and?: WordCondition[];
}

interface OrderSort {
  [field: string]: 1 | -1;
}

interface OrderStatsResult {
  _id: null;
  totalOrders: number;
  pendingOrders: number;
  confirmedOrders: number;
  readyOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  bagsSaved: number;
}

export interface CustomerLocationResponse {
  city: string;
  count: number;
}

export interface OrderStatsResponse {
  totalOrders: number;
  pendingOrders: number;
  confirmedOrders: number;
  readyOrders: number;
  completedOrders: number;
  cancelledOrders: number;
  /** Sum of items[].quantity for picked_up orders (actual bag count, not order count) */
  bagsSaved: number;
}

/** An order line as built at creation, with the offer's copied image and weight. */
type OrderItemProcessed = OrderItem;

interface ItemValidationDetail {
  offerId?: Types.ObjectId;
  reason: string;
}

interface OrderQuantityUpdate {
  offerId: Types.ObjectId;
  quantity: number;
  slotStart: string;
  slotEnd: string;
}

export type { PendingStoreStopNotice, StoreStopCancellation } from './utils/store-stop-notice.util';

/** What `cancelOpenOrdersOfStore` did. */
export interface StoreStopCancellations {
  cancelled: StoreStopCancellation[];
  /** Orders that could not be cancelled; unchanged, the sweep tries again. */
  failed: string[];
  /** `stillStopped` said no part way: the orders left were not touched. */
  interrupted: boolean;
}

/** Orders that ended without being fulfilled; their Idempotency-Key is free again. */
const DEAD_ORDER_STATUSES: ReadonlySet<string> = new Set([
  OrderStatus.CANCELLED,
  OrderStatus.EXPIRED,
  OrderStatus.REFUNDED,
]);

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  /**
   * Points awarded per bag for completed orders
   */
  private readonly POINTS_PER_BAG = 10;

  constructor(
    @InjectModel(Order.name) readonly orderModel: Model<OrderDocument>,
    @InjectModel(Offer.name) readonly offerModel: Model<OfferDocument>,
    @InjectModel(Establishment.name) readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name) readonly userModel: Model<UserDocument>,
    @InjectModel(Payment.name) readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    private readonly appLogger: AppLoggerService,
    private readonly regexSecurityUtil: RegexSecurityUtil,
    private readonly payoutService: PayoutService,
    private readonly commissionService: CommissionService,
    private readonly refundService: RefundService,
    private readonly eventBus: EventBusService,
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => WebSocketService)) private readonly webSocketService: WebSocketService,
    @Inject(forwardRef(() => NotificationService))
    private readonly notificationService: NotificationService,
    @InjectQueue('pickup-reminders') private readonly pickupReminderQueue: Queue,
    @Inject(forwardRef(() => KonnectOrderService))
    private readonly konnectOrderService: KonnectOrderService,
    private readonly cacheService: CacheService,
  ) {
    void this.POINTS_PER_BAG;
  }

  /**
   * Emits a `[PERF]` timing line for one step of order creation.
   * Silent in production unless PERF_LOGGING=true — see perf-log.util.ts.
   */
  private perf(label: string, startedAt: number, detail?: string): void {
    perfLog(message => this.appLogger.log(message, 'OrderService'), label, startedAt, detail);
  }

  /**
   * Clears the stats of the order's merchant, its customer and the location
   * managers of its establishment (`invalidateOrderStatsCaches`).
   */
  private async invalidateOrderCaches(
    merchantId: string,
    customerId: string,
    establishmentId: string | undefined,
  ): Promise<void> {
    await invalidateOrderStatsCaches(this.cacheService, merchantId, customerId, establishmentId);
  }

  /**
   * Creates an order once per Idempotency-Key.
   *
   * A client that retries POST /orders after a timeout or a lost response, or
   * taps again after a failed online payment, sends the same key and gets the
   * order the first attempt created, with no second reservation. Without a key
   * (older app versions) this is exactly `create()`.
   *
   * Outcomes for a key: no order yet, so create one and store the key on it;
   * a live order for the same request, so return it (`replayed`); an order for
   * a different request, so refuse (IDEMPOTENCY_KEY_REUSED). An order that
   * died before completing (expired unpaid, cancelled, refunded) releases its
   * key: handing it back would show the customer a dead order for the order
   * they are placing now, so the retry places a new one. Two
   * concurrent requests with one key cannot both insert: the partial unique
   * index (customerId, idempotencyKey) rejects the second, its transaction
   * rolls back its reservation, and it returns the first order.
   */
  async createIdempotent(
    createOrderDto: CreateOrderDto,
    customerId: string,
    idempotencyKey: string | undefined,
  ): Promise<{ order: OrderDocument; replayed: boolean }> {
    if (idempotencyKey === undefined) {
      const order = await this.create(createOrderDto, customerId);
      return { order, replayed: false };
    }

    const requestFingerprint = orderRequestFingerprint(createOrderDto);
    const earlier = await this.findIdempotentOrder(customerId, idempotencyKey, requestFingerprint);
    if (earlier && !DEAD_ORDER_STATUSES.has(earlier.status)) {
      return { order: earlier, replayed: true };
    }
    if (earlier) {
      // Release the key from the dead order so the new one can take it. The
      // filter keeps this a no-op if a concurrent retry already did.
      await this.orderModel.updateOne(
        { _id: earlier._id, idempotencyKey },
        { $unset: { idempotencyKey: '', requestFingerprint: '' } },
      );
    }

    try {
      const order = await this.create(createOrderDto, customerId, {
        idempotencyKey,
        requestFingerprint,
      });
      return { order, replayed: false };
    } catch (error) {
      if (!isDuplicateIdempotencyKey(error)) {
        throw error;
      }
      // A concurrent request with this key committed first.
      const winner = await this.findIdempotentOrder(customerId, idempotencyKey, requestFingerprint);
      if (!winner) {
        throw new InternalServerErrorException(appError('ORDER_CREATE_FAILED'));
      }
      return { order: winner, replayed: true };
    }
  }

  /**
   * The order an earlier request with this key created, shaped like
   * `create()`'s result (customer and establishment populated), or null.
   * Throws IDEMPOTENCY_KEY_REUSED when that request asked for something else.
   */
  private async findIdempotentOrder(
    customerId: string,
    idempotencyKey: string,
    requestFingerprint: string,
  ): Promise<OrderDocument | null> {
    const found = await this.orderModel
      .findOne({ customerId: new Types.ObjectId(customerId), idempotencyKey })
      .select('+requestFingerprint')
      .populate('customerId', 'firstName lastName email phoneNumber')
      .populate('establishmentId', 'name address phoneNumber type')
      .lean();
    if (!found) {
      return null;
    }
    if (found.requestFingerprint !== requestFingerprint) {
      throw new ConflictException(appError('IDEMPOTENCY_KEY_REUSED'));
    }
    const { requestFingerprint: _fingerprint, ...order } = found;
    return order as unknown as OrderDocument;
  }

  async create(
    createOrderDto: CreateOrderDto,
    customerId: string,
    idempotency?: { idempotencyKey: string; requestFingerprint: string },
  ): Promise<OrderDocument> {
    /*
     * Who will hold the customer's money, decided once, before anything is
     * written - an unsupported method or one that contradicts the fulfilment
     * is rejected here rather than stored with a guessed collector. See
     * utils/payment-control.util.ts.
     */
    assertPaymentMatchesFulfilment(
      createOrderDto.paymentMethod,
      createOrderDto.deliveryMode ?? 'pickup',
    );
    const paymentControl = resolvePaymentControl(createOrderDto.paymentMethod);

    /*
     * Online payment is switched off by FEATURE_ONLINE_PAYMENT, and the apps
     * hide it. The server must refuse it too, before anything is reserved:
     * otherwise a direct API call creates an order that waits for a payment
     * that can never start, holding its stock until the expiry sweep.
     */
    if (
      createOrderDto.paymentMethod === 'online' &&
      !isFeatureEnabled(this.configService, FeatureFlag.ONLINE_PAYMENT)
    ) {
      throw new BadRequestException(appError('ONLINE_PAYMENT_UNAVAILABLE'));
    }

    /*
     * FEATURE_DELIVERY_ORDERS off stops new delivery orders only, before
     * anything is reserved. Delivery orders already placed keep their whole
     * lifecycle, and a retried request for one (createIdempotent) is answered
     * with that order without coming here.
     */
    if (
      createOrderDto.deliveryMode === 'delivery' &&
      !isKillSwitchOn(this.configService, KillSwitch.DELIVERY_ORDERS)
    ) {
      throw new ForbiddenException(appError('DELIVERY_UNAVAILABLE'));
    }

    /*
     * A delivery is priced by distance, so it needs the address's coordinates.
     * CreateOrderDto already requires the address for delivery over HTTP; this
     * guard holds for every other caller too, and it runs before anything is
     * written (step 4 marks offers sold out). It replaces a non-null assertion
     * at the distance calculation, which would have thrown a TypeError (a 500)
     * mid-transaction instead.
     */
    const isDeliveryOrder = createOrderDto.deliveryMode === 'delivery';
    const deliveryCoordinates = createOrderDto.deliveryAddress?.coordinates;
    if (isDeliveryOrder && !deliveryCoordinates) {
      throw new BadRequestException(appError('DELIVERY_ADDRESS_REQUIRED'));
    }

    const session = await this.orderModel.db.startSession();

    try {
      let finalOrder: OrderDocument | null = null;

      await session.withTransaction(async () => {
        // Fetch customer + establishment + offers in ONE parallel round-trip.
        // The offer query depends only on createOrderDto (offerIds, establishment,
        // pickupDate) — never on the customer/establishment docs — so it is safe to
        // issue concurrently. Collapses two sequential Atlas round-trips into one.
        const tFetch = perfStart();
        const [customer, establishment, offers] = await Promise.all([
          this.userModel.findById(customerId).session(session),
          this.establishmentModel.findById(createOrderDto.establishmentId).session(session),
          this.findActiveOffersForOrder(createOrderDto, session),
        ]);
        this.perf('fetch customer+establishment+offers', tFetch);
        if (!customer) {
          throw new NotFoundException(appError('CUSTOMER_NOT_FOUND'));
        }
        if (!establishment) {
          throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
        }
        // A store that stopped trading takes no order, read from the clock:
        // the scan that withdraws its offers may not have run yet. Thrown
        // inside the transaction, before any stock moves.
        if (storeStopCode(establishment) !== null) {
          throw new ForbiddenException(appError('STORE_NOT_TRADING'));
        }
        // Nor one whose staff paused its orders (`ShopPauseService`), whatever
        // its offers say: the pause and this read share the transaction, so a
        // pause committed meanwhile makes the reservation below conflict and
        // the retry reads it.
        if (establishment.ordersPause) {
          throw new ForbiddenException(appError('STORE_NOT_TRADING'));
        }

        // Require a phone number for order placement.
        // OTP verification is optional (enabled separately via Twilio).
        if (!customer.phoneNumber) {
          throw new BadRequestException(
            appError('PHONE_VERIFICATION_REQUIRED', undefined, {
              requiresPhoneSetup: true,
              requiresPhoneVerification: false,
            }),
          );
        }
        const tValidate = perfStart();
        const { orderItems, subtotal, totalDiscountAmount, updates, earliestOfferExpiry } =
          this.validateAndBuildOrderItems(createOrderDto, offers);
        this.perf('validateAndBuildOrderItems', tValidate);

        // Reserve stock AND increment the slot counter in a SINGLE atomic
        // findOneAndUpdate per offer. The $elemMatch guarantees the positional
        // `$` targets the exact pickup slot, while $expr enforces availability.
        // This collapses what were two sequential Atlas round-trips into one.
        const tReserve = perfStart();
        const reservationResults = await Promise.all(
          updates.map(update =>
            this.offerModel.findOneAndUpdate(
              {
                _id: update.offerId,
                $expr: {
                  $lte: [
                    { $add: ['$reservedQuantity', update.quantity] },
                    { $subtract: ['$totalQuantity', '$soldQuantity'] },
                  ],
                },
                pickupTimeSlots: {
                  $elemMatch: { startTime: update.slotStart, endTime: update.slotEnd },
                },
              },
              {
                $inc: {
                  reservedQuantity: update.quantity,
                  'pickupTimeSlots.$.currentOrders': 1,
                },
              },
              { session, new: true },
            ),
          ),
        );

        for (let i = 0; i < reservationResults.length; i++) {
          if (!reservationResults[i]) {
            throw new BadRequestException(appError('INSUFFICIENT_STOCK'));
          }
        }
        this.perf('reserve stock + slot increment (parallel)', tReserve);

        // The status follows the bags left, by the one rule every stock move
        // uses (`syncSoldOutStatus`), judged on the counts the reservation
        // wrote. It only writes when an offer just crossed the availability
        // boundary, so the common case is zero writes.
        const tStatus = perfStart();
        const soldOut = await syncSoldOutStatus(this.offerModel, reservationResults, session);
        this.perf('sold-out status', tStatus, `${soldOut.length} writes`);

        // 5. Calculate pricing — see orders/utils/order-pricing.util.ts.
        //
        // Customer pays food + deliveryFee. The fee depends ONLY on
        // deliveryMode; payment method is a payment method, not a surcharge.
        const isDelivery = createOrderDto.deliveryMode === 'delivery';
        const driverShare =
          this.configService.get<number>('DELIVERY_DRIVER_SHARE') ?? DEFAULT_DRIVER_SHARE;

        /*
         * Distance is resolved HERE, before pricing, not in the delivery-fields
         * block below where it used to live. The fee now depends on it, and the
         * old order computed the price ~40 lines before the distance existed.
         * Leaving it there and reading it early would have priced every delivery
         * off `undefined` - which the band function floors to the cheapest band,
         * so every delivery would silently have cost 2 TND.
         */
        // deliveryCoordinates is always set for a delivery: checked above.
        const deliveryDistanceKm =
          isDelivery && deliveryCoordinates
            ? haversineKm(
                {
                  lat: establishment.address.coordinates.coordinates[1] ?? 0,
                  lng: establishment.address.coordinates.coordinates[0] ?? 0,
                },
                deliveryCoordinates,
              )
            : 0;

        const pricing = calculateOrderPricing({
          subtotal,
          discountAmount: totalDiscountAmount,
          isDelivery,
          deliveryDistanceKm,
          driverShare,
        });

        // 5.1. Charity donation: 5% of the platform's 19% commission on FOOD.
        // Delivery margin is excluded — it funds the driver, not the platform's
        // giving. Formula: subtotal * 0.19 * 0.05 = 0.95% of subtotal.
        const donationAmount = calculateFoodRevenueSplit(subtotal).donation;

        // --- Delivery fields (computed once, never recalculated) ---
        const deliveryEconomics = calculateDeliveryEconomics({
          isDelivery,
          deliveryDistanceKm,
          driverShare,
        });

        let deliveryFields: {
          collectionStartTime?: Date;
          collectionEndTime?: Date;
          estimatedDistanceKm?: number;
          deliveryFee?: number;
          driverEarnings?: number;
          platformDeliveryCommission?: number;
        } = {};

        if (isDelivery) {
          // Food waste orders: food is already prepared — driver can collect
          // immediately after the consumer confirms. Use now as collection start
          // so the driver geo-query ($lte now+buffer) matches right away.
          // Collection must complete before the offer expires.
          const collectionStartTime = new Date();
          const collectionEndTime = earliestOfferExpiry;

          /*
           * No distance gate. Delivery used to be rejected beyond 5 km with a
           * BadRequestException; it is now available at any distance and the
           * band pricing carries the cost instead of a cutoff.
           *
           * Distance itself is computed above, before pricing needs it.
           */
          deliveryFields = {
            collectionStartTime,
            collectionEndTime,
            estimatedDistanceKm: deliveryDistanceKm,
            // Same numbers the customer was quoted in `pricing.deliveryFee`.
            // Both come from calculateDeliveryEconomics/calculateOrderPricing,
            // so the settlement record and the invoice cannot disagree.
            ...(deliveryEconomics ?? {}),
          };
        }

        // 6. Generate metadata
        const orderNumber = this.generateOrderNumber();
        const qrCode = this.generateQRCode();
        const pickupCode = this.generatePickupCode();
        const pickupDate = pickupSlotInstant(
          createOrderDto.pickupDate,
          createOrderDto.pickupTimeSlot.startTime,
        );

        // 7. Create and save order
        // Order expires when offer expires + 30min grace period
        const orderExpiresAt = new Date(earliestOfferExpiry.getTime() + ORDER_GRACE_PERIOD_MS);
        const order = new this.orderModel({
          orderNumber,
          customerId: new Types.ObjectId(customerId),
          establishmentId: new Types.ObjectId(createOrderDto.establishmentId),
          merchantId: establishment.ownerId,
          items: orderItems,
          status:
            createOrderDto.paymentMethod === 'online'
              ? OrderStatus.PENDING_PAYMENT
              : isDelivery
                ? OrderStatus.CONFIRMED
                : OrderStatus.RESERVED,
          paymentStatus: PaymentStatus.PENDING,
          pickupDetails: {
            timeSlot: createOrderDto.pickupTimeSlot,
            scheduledDate: pickupDate,
            qrCode,
            pickupCode,
            instructions: createOrderDto.pickupInstructions,
          },
          paymentDetails: {
            method: createOrderDto.paymentMethod,
            amount: pricing.total,
            currency: DEFAULT_CURRENCY,
          },
          pricing: {
            ...pricing,
            currency: DEFAULT_CURRENCY,
          },
          establishmentAddress: establishment.address,
          customerNotes: createOrderDto.customerNotes,
          donationAmount, // Add donation tracking
          expiresAt: orderExpiresAt,
          // Delivery fields — set at creation, never mutated
          deliveryMode: createOrderDto.deliveryMode ?? 'pickup',
          paymentControl,
          ...(createOrderDto.paymentMethod === 'online'
            ? {
                paymentProvider: 'konnect' as const,
                paymentExpiresAt: paymentExpiresAtFor(
                  Date.now(),
                  this.configService.get<number>(
                    'KONNECT_PAYMENT_TIMEOUT_MINUTES',
                    KONNECT_PAYMENT_TIMEOUT_DEFAULT_MINUTES,
                  ),
                  orderExpiresAt,
                ),
                paymentAttemptSequence: 0,
              }
            : {}),
          ...(createOrderDto.deliveryAddress && {
            deliveryAddress: createOrderDto.deliveryAddress,
          }),
          driverCancellationCount: 0,
          ...deliveryFields,
          ...(idempotency ?? {}),
        });

        const tSave = perfStart();
        const savedOrder = await order.save({ session });
        this.perf('order.save', tSave);

        // 8. Hydrate populated refs from already-fetched documents.
        //    customer, establishment were loaded at the top of the
        //    transaction — reuse them instead of a second findById +
        //    3 populate round-trip.
        const orderPlain = savedOrder.toObject() as unknown as Record<string, unknown>;
        orderPlain['customerId'] = {
          _id: customer._id,
          firstName: customer.firstName,
          lastName: customer.lastName,
          email: customer.email,
          phoneNumber: customer.phoneNumber,
        };
        orderPlain['establishmentId'] = {
          _id: establishment._id,
          name: establishment.name,
          address: establishment.address,
          phoneNumber: establishment.phoneNumber,
          type: establishment.type,
        };
        finalOrder = orderPlain as unknown as OrderDocument;
      });

      // Donation creation is now handled via order.completed event

      if (finalOrder === null) {
        throw new InternalServerErrorException(appError('ORDER_CREATE_FAILED'));
      }

      const createdOrder: OrderDocument = finalOrder;

      // Cache invalidation is deliberately not awaited — a stale merchant
      // dashboard must never fail an order that is already committed. But the
      // rejection has to surface: without this catch it reaches the global
      // unhandledRejection handler in main.ts, which swallows it silently, so
      // a Redis outage would leave dashboards stale with no diagnostic trail.
      this.invalidateOrderCaches(
        createdOrder.merchantId.toString(),
        customerId,
        idOf(createdOrder.establishmentId),
      ).catch((err: Error) => {
        this.appLogger.error(
          `Order cache invalidation failed for order ${createdOrder.orderNumber}: ${err.message}`,
          'OrderService.invalidateOrderCaches',
        );
      });

      this.notifyMerchantNewOrder(createdOrder).catch((err: Error) => {
        this.appLogger.error(
          `Merchant notification failed for order ${createdOrder.orderNumber}: ${err.message}`,
          'OrderService.notifyMerchant',
        );
      });

      this.schedulePickupReminder(createdOrder).catch((err: Error) => {
        this.appLogger.error(
          `Failed to schedule pickup reminder for order ${createdOrder.orderNumber}: ${err.message}`,
          'OrderService.schedulePickupReminder',
        );
      });

      // Delivery orders enter the driver pool immediately (they are created as
      // CONFIRMED). Announce them so nearby online drivers get a push instead of
      // having to wait for their next 30s poll.
      if (createdOrder.deliveryMode === 'delivery') {
        this.eventEmitter.emit(DELIVERY_ORDER_CREATED, {
          order: createdOrder,
        } satisfies DeliveryOrderCreatedEvent);
      }

      // Every order placed, cash or still waiting for its online payment, is
      // an attributed order (owner ruling R2); whether it became a successful
      // purchase is read on `order.completed`. After the commit: the order
      // stands whether or not a listener hears of it.
      await announceOrderCreated(
        this.eventBus,
        message => this.appLogger.error(message, 'OrderService.create'),
        createdOrder,
      );

      return createdOrder;
    } catch (error) {
      // createIdempotent resolves this one to the order that won the race;
      // logging it as a failure would report a correct outcome as an error.
      if (isDuplicateIdempotencyKey(error)) {
        throw error;
      }

      this.appLogger.error(`Order creation failed: ${(error as Error).message}`, 'OrderService');

      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException ||
        error instanceof ConflictException
      ) {
        throw error;
      }

      throw new InternalServerErrorException(appError('ORDER_CREATE_FAILED'));
    } finally {
      await session.endSession();
    }
  }

  private isValidStatusTransition(oldStatus: OrderStatus, newStatus: OrderStatus): boolean {
    const allowedTransitions: Record<OrderStatus, OrderStatus[]> = {
      [OrderStatus.PENDING]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
      [OrderStatus.PENDING_PAYMENT]: [
        OrderStatus.RESERVED,
        OrderStatus.CONFIRMED,
        OrderStatus.CANCELLED,
        OrderStatus.EXPIRED,
      ],
      [OrderStatus.RESERVED]: [OrderStatus.PICKED_UP, OrderStatus.COMPLETED, OrderStatus.CANCELLED],
      [OrderStatus.CONFIRMED]: [
        OrderStatus.READY_FOR_PICKUP,
        OrderStatus.COMPLETED,
        OrderStatus.DRIVER_ASSIGNED,
        OrderStatus.CANCELLED,
      ],
      [OrderStatus.READY_FOR_PICKUP]: [
        OrderStatus.PICKED_UP,
        OrderStatus.COMPLETED,
        OrderStatus.DRIVER_ASSIGNED,
        OrderStatus.CANCELLED,
      ],
      // Unassign returns a delivery order to CONFIRMED so it re-enters the pool.
      [OrderStatus.DRIVER_ASSIGNED]: [
        OrderStatus.OUT_FOR_DELIVERY,
        OrderStatus.CONFIRMED,
        OrderStatus.CANCELLED,
      ],
      [OrderStatus.OUT_FOR_DELIVERY]: [
        OrderStatus.DELIVERED,
        OrderStatus.COMPLETED,
        OrderStatus.CONFIRMED,
        OrderStatus.CANCELLED,
      ],
      [OrderStatus.PICKED_UP]: [OrderStatus.REFUNDED],
      [OrderStatus.COMPLETED]: [OrderStatus.REFUNDED],
      [OrderStatus.DELIVERED]: [OrderStatus.REFUNDED],
      [OrderStatus.CANCELLED]: [],
      [OrderStatus.EXPIRED]: [],
      [OrderStatus.REFUNDED]: [],
    };

    return allowedTransitions[oldStatus]?.includes(newStatus) || false;
  }

  private generateOrderNumber(): string {
    const timestamp = Date.now().toString();
    const random = Math.floor(Math.random() * 1000)
      .toString()
      .padStart(3, '0');
    return `ORD-${timestamp}-${random}`;
  }

  private generateQRCode(): string {
    return crypto.randomBytes(20).toString('hex');
  }

  /**
   * The order's handover code: 4 digits, leading zeros included (0000-9999).
   * Five wrong codes lock the order, so a guess has at most 5 in 10,000.
   */
  private generatePickupCode(): string {
    return crypto.randomInt(0, 10000).toString().padStart(4, '0');
  }

  /**
   * Sends WebSocket event + push notification to the merchant when a new order
   * is placed.  pickupCode is included — merchants need it on their dashboard.
   * Wrapped in try/catch so a failure here never propagates to the caller.
   */
  private async notifyMerchantNewOrder(order: OrderDocument): Promise<void> {
    const merchantId =
      order.merchantId._id !== null && order.merchantId._id !== undefined
        ? order.merchantId._id.toString()
        : order.merchantId.toString();

    const customer = order.customerId as unknown as { firstName?: string; lastName?: string };
    // Either name alone is still a name; a last name is optional at sign-up.
    const customerName =
      [customer.firstName, customer.lastName].filter(Boolean).join(' ') || 'Customer';

    this.appLogger.log(
      `[notifyMerchantNewOrder] order="${order.orderNumber}" merchantId="${merchantId}" customer="${customerName}"`,
      'OrderService',
    );

    const payload = {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      status: order.status,
      items: order.items.map(item => ({
        title: item.offerTitle,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      })),
      pickupDetails: {
        timeSlot: order.pickupDetails.timeSlot,
        scheduledDate: order.pickupDetails.scheduledDate,
        pickupCode: order.pickupDetails.pickupCode,
      },
      customerName,
      // Food price only - a merchant never sees delivery money (see
      // orders/utils/merchant-order-view.ts). `pricing.total` includes the
      // delivery fee and must never reach this payload.
      pricing: { subtotal: order.pricing.subtotal },
    };

    // Build the full set of user IDs that should receive this notification.
    // Always includes the offer creator (merchantId on the order).
    // Also includes the assigned location manager for this establishment (if any)
    // and the establishment's merchant owner (if different from the creator).
    const recipientIds = new Set<string>([merchantId]);

    if (order.establishmentId) {
      // order.establishmentId may be a hydrated object after creation (lines 388-394).
      const estRaw: unknown = order.establishmentId;
      const estId =
        estRaw && typeof estRaw === 'object' && '_id' in estRaw
          ? String((estRaw as { _id: unknown })._id)
          : String(order.establishmentId);

      // Find any LM assigned to this establishment
      const lm = await this.userModel
        .findOne(
          { assignedEstablishmentId: new Types.ObjectId(estId), role: UserRole.LOCATION_MANAGER },
          { _id: 1 },
        )
        .lean()
        .exec();
      if (lm) {
        recipientIds.add((lm._id as Types.ObjectId).toString());
      }

      // Find the establishment's merchant owner to cover LM-created offers
      const est = await this.establishmentModel.findById(estId, { ownerId: 1 }).lean().exec();
      if (est?.ownerId) {
        recipientIds.add(est.ownerId.toString());
      }
    }

    // 1. WebSocket — real-time dashboard update for all recipients
    for (const uid of recipientIds) {
      this.appLogger.log(
        `[notifyMerchantNewOrder] sendToUser(userId="${uid}", event="order:new")`,
        'OrderService',
      );
      this.webSocketService.sendToUser(uid, 'order:new', payload);
    }

    // 2. Push notification — visible even when app is in background.
    //
    // Queued rather than sent inline: this runs on the order-creation path, and
    // an inline FCM call put a third party's latency in front of the merchant
    // hearing about a new order — and lost the notification outright if that
    // call failed. Bull retries with backoff and survives a restart.
    await this.notificationService.queueNotification({
      type: 'push',
      trigger: NotificationTrigger.ORDER_CONFIRMED,
      target: { userId: merchantId },
      payload: {
        title: `New Order #${order.orderNumber}`,
        body: `Pickup code: ${order.pickupDetails.pickupCode}`,
        data: {
          orderId: order._id.toString(),
          pickupCode: order.pickupDetails.pickupCode,
        },
      },
      priority: 'high',
    });
  }

  private async schedulePickupReminder(order: OrderDocument): Promise<void> {
    // Null for a delivery order (nothing to pick up) or one with no window end.
    const reminderAt = pickupReminderAt(order);
    if (!reminderAt || !order.expiresAt) {
      return;
    }
    const delay = reminderAt.getTime() - Date.now();

    if (delay <= 0) {
      this.appLogger.log(
        `Skipping pickup reminder for order ${order.orderNumber} — window already passed`,
        'OrderService',
      );
      return;
    }

    const customerId =
      (order.customerId as unknown as { _id?: unknown })?._id?.toString() ??
      order.customerId.toString();
    const establishment = order.establishmentId as unknown as { name?: string };
    const firstItem = order.items[0];

    await this.pickupReminderQueue.add(
      'send-2h-reminder',
      {
        orderId: order._id.toString(),
        customerId,
        establishmentName: establishment.name ?? 'the establishment',
        offerTitle: firstItem?.offerTitle ?? 'your order',
        availableUntil: new Date(order.expiresAt.getTime() - ORDER_GRACE_PERIOD_MS).toISOString(),
      },
      { delay, attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: true },
    );

    this.appLogger.log(
      `Pickup reminder scheduled for order ${order.orderNumber} in ${Math.round(delay / 60000)} min`,
      'OrderService',
    );
  }

  /**
   * The order detail, for its customer or whoever handles it on the shop side
   * (`handlesOrder`: an admin, its merchant, a location manager of its point).
   * The requester is required: an optional one skipped the check whenever it
   * was left out (Semgrep wfa-authz-guard-skipped-when-identity-absent).
   */
  async findById(
    orderId: string,
    userId: string,
    userRole: UserRole,
    options?: FindByIdOptions,
  ): Promise<OrderDocument> {
    const order = await this.readOrderDetail(orderId, options);

    const isCustomer = idOf(order.customerId) === userId;
    if (
      !isCustomer &&
      !OrdersService.handlesOrder(order, userId, userRole, options?.assignedEstablishmentId)
    ) {
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }

    return order;
  }

  /**
   * The order detail with no access check. Only for reading an order back
   * after the same request already passed findById for it.
   */
  private async readOrderDetail(
    orderId: string,
    options?: FindByIdOptions,
  ): Promise<OrderDocument> {
    // ✅ PERFORMANCE: Single aggregation replaces findById + 4 populates (5 → 1 round-trip)
    // `commission` is never part of the shared projection - see
    // ORDER_COMMISSION_FIELD. Only a caller that already knows the requester
    // is MERCHANT, LOCATION_MANAGER or ADMIN may opt in.
    const detailFields = options?.includeCommission
      ? [...ORDER_DETAIL_FIELDS.split(' '), ORDER_COMMISSION_FIELD]
      : ORDER_DETAIL_FIELDS.split(' ');
    const projectStage: Record<string, 1> = {};
    for (const field of detailFields) {
      projectStage[field] = 1;
    }

    const pipeline: PipelineStage[] = [
      { $match: { _id: new Types.ObjectId(orderId) } },
      { $project: projectStage },
      ...this.buildCustomerLookup(),
      ...this.buildEstablishmentLookupForOrder(),
      ...this.buildMerchantLookupForOrder(),
      ...this.buildItemsOfferLookup(true),
    ];

    const results = await this.orderModel.aggregate(pipeline).exec();
    const order = results[0] as OrderDocument | undefined;

    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    return order;
  }

  async findAll(
    page: number,
    limit: number,
    filters: OrderQueryDto,
    userId?: string,
    userRole?: UserRole,
    assignedEstablishmentId?: string,
  ): Promise<{ orders: OrderLean[]; total: number }> {
    // ✅ OPTIMIZATION: Limit max page size to prevent DOS
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;
    const managerScope =
      userRole === UserRole.LOCATION_MANAGER
        ? await resolveEstablishmentScope(this.establishmentModel, {
            userId: userId ?? '',
            role: userRole,
            assignedEstablishmentId,
          })
        : undefined;
    const { query, sort } = this.buildQuery(userRole, userId, filters, managerScope);

    // ✅ PERFORMANCE: Single aggregation replaces find + 3 populates (4 → 1 round-trip)
    // Note: findAll does NOT populate merchantId — preserving this behavior
    // buildQuery scopes a CONSUMER to their own orders.
    const projectStage = this.listProjection(userRole);

    // $sort/$skip/$limit BEFORE $lookup — lookups only run on the page slice,
    // not on every matching document (25x fewer lookups on large result sets).
    const pipeline: PipelineStage[] = [
      { $match: query },
      { $sort: sort },
      { $skip: skip },
      { $limit: safeLimit },
      { $project: projectStage },
      ...this.buildCustomerLookup(),
      ...this.buildEstablishmentLookupForOrder(),
      ...this.buildItemsOfferLookup(false),
    ];

    const [orders, total] = await Promise.all([
      this.orderModel.aggregate(pipeline).exec(),
      this.orderModel.countDocuments(query),
    ]);

    return { orders: orders as OrderLean[], total };
  }

  /**
   * The list views' projection, by who reads the list (`buildQuery` has already
   * scoped the rows to them):
   * - a customer: each delivery order's code as `deliveryCode`
   *   (orders/utils/consumer-order-view.ts), never `pickupDetails.pickupCode`;
   * - a merchant (their own orders), a location manager (their assigned
   *   establishment's orders) and an admin: `pickupDetails.pickupCode`, which
   *   the order card shows so the code is one glance away at the counter, as
   *   it already is on the order detail.
   */
  private listProjection(viewerRole?: UserRole): PipelineStage.Project['$project'] {
    const projectStage: PipelineStage.Project['$project'] = {};
    for (const field of ORDER_LIST_FIELDS.split(' ')) {
      projectStage[field] = 1;
    }
    if (viewerRole === UserRole.CONSUMER) {
      projectStage['deliveryCode'] = DELIVERY_CODE_PROJECTION;
    } else if (
      viewerRole === UserRole.MERCHANT ||
      viewerRole === UserRole.LOCATION_MANAGER ||
      viewerRole === UserRole.ADMIN
    ) {
      projectStage['pickupDetails.pickupCode'] = 1;
    }
    return projectStage;
  }

  /**
   * @param managerScope a location manager's establishments
   *   (`resolveEstablishmentScope`): their rows are those, whatever
   *   `filters.establishmentId` names; an empty scope matches nothing.
   */
  private buildQuery(
    userRole?: UserRole,
    userId?: string,
    filters?: OrderQueryDto,
    managerScope?: EstablishmentScope,
  ): { query: OrderQueryFilter; sort: OrderSort } {
    const safeFilters = filters ?? {};
    const query: OrderQueryFilter = {};

    // Role-based filtering
    if (userRole === UserRole.CONSUMER) {
      if (!userId) {
        throw new Error('User ID is required for consumer');
      }
      query.customerId = new Types.ObjectId(userId);
    } else if (userRole === UserRole.MERCHANT) {
      if (!userId) {
        throw new Error('User ID is required for merchant');
      }
      query.merchantId = new Types.ObjectId(userId);
    } else if (userRole === UserRole.LOCATION_MANAGER) {
      // By establishment, not merchantId: set after the filters, so it wins.
    } else if (userRole !== UserRole.ADMIN) {
      // A driver, a moderator or a caller with no role has no order list:
      // refused (403), never every order and never a 500.
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }

    // Filters
    if (safeFilters.status !== null && safeFilters.status !== undefined) {
      query.status = safeFilters.status as OrderStatus;
    }
    if (safeFilters.establishmentId) {
      query.establishmentId = new Types.ObjectId(safeFilters.establishmentId);
    }
    if (userRole === UserRole.LOCATION_MANAGER) {
      Object.assign(query, establishmentScopeMatch(managerScope ?? []));
    }

    if (safeFilters.fromDate || safeFilters.toDate) {
      query.createdAt = {};
      if (safeFilters.fromDate) {
        query.createdAt.$gte = new Date(safeFilters.fromDate);
      }
      if (safeFilters.toDate) {
        query.createdAt.$lte = new Date(safeFilters.toDate);
      }
    }

    if (safeFilters.search) {
      // Each word must be in the order number or in one item's offer title.
      // `items.offerTitle` matches when any item's title does, as the
      // $elemMatch on a single condition did.
      const words = this.regexSecurityUtil.buildWordsSearch(safeFilters.search, [
        { path: 'orderNumber', literal: true },
        'items.offerTitle',
      ]);

      if (words.length > 0) {
        query.$and = words;
      } else {
        // If pattern is invalid, log and skip search (fail-safe)
        this.appLogger.warn(
          `Invalid search pattern blocked: ${safeFilters.search}`,
          'OrderService',
        );
      }
    }

    // Sorting
    const sortField = safeFilters.sortBy ?? 'createdAt';
    const sortOrder = safeFilters.sortOrder === 'asc' ? 1 : -1;

    const sort: OrderSort = { [sortField]: sortOrder };
    return { query, sort };
  }

  async requestPickupExtension(
    orderId: string,
    newPickupDate: string,
    userId: string,
    userRole: UserRole,
  ) {
    // 1. Validate via findById (aggregation — POJO is fine for reads/permission checks)
    const order = await this.findById(orderId, userId, userRole);

    if (order.status !== 'confirmed' && order.status !== 'ready_for_pickup') {
      throw new BadRequestException(appError('PICKUP_EXTENSION_NOT_ALLOWED'));
    }

    const parsedDate = new Date(newPickupDate);
    if (isNaN(parsedDate.getTime())) {
      throw new BadRequestException(appError('INVALID_DATE'));
    }
    this.appLogger.log(
      `Incoming newPickupDate: ${newPickupDate} (type: ${typeof newPickupDate})`,
      'OrderService',
    );

    // 2. Atomic update instead of .save() (aggregation returns POJO, not Mongoose doc)
    await this.orderModel.findByIdAndUpdate(orderId, {
      $set: {
        pickupExtensionRequest: {
          newDate: parsedDate,
          approved: null,
          requestedAt: new Date(),
        },
      },
    });

    this.appLogger.log(
      `Setting pickup extension - newPickupDate: ${newPickupDate} (type: ${typeof newPickupDate})`,
      'OrderService',
    );

    // 3. Return populated result (access checked in step 1)
    return this.readOrderDetail(orderId);
  }

  async findByCustomer(
    customerId: string,
    page: number = 1,
    limit: number = 10,
  ): Promise<{ orders: OrderLean[]; total: number }> {
    const result = await this.findAll(page, limit, {}, customerId, UserRole.CONSUMER);
    return result;
  }

  async findByCustomerCursor(
    customerId: string,
    limit: number = 20,
    cursor?: string,
  ): Promise<{ orders: OrderLean[]; hasMore: boolean; nextCursor: string | null }> {
    const safeLimit = Math.min(limit, 50);
    const query: Record<string, unknown> = {
      customerId: new Types.ObjectId(customerId),
    };
    if (cursor) {
      query['createdAt'] = { $lt: new Date(cursor) };
    }

    // Scoped to the customer above: every row is their own order.
    const projectStage = this.listProjection(UserRole.CONSUMER);

    const pipeline: PipelineStage[] = [
      { $match: query },
      { $sort: { createdAt: -1 as const } },
      { $limit: safeLimit + 1 },
      { $project: projectStage },
      ...this.buildCustomerLookup(),
      ...this.buildEstablishmentLookupForOrder(),
      ...this.buildItemsOfferLookup(false),
    ];

    const orders = (await this.orderModel.aggregate(pipeline).exec()) as OrderLean[];
    const hasMore = orders.length > safeLimit;
    if (hasMore) {
      orders.pop();
    }
    const nextCursor =
      hasMore && orders.length > 0
        ? (orders[orders.length - 1] as unknown as { createdAt: Date }).createdAt.toISOString()
        : null;

    return { orders, hasMore, nextCursor };
  }

  async findByMerchant(
    merchantId: string,
    page: number = 1,
    limit: number = 10,
    establishmentId?: string,
    userRole: UserRole = UserRole.MERCHANT,
    assignedEstablishmentId?: string,
  ): Promise<{ orders: OrderLean[]; total: number }> {
    const filters: OrderQueryDto = {};
    if (establishmentId !== null && establishmentId !== undefined) {
      filters.establishmentId = establishmentId;
    }
    const result = await this.findAll(
      page,
      limit,
      filters,
      merchantId,
      userRole,
      assignedEstablishmentId,
    );
    return result;
  }

  async updateStatus(
    orderId: string,
    updateDto: UpdateOrderStatusDto,
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ): Promise<OrderDocument> {
    /*
     * A plain status write moves no money, so it may only make the two moves
     * that carry none. Every other status has its own action that does the
     * work the status implies, and writing the status here skipped all of it:
     *
     * - PICKED_UP  confirm-pickup: pickup code, commission, wallet, loyalty,
     *              the charity contribution
     * - DELIVERED  the driver's markDelivered: collected cash, driver ledger
     * - CANCELLED  cancel: refund of an online payment, stock returned
     * - REFUNDED   the admin refund: provider refund, commission and ledger
     *              reversal, the donation reversal
     *
     * The transition map still allows those moves for the actions that own
     * them; this endpoint is not one of them.
     */
    const target = updateDto.status as OrderStatus;
    if (!OrdersService.PLAIN_STATUS_TARGETS.includes(target)) {
      throw new BadRequestException(appError('ORDER_STATUS_NOT_SETTABLE', { status: target }));
    }

    const order = await this.findById(orderId, userId, userRole, { assignedEstablishmentId });
    // Only the shop side sets a status: findById also lets the order's own
    // customer read it, and a merchant or manager may be one.
    if (!OrdersService.handlesOrder(order, userId, userRole, assignedEstablishmentId)) {
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }
    // A delivery order waits in CONFIRMED for a driver, and the driver pool reads
    // only that status: this write left it out of the pool for good.
    if (target === OrderStatus.READY_FOR_PICKUP && order.deliveryMode === 'delivery') {
      throw new BadRequestException(appError('PICKUP_DELIVERY_ORDER'));
    }
    if (!this.isValidStatusTransition(order.status, updateDto.status as OrderStatus)) {
      throw new BadRequestException(
        appError('ORDER_INVALID_TRANSITION', { from: order.status, to: updateDto.status }),
      );
    }

    /*
     * Owner ruling R4: an online order leaves PENDING_PAYMENT only once its
     * payment is verified. `paymentStatus: PAID` is written only by the
     * verified confirmation (KonnectOrderService.handleOrderWebhook, which the
     * app's check, the reconciliation and the expiry task all go through), so
     * a merchant or an admin can never confirm an unpaid online order by
     * hand. The write repeats the condition, so a payment status that changes
     * between the read and the write cannot slip past it. Cash orders are
     * never PENDING_PAYMENT and are unaffected.
     */
    const awaitingPayment = order.status === OrderStatus.PENDING_PAYMENT;
    if (awaitingPayment && order.paymentStatus !== OrderPaymentStatus.PAID) {
      throw new BadRequestException(appError('ORDER_PAYMENT_NOT_VERIFIED'));
    }

    const updatedOrder = await this.orderModel.findOneAndUpdate(
      {
        _id: orderId,
        ...(awaitingPayment && {
          status: OrderStatus.PENDING_PAYMENT,
          paymentStatus: OrderPaymentStatus.PAID,
        }),
      },
      {
        status: updateDto.status,
        merchantNotes: updateDto.notes,
        ...(updateDto.reason && { cancellationReason: updateDto.reason }),
      },
      { new: true },
    );

    if (!updatedOrder) {
      // Awaiting payment: the order or its payment moved since the read, and
      // it is not a verified payment waiting to be confirmed any more.
      throw awaitingPayment
        ? new BadRequestException(appError('ORDER_PAYMENT_NOT_VERIFIED'))
        : new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    void this.invalidateOrderCaches(
      order.merchantId._id.toString(),
      order.customerId._id.toString(),
      idOf(order.establishmentId),
    );

    // Access was checked by the findById at the top of this method.
    return this.readOrderDetail(updatedOrder._id.toString(), {
      includeCommission: canSeeCommission(userRole),
    });
  }

  /** The only statuses `updateStatus` may write - the ones that move no money. */
  private static readonly PLAIN_STATUS_TARGETS: readonly OrderStatus[] = [
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
  ];

  /**
   * Statuses the expiry cron never touches: every terminal one, and
   * OUT_FOR_DELIVERY. After the driver collects, they hold the food and have
   * paid the merchant, so the order is never released by time - it ends as
   * DELIVERED or as a failed delivery, and a stuck one surfaces as
   * STALE_UNDELIVERED on the driver-cash reconciliation instead.
   */
  private static readonly NOT_EXPIRABLE: OrderStatus[] = [
    // Waiting for its online payment: the general expiry never closes it,
    // because it cannot ask Konnect. PaymentExpiryTask and the payment check
    // close it after asking (UnpaidOrderService); the customer's cancel and
    // an account closure still can. So a slow or unreachable provider never
    // turns a payment that may have gone through into an expiry.
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.EXPIRED,
    OrderStatus.PICKED_UP,
    OrderStatus.COMPLETED,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
    OrderStatus.REFUNDED,
    OrderStatus.OUT_FOR_DELIVERY,
  ];

  /**
   * Confirms pickup of an order
   *
   * TGTG Model Flow:
   * 1. Validates pickup code/QR
   * 2. Updates order status to PICKED_UP
   * 3. Updates payment status from HELD to EARNED
   * 4. Creates MerchantPayoutLedger entry (75% merchant / 25% platform)
   * 5. Updates inventory (reservedQuantity -> soldQuantity)
   *
   * Security:
   * - Rate limited at controller level (5 req/min)
   * - Only the people who may hand the order over get past the first check
   *   (`assertMayConfirmPickup`); everyone else is refused before the lock,
   *   status, expiry or delivery mode is revealed, and never counts an attempt
   * - Failed attempts counted atomically; the order locks after 5
   *
   * Uses MongoDB transaction for atomicity
   */
  async confirmPickup(
    orderId: string,
    confirmDto: ConfirmPickupDto,
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ): Promise<OrderDocument> {
    // No generic check here: assertMayConfirmPickup decides who may confirm.
    const order = await this.readOrderDetail(orderId);

    // Ownership first: a stranger learns nothing about the order and never
    // counts a failed attempt (so can never lock someone else's order).
    this.assertMayConfirmPickup(order, confirmDto, userId, userRole, assignedEstablishmentId);

    // Security: Check if order is locked due to too many failed attempts
    if (order.pickupLocked) {
      this.appLogger.warn(
        `Pickup attempt on locked order ${orderId} by user ${userId}`,
        'OrderService.PickupSecurity',
      );
      throw OrdersService.pickupLockedError(order.pickupLockedAt);
    }

    // Check if order is ready for pickup (RESERVED, READY_FOR_PICKUP, or CONFIRMED for backward compat)
    const validStatuses = [
      OrderStatus.RESERVED,
      OrderStatus.READY_FOR_PICKUP,
      OrderStatus.CONFIRMED,
    ];
    if (!validStatuses.includes(order.status)) {
      throw new BadRequestException(appError('ORDER_NOT_READY'));
    }

    // Pickup-code expiry: aligned with order expiration (offer.availableUntil + 30min)
    // If order has expiresAt, code expires when order expires.
    // Fallback: pickup end time + 30min (matches pre-save fallback).
    if (confirmDto.pickupCode) {
      let codeExpiresAt: Date;

      if (order.expiresAt) {
        codeExpiresAt = new Date(order.expiresAt);
      } else {
        const pickupEnd = pickupSlotInstant(
          order.pickupDetails.scheduledDate,
          order.pickupDetails.timeSlot.endTime,
        );
        codeExpiresAt = new Date(pickupEnd.getTime() + ORDER_GRACE_PERIOD_MS);
      }

      if (new Date() > codeExpiresAt) {
        throw new BadRequestException(appError('CODE_EXPIRED'));
      }
    }

    /*
     * A delivery order leaves with its driver (DriverCashService.onMerchantPickup),
     * never across the counter. Closing one here set PICKED_UP without
     * driverPickedUpAt, so the merchant's earnings never counted it (order
     * 6ae8f214..., 2026-11-02). Refused before the code is checked, so a
     * delivery order never counts a failed attempt or locks; after the
     * ownership checks, so a stranger does not learn how the order is fulfilled.
     */
    if (order.deliveryMode === 'delivery') {
      throw new BadRequestException(appError('PICKUP_DELIVERY_ORDER'));
    }

    // Only this role's own credential counts; the other field is ignored.
    const credential = OrdersService.pickupCredential(userRole);
    const isValidCode = order.pickupDetails[credential] === confirmDto[credential];
    // Never log pickupDetails: it holds the pickup code and the QR code, the
    // two credentials that let someone collect this order.
    this.appLogger.log(
      `Pickup credentials ${isValidCode ? 'accepted' : 'rejected'} for order ${orderId}`,
      'OrderService',
    );

    if (!isValidCode) {
      const locked = await this.trackFailedPickupAttempt(orderId, userId);
      // The attempt that reaches the lock answers it: a fifth "wrong code" would
      // send the caller to retry a code that can no longer be tried.
      throw locked
        ? OrdersService.pickupLockedError(new Date())
        : new BadRequestException(appError('PICKUP_CODE_INVALID'));
    }

    // Use transaction for atomicity
    const session = await this.orderModel.db.startSession();

    try {
      await session.withTransaction(async () => {
        // 1. Atomic gate — only one concurrent request can flip the status.
        //    The filter includes the current valid statuses; if a second
        //    request races in after the first already set PICKED_UP, the
        //    filter will not match and claimed will be null.
        // Check if payment method is cash-based (needs paymentStatus update on pickup)
        const isCashPayment = ['cash_on_pickup', 'pay_on_delivery'].includes(
          order.paymentDetails?.method ?? '',
        );

        /*
         * One instant for the whole confirmation: the pickup timestamps and the
         * commission decision's `appliedAt` (tested against
         * COMMISSION_MODEL_EFFECTIVE_AT) must never disagree by a few ms.
         *
         * `pickedUpAt` is written explicitly: findOneAndUpdate skips the
         * schema's pre-save hook, so it was never set on this path before.
         */
        const completedAt = new Date();
        const completesAsKonnect = order.paymentProvider === 'konnect';

        const claimed = await this.orderModel.findOneAndUpdate(
          {
            _id: orderId,
            status: {
              $in: [OrderStatus.RESERVED, OrderStatus.READY_FOR_PICKUP, OrderStatus.CONFIRMED],
            },
            // The same credential the check above read, and only that one.
            [`pickupDetails.${credential}`]: confirmDto[credential],
            // The lockout holds even if it lands between the check above and here.
            pickupLocked: { $ne: true },
            // So does the delivery refusal: the write, not only the read, decides.
            deliveryMode: { $ne: 'delivery' },
          },
          {
            $set: {
              status: completesAsKonnect ? OrderStatus.COMPLETED : OrderStatus.PICKED_UP,
              'pickupDetails.actualPickupTime': completedAt,
              pickedUpAt: completedAt,
              ...(completesAsKonnect && { completedAt }),
              ...(isCashPayment && { paymentStatus: OrderPaymentStatus.PAID }),
              ...(confirmDto.notes && { customerNotes: confirmDto.notes }),
            },
          },
          { session, new: true },
        );

        if (!claimed) {
          // Read in this transaction: the snapshot the claim was refused against.
          const current = await this.orderModel
            .findById(orderId)
            .select('pickupLocked pickupLockedAt')
            .session(session)
            .lean();
          throw current?.pickupLocked
            ? OrdersService.pickupLockedError(current.pickupLockedAt)
            : new BadRequestException(appError('PICKUP_ALREADY_DONE'));
        }

        // 2. Update inventory (release reserved, add to sold)
        await Promise.all(
          order.items.map(item =>
            this.offerModel.findByIdAndUpdate(
              item.offerId,
              {
                $inc: {
                  reservedQuantity: -item.quantity,
                  soldQuantity: item.quantity,
                },
              },
              { session },
            ),
          ),
        );

        // 3. Find the payment and update status to EARNED
        const payment = await this.paymentModel
          .findOne({
            orderId: new Types.ObjectId(orderId),
          })
          .session(session);

        const paymentHeld = payment?.status === PaymentStatus.HELD;

        /*
         * Commission for EVERY pickup, in this transaction - the settlement
         * reads the balance before writing it, so only snapshot isolation makes
         * two concurrent confirmations safe. CommissionService decides which
         * engine applies: the new model at or after the cutoff (cash and online
         * alike), the pre-cutoff engine before it and only for HELD online
         * payments, exactly as before. `null` = nothing applies, or another
         * worker already applied it.
         */
        const commission = await this.commissionService.applyForOrder(
          {
            establishmentId: order.establishmentId._id,
            merchantId: order.merchantId._id,
            orderId: order._id,
            subtotal: order.pricing.subtotal,
            // From `claimed`, the full document read in this transaction:
            // `order` is the detail view, which does not project paymentControl,
            // so reading it there left every post-cutoff pickup unaccrued.
            controlledBy: claimed.paymentControl?.controlledBy,
            appliedAt: completedAt,
            legacyEligible: paymentHeld,
          },
          session,
        );

        if (payment && paymentHeld) {
          payment.status = PaymentStatus.EARNED;
          payment.earnedAt = completedAt;
          await payment.save({ session });

          /*
           * Online pickup: TFTW holds the customer's money, so the merchant is
           * owed `merchantAmount` through the payout ledger (the source of
           * truth for what TFTW owes merchants). A cash pickup gets no entry -
           * the merchant already holds the full price.
           */
          /*
           * The decision this order was actually given: this worker's, or - when
           * another worker applied it first - the one frozen on the order. Only
           * an order with no decision at all (an integrity failure logged by
           * CommissionService) falls back to the model's NORMAL rule, 100%.
           */
          const decided =
            commission ??
            (await this.orderModel.findById(order._id).select('commission').session(session).lean())
              ?.commission ??
            null;
          const settlement = decided
            ? { merchantAmount: decided.merchantAmount, settled: decided.settled }
            : { merchantAmount: order.pricing.subtotal, settled: 0 };

          const existingLedger = await this.payoutService.findByOrderId(orderId);
          if (!existingLedger) {
            await this.payoutService.createLedgerEntry(
              {
                merchantId: order.merchantId._id,
                orderId: order._id,
                paymentId: payment._id,
                establishmentId: order.establishmentId._id,
                orderTotal: order.pricing.total,
                subtotal: order.pricing.subtotal,
                commissionSettlement: settlement,
              },
              session,
            );
          }

          /*
           * Wallet pending -> available, INSIDE this transaction. It used to run
           * after the commit in a try/catch that only logged, so a failure left
           * the wallet permanently behind the payout ledger.
           */
          await this.konnectOrderService.processPickupConfirmation(
            order,
            settlement.merchantAmount,
            session,
          );

          this.appLogger.log(
            `Pickup confirmed for order ${orderId}: Payment status HELD -> EARNED, ledger created`,
            'OrderService',
          );
        } else if (payment) {
          // Legacy flow: payment already COMPLETED
          this.appLogger.log(
            `Pickup confirmed for order ${orderId}: Payment status ${payment.status} (legacy)`,
            'OrderService',
          );
        } else {
          // Cash payment flow: no Payment doc exists
          const method = order.paymentDetails?.method;
          if (method && ['cash_on_pickup', 'pay_on_delivery'].includes(method)) {
            this.appLogger.log(
              `Pickup confirmed for order ${orderId}: Cash payment (${method}) - order paymentStatus PENDING -> PAID`,
              'OrderService',
            );
          }
        }
      });

      void this.invalidateOrderCaches(
        order.merchantId._id.toString(),
        order.customerId._id.toString(),
        idOf(order.establishmentId),
      );

      // 5. Emit order completed event for cross-module reactions (loyalty, donations, analytics)
      try {
        await this.eventBus.emit('order.completed', buildOrderCompletedEvent(order, new Date()));
        this.appLogger.log(
          `Order completed event emitted for order ${orderId}`,
          'OrderService.Events',
        );
      } catch (eventError) {
        // Log error but don't fail the pickup confirmation
        this.appLogger.error(
          `Failed to emit order completed event for order ${orderId}: ${(eventError as Error).message}`,
          'OrderService.Events',
        );
      }

      return this.readOrderDetail(orderId, {
        includeCommission: canSeeCommission(userRole),
      });
    } catch (error) {
      this.appLogger.error(
        `Failed to confirm pickup for order ${orderId}: ${(error as Error).message}`,
        'OrderService',
      );
      throw error;
    } finally {
      await session.endSession();
    }
  }

  /**
   * TGTG Model: Cancel order with time-based refund policy
   *
   * Cancellation Rules:
   * - RESERVED orders: Consumer can cancel with full refund if 1+ hour before pickup
   * - Within 1 hour of pickup: Cancellation NOT allowed (protect merchants)
   * - Merchants can always cancel (no refund to consumer for merchant cancellation)
   * - Legacy PENDING/CONFIRMED orders: Standard cancellation (backward compatibility)
   */
  async cancel(
    orderId: string,
    cancelDto: CancelOrderDto,
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ): Promise<OrderDocument> {
    const order = await this.findById(orderId, userId, userRole, { assignedEstablishmentId });
    const cancelMerchantId = order.merchantId._id.toString();
    const cancelCustomerId = order.customerId._id.toString();
    const cancelEstablishmentId = idOf(order.establishmentId);

    if (
      [
        OrderStatus.PICKED_UP,
        OrderStatus.COMPLETED,
        OrderStatus.DELIVERED,
        OrderStatus.CANCELLED,
        OrderStatus.EXPIRED,
        // Terminal in the transition map. Cancelling it released stock that
        // had already been sold.
        OrderStatus.REFUNDED,
      ].includes(order.status)
    ) {
      throw new BadRequestException(appError('ORDER_NOT_CANCELLABLE'));
    }

    // Authorization checks
    if (userRole === UserRole.CONSUMER && order.customerId._id.toString() !== userId) {
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }
    if (userRole === UserRole.MERCHANT && order.merchantId._id.toString() !== userId) {
      throw new ForbiddenException(appError('ACCESS_DENIED'));
    }

    // After the driver's pickup, only the failed-delivery workflow may end it.
    assertCancellableBeforePickup(order.status);

    // The consumer rules (the 30-minute window, the hour before pickup) follow
    // the person who placed the order, not the role on their account: a
    // customer whose account is now a driver or a location manager is still
    // that order's consumer. Only staff (admin, moderator) cancel as the
    // platform; a merchant is refused above unless the order is theirs.
    const actsAsCustomer =
      cancelCustomerId === userId &&
      userRole !== UserRole.ADMIN &&
      userRole !== UserRole.MODERATOR &&
      userRole !== UserRole.MERCHANT;

    // Cancel PENDING_PAYMENT order (not yet paid) — expire attempts, release inventory
    if (order.status === OrderStatus.PENDING_PAYMENT) {
      const session = await this.orderModel.db.startSession();
      try {
        let transitions: SoldOutTransition[] = [];
        await session.withTransaction(async () => {
          await this.claimCancellation(
            order,
            {
              status: OrderStatus.CANCELLED,
              cancellationReason: cancelDto.reason,
              merchantNotes: cancelDto.additionalNotes,
            },
            session,
          );

          await this.paymentAttemptModel.updateMany(
            { orderId: order._id, active: true },
            { status: 'expired', active: false, failedReason: 'Order cancelled' },
            { session },
          );

          transitions = await releaseReservation(this.offerModel, order.items, session);
        });
        this.logSoldOutTransitions(transitions);
        void this.invalidateOrderCaches(cancelMerchantId, cancelCustomerId, cancelEstablishmentId);
        return this.readOrderDetail(orderId, {
          includeCommission: canSeeCommission(userRole),
        });
      } finally {
        await session.endSession();
      }
    }

    // Cancel online-paid order (RESERVED/CONFIRMED with paymentStatus PAID)
    if (order.paymentProvider === 'konnect' && order.paymentStatus === OrderPaymentStatus.PAID) {
      // A consumer may cancel an order paid online only in the 30 minutes after
      // the payment succeeded (owner decision 2026-10-21, shared rule). Checked
      // before anything is written. Merchant and admin cancels are unchanged.
      // An order paid before `paidAt` existed has no window: refused.
      if (actsAsCustomer && !canCancelPaidOrder(order)) {
        throw new BadRequestException(appError('CANCEL_WINDOW_CLOSED'));
      }
      const session = await this.orderModel.db.startSession();
      try {
        let transitions: SoldOutTransition[] = [];
        await session.withTransaction(async () => {
          await this.claimCancellation(
            order,
            {
              status: OrderStatus.CANCELLED,
              paymentStatus: OrderPaymentStatus.REFUND_PENDING,
              cancellationReason: cancelDto.reason,
              merchantNotes: cancelDto.additionalNotes,
            },
            session,
          );

          transitions = await releaseReservation(this.offerModel, order.items, session);

          await this.konnectOrderService.processRefundRequest(
            order,
            new Types.ObjectId(userId),
            actsAsCustomer ? 'consumer_cancel' : 'merchant_cancel',
            session,
          );
        });
        this.logSoldOutTransitions(transitions);
        this.announceRefundCase(orderId);
        void this.invalidateOrderCaches(cancelMerchantId, cancelCustomerId, cancelEstablishmentId);
        return this.readOrderDetail(orderId, {
          includeCommission: canSeeCommission(userRole),
        });
      } finally {
        await session.endSession();
      }
    }

    // TGTG Model: Time-based cancellation for RESERVED orders (consumer cancellation)
    if (order.status === OrderStatus.RESERVED && actsAsCustomer) {
      // Calculate time until pickup starts
      const pickupStartTime = this.calculatePickupStartTime(order);
      const now = new Date();
      const hoursUntilPickup = (pickupStartTime.getTime() - now.getTime()) / (1000 * 60 * 60);

      // Consumer cannot cancel within 1 hour of pickup
      if (hoursUntilPickup < 1) {
        throw new BadRequestException(
          appError('CANCELLATION_WINDOW_CLOSED', undefined, {
            pickupStartTime: pickupStartTime.toISOString(),
          }),
        );
      }

      // Process cancellation with full refund using transaction
      const session = await this.orderModel.db.startSession();

      try {
        let transitions: SoldOutTransition[] = [];
        await session.withTransaction(async () => {
          // 1. Claim the cancellation. First, so the refund below cannot run
          //    for an order something else already moved on.
          await this.claimCancellation(
            order,
            {
              status: OrderStatus.CANCELLED,
              cancellationReason: cancelDto.reason,
              merchantNotes: cancelDto.additionalNotes,
              cancelledAt: new Date(),
              cancelledBy: 'consumer',
            },
            session,
          );

          // 2. Release reserved inventory, reopening a sold-out offer
          transitions = await releaseReservation(this.offerModel, order.items, session);

          // 3. Process refund via RefundService
          const refundResult = await this.refundService.processCancelledOrderRefund(
            orderId,
            cancelDto.reason || 'Consumer cancellation',
            session,
          );

          if (!refundResult.success && refundResult.paymentId) {
            // Schedule retry if refund failed but order should still be cancelled
            if (refundResult.willRetry === true) {
              await this.refundService.scheduleRefundRetry(refundResult.paymentId);
            }
            this.appLogger.warn(
              `Refund failed during consumer cancellation for order ${orderId}: ${refundResult.error}`,
              'OrdersService.cancel',
            );
          } else if (refundResult.success) {
            this.appLogger.log(
              `Refund processed for cancelled order ${orderId}: ${refundResult.amount} TND`,
              'OrdersService.cancel',
            );
          }
        });

        this.logSoldOutTransitions(transitions);
        void this.invalidateOrderCaches(cancelMerchantId, cancelCustomerId, cancelEstablishmentId);
        return this.readOrderDetail(orderId, {
          includeCommission: canSeeCommission(userRole),
        });
      } finally {
        await session.endSession();
      }
    }

    // Merchant cancellation or legacy order cancellation (PENDING/CONFIRMED)
    // For merchant cancellation of RESERVED orders: no refund processed here
    // (merchant should contact support for edge cases)
    // One transaction, claim first: the status and the stock release commit
    // together or not at all, and only for the status that was read.
    const session = await this.orderModel.db.startSession();
    try {
      let transitions: SoldOutTransition[] = [];
      await session.withTransaction(async () => {
        await this.claimCancellation(
          order,
          {
            status: OrderStatus.CANCELLED,
            cancellationReason: cancelDto.reason,
            merchantNotes: cancelDto.additionalNotes,
            cancelledAt: new Date(),
            cancelledBy: userRole === UserRole.MERCHANT ? 'merchant' : 'consumer',
          },
          session,
        );
        transitions = await releaseReservation(this.offerModel, order.items, session);
      });
      this.logSoldOutTransitions(transitions);
    } finally {
      await session.endSession();
    }

    void this.invalidateOrderCaches(cancelMerchantId, cancelCustomerId, cancelEstablishmentId);
    return this.readOrderDetail(orderId, {
      includeCommission: canSeeCommission(userRole),
    });
  }

  /**
   * A refund case committed for this order: tell support now
   * (SupportCaseMailerService). In-process and best-effort on purpose; the
   * support-email sweep sends anything this misses.
   */
  private announceRefundCase(orderId: string): void {
    try {
      const event: RefundCaseOpenedEvent = { orderId };
      this.eventEmitter.emit(REFUND_CASE_OPENED, event);
    } catch (error) {
      this.appLogger.warn(
        `Refund case event for order ${orderId} not emitted, the sweep will send it: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'OrderService',
      );
    }
  }

  /** See orders/utils/order-cancellation.util.ts. */
  private async claimCancellation(
    order: Pick<OrderDocument, '_id' | 'status'>,
    update: Record<string, unknown>,
    session: ClientSession,
  ): Promise<void> {
    await claimCancellation(this.orderModel, order, update, session);
  }

  /**
   * Calculate the pickup start time from order details
   * Uses scheduledDate + timeSlot.startTime
   */
  private calculatePickupStartTime(order: OrderDocument): Date {
    return pickupSlotInstant(
      order.pickupDetails.scheduledDate,
      order.pickupDetails.timeSlot.startTime,
    );
  }
  async softDeleteOrder(orderId: string, adminId: string): Promise<Order> {
    const order = await this.orderModel.findById(orderId);

    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    if (order.status === OrderStatus.CANCELLED || order.isDeleted) {
      throw new BadRequestException(appError('ORDER_ALREADY_CANCELLED'));
    }

    order.isDeleted = true;
    order.deletedAt = new Date();
    order.deletedBy = adminId;

    await order.save();

    return order;
  }
  async getOrderStats(
    userId: string,
    userRole: UserRole,
    startDate?: Date,
    establishmentId?: string,
  ): Promise<OrderStatsResponse> {
    let matchCondition: Record<string, unknown>;

    if (userRole === UserRole.MERCHANT) {
      matchCondition = { merchantId: new Types.ObjectId(userId) };
      if (establishmentId) {
        matchCondition['establishmentId'] = new Types.ObjectId(establishmentId);
      }
    } else if (userRole === UserRole.LOCATION_MANAGER) {
      // `establishmentId` is their assignment (the controller pins it); none
      // matches nothing, never their own orders as a customer.
      matchCondition = establishmentScopeMatch(
        await resolveEstablishmentScope(this.establishmentModel, {
          userId,
          role: userRole,
          assignedEstablishmentId: establishmentId,
        }),
      );
    } else {
      matchCondition = { customerId: new Types.ObjectId(userId) };
    }

    if (startDate) {
      matchCondition['createdAt'] = { $gte: startDate };
    }

    // A location manager's figures are their establishment's, cached under its
    // id so an order of that point clears them (`invalidateOrderStatsCaches`).
    const cacheOwner =
      userRole === UserRole.LOCATION_MANAGER && establishmentId ? establishmentId : userId;
    const cacheKey = `orders:stats:${cacheOwner}:${startDate?.toISOString() ?? 'all'}:${establishmentId ?? 'all'}`;

    const cached = await this.cacheService.getOrSet<OrderStatsResponse>(
      cacheKey,
      async () => {
        const stats = await this.orderModel.aggregate([
          { $match: matchCondition },
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              pendingOrders: {
                $sum: { $cond: [{ $eq: ['$status', OrderStatus.PENDING] }, 1, 0] },
              },
              confirmedOrders: {
                $sum: { $cond: [{ $eq: ['$status', OrderStatus.CONFIRMED] }, 1, 0] },
              },
              readyOrders: {
                $sum: { $cond: [{ $eq: ['$status', OrderStatus.READY_FOR_PICKUP] }, 1, 0] },
              },
              completedOrders: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$status',
                        [OrderStatus.PICKED_UP, OrderStatus.COMPLETED, OrderStatus.DELIVERED],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              cancelledOrders: {
                $sum: { $cond: [{ $eq: ['$status', OrderStatus.CANCELLED] }, 1, 0] },
              },
              bagsSaved: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$status',
                        [OrderStatus.PICKED_UP, OrderStatus.COMPLETED, OrderStatus.DELIVERED],
                      ],
                    },
                    { $sum: '$items.quantity' },
                    0,
                  ],
                },
              },
            },
          },
        ]);

        const result: OrderStatsResult[] = stats as OrderStatsResult[];
        return (
          result[0] ?? {
            totalOrders: 0,
            pendingOrders: 0,
            confirmedOrders: 0,
            readyOrders: 0,
            completedOrders: 0,
            cancelledOrders: 0,
            bagsSaved: 0,
          }
        );
      },
      120,
    );
    return cached;
  }

  /**
   * Customer location aggregation from merchant orders.
   * Groups customers by city from their populated address or establishment address.
   */
  async getCustomerLocations(
    userId: string,
    userRole: UserRole,
    limit: number = 5,
    startDate?: Date,
    assignedEstablishmentId?: string,
  ): Promise<CustomerLocationResponse[]> {
    // A location manager: their assigned establishment; none matches nothing.
    const matchCondition: Record<string, unknown> =
      userRole === UserRole.MERCHANT
        ? { merchantId: new Types.ObjectId(userId) }
        : userRole === UserRole.LOCATION_MANAGER
          ? establishmentScopeMatch(
              await resolveEstablishmentScope(this.establishmentModel, {
                userId,
                role: userRole,
                assignedEstablishmentId,
              }),
            )
          : {};

    if (startDate) {
      matchCondition['createdAt'] = { $gte: startDate };
    }

    const pipeline: PipelineStage[] = [
      { $match: matchCondition },
      {
        $lookup: {
          from: 'establishments',
          localField: 'establishmentId',
          foreignField: '_id',
          as: 'establishment',
          pipeline: [{ $project: { 'address.city': 1 } }],
        },
      },
      { $unwind: { path: '$establishment', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: { $ifNull: ['$establishment.address.city', 'Unknown'] },
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
      { $limit: limit },
      {
        $project: {
          _id: 0,
          city: '$_id',
          count: 1,
        },
      },
    ];

    const locations = await this.orderModel.aggregate(pipeline);
    return locations as CustomerLocationResponse[];
  }

  async updateExpiredOrders(): Promise<number> {
    const now = new Date();

    // ✅ OPTIMIZATION: Process in batches with .lean() to prevent memory issues
    const BATCH_SIZE = 100;
    let updatedCount = 0;
    let batchNumber = 0;

    while (true) {
      batchNumber++;

      const expirable = { expiresAt: { $lte: now }, status: { $nin: OrdersService.NOT_EXPIRABLE } };
      const expiredOrders = await this.orderModel
        .find(expirable)
        .select('_id') // the claim below returns the items it releases
        .lean()
        .limit(BATCH_SIZE)
        .exec();

      if (expiredOrders.length === 0) {
        break;
      }

      // Each order: claim, then release, in one transaction. The claim
      // re-checks the status, so a pickup, delivery or cancellation that landed
      // after the find above wins and nothing is released for it.
      for (const order of expiredOrders) {
        const session = await this.orderModel.db.startSession();
        try {
          let transitions: SoldOutTransition[] = [];
          let claimed: Pick<OrderDocument, 'merchantId' | 'customerId' | 'establishmentId'> | null =
            null;
          await session.withTransaction(async () => {
            const expired = await this.orderModel.findOneAndUpdate(
              { _id: order._id, ...expirable },
              {
                status: OrderStatus.EXPIRED,
                expiredAt: now,
                cancellationReason: 'Order expired automatically',
              },
              {
                session,
                projection: { items: 1, merchantId: 1, customerId: 1, establishmentId: 1 },
              },
            );
            claimed = expired;
            transitions = expired
              ? await releaseReservation(this.offerModel, expired.items, session)
              : [];
          });
          this.logSoldOutTransitions(transitions);
          if (claimed !== null) {
            updatedCount++;
            // After the commit: the figures of everyone the order counted for.
            const { merchantId, customerId, establishmentId } = claimed;
            await invalidateOrderStatsCaches(
              this.cacheService,
              idOf(merchantId),
              idOf(customerId),
              idOf(establishmentId),
            );
          }
        } catch (error) {
          this.appLogger.error(
            `Failed to update expired order ${order._id}: ${(error as Error).message}`,
            'OrderService',
          );
        } finally {
          await session.endSession();
        }
      }

      this.logger.log(`Batch ${batchNumber}: Updated ${expiredOrders.length} expired orders`);

      if (expiredOrders.length < BATCH_SIZE) {
        break;
      }
    }

    this.logger.log(`✅ Total expired orders updated: ${updatedCount} in ${batchNumber} batches`);
    return updatedCount;
  }
  // =========================================================================
  // REUSABLE $lookup PIPELINE BUILDERS (replaces .populate() — 1 round-trip)
  // =========================================================================

  /**
   * Build $lookup stages for customer population on orders.
   * Overwrites `customerId` ObjectId with populated user object.
   */
  private buildCustomerLookup(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'users',
          let: { refId: '$customerId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
            {
              $project: { _id: 1, firstName: 1, lastName: 1, email: 1, phoneNumber: 1, avatar: 1 },
            },
          ],
          as: '_customerDoc',
        },
      },
      { $unwind: { path: '$_customerDoc', preserveNullAndEmptyArrays: true } },
      { $addFields: { customerId: '$_customerDoc' } },
      { $project: { _customerDoc: 0 } },
    ];
  }

  /**
   * Build $lookup stages for establishment population on orders.
   * Overwrites `establishmentId` ObjectId with populated establishment object.
   */
  private buildEstablishmentLookupForOrder(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'establishments',
          let: { refId: '$establishmentId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
            {
              $project: {
                _id: 1,
                name: 1,
                address: 1,
                phoneNumber: 1,
                type: 1,
                images: 1,
                averageRating: 1,
              },
            },
          ],
          as: '_establishmentDoc',
        },
      },
      { $unwind: { path: '$_establishmentDoc', preserveNullAndEmptyArrays: true } },
      { $addFields: { establishmentId: '$_establishmentDoc' } },
      { $project: { _establishmentDoc: 0 } },
    ];
  }

  /**
   * Build $lookup stages for merchant population on orders.
   * Overwrites `merchantId` ObjectId with populated user object.
   */
  private buildMerchantLookupForOrder(): PipelineStage[] {
    return [
      {
        $lookup: {
          from: 'users',
          let: { refId: '$merchantId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$refId'] } } },
            { $project: { _id: 1, firstName: 1, lastName: 1, email: 1, phoneNumber: 1 } },
          ],
          as: '_merchantDoc',
        },
      },
      { $unwind: { path: '$_merchantDoc', preserveNullAndEmptyArrays: true } },
      { $addFields: { merchantId: '$_merchantDoc' } },
      { $project: { _merchantDoc: 0 } },
    ];
  }

  /**
   * Build $lookup stages for populating `items[].offerId` with offer details.
   * Single $lookup fetches all referenced offers, then $map assigns each back.
   *
   * @param includeWeight - Include estimatedWeight in projection (for detail view)
   */
  private buildItemsOfferLookup(includeWeight = false): PipelineStage[] {
    const offerProject: Record<string, 1> = { _id: 1, title: 1, images: 1, type: 1 };
    if (includeWeight) {
      offerProject['estimatedWeight'] = 1;
    }

    return [
      {
        $lookup: {
          from: 'offers',
          let: { offerIds: '$items.offerId' },
          pipeline: [
            { $match: { $expr: { $in: ['$_id', '$$offerIds'] } } },
            { $project: offerProject },
          ],
          as: '_populatedOffers',
        },
      },
      {
        $addFields: {
          items: {
            $map: {
              input: '$items',
              as: 'item',
              in: {
                $mergeObjects: [
                  '$$item',
                  {
                    offerId: {
                      $arrayElemAt: [
                        {
                          $filter: {
                            input: '$_populatedOffers',
                            as: 'o',
                            cond: { $eq: ['$$o._id', '$$item.offerId'] },
                          },
                        },
                        0,
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
      { $project: { _populatedOffers: 0 } },
    ];
  }

  /** Logs the sold-out transitions a release made, after its transaction commits. */
  private logSoldOutTransitions(transitions: readonly SoldOutTransition[]): void {
    for (const { offerId, to, available } of transitions) {
      this.appLogger.log(
        to === OfferStatus.SOLD_OUT
          ? `Offer ${String(offerId)} auto-transitioned to SOLD_OUT (available=${available})`
          : `Offer ${String(offerId)} auto-reverted to ACTIVE (available=${available})`,
        'OrderService',
      );
    }
  }

  /**
   * Fetch the active, in-window offers referenced by an order. Split out from
   * validateAndBuildOrderItems so it can be issued in parallel with the
   * customer/establishment lookups (it depends only on the DTO).
   */
  private async findActiveOffersForOrder(
    createOrderDto: CreateOrderDto,
    session: ClientSession,
  ): Promise<OfferDocument[]> {
    const pickupDate = new Date(createOrderDto.pickupDate);
    const offerIds = createOrderDto.items.map(item => new Types.ObjectId(item.offerId));
    const establishmentId = new Types.ObjectId(createOrderDto.establishmentId);

    const offers = await this.offerModel
      .find({
        _id: { $in: offerIds },
        establishmentId,
        status: OfferStatus.ACTIVE,
        // An offer an administrator hid is not sold, as `isOrderableNow` says.
        isActive: true,
        availableFrom: { $lte: pickupDate },
        availableUntil: { $gte: pickupDate },
      })
      .select(
        '_id title description type categories pricing totalQuantity reservedQuantity soldQuantity pickupTimeSlots availableUntil images estimatedWeight',
      )
      .session(session)
      .exec();
    return offers;
  }

  private validateAndBuildOrderItems(
    createOrderDto: CreateOrderDto,
    offers: OfferDocument[],
  ): {
    orderItems: OrderItemProcessed[];
    subtotal: number;
    totalDiscountAmount: number;
    updates: OrderQuantityUpdate[];
    earliestOfferExpiry: Date;
  } {
    const now = new Date();

    if (offers.length !== createOrderDto.items.length) {
      throw new BadRequestException(appError('ORDER_OFFERS_UNAVAILABLE'));
    }

    // Explicit time guard: reject if any offer has already expired
    // (covers the gap between offer cron runs)
    for (const offer of offers) {
      if (now > new Date(offer.availableUntil)) {
        throw new BadRequestException(
          appError('OFFER_EXPIRED', undefined, { offerId: offer._id.toString() }),
        );
      }
    }

    // Determine earliest offer expiry for order expiresAt calculation
    const firstOffer = offers[0];
    if (!firstOffer) {
      throw new BadRequestException(appError('ORDER_NEEDS_OFFER'));
    }

    const earliestOfferExpiry = offers.reduce((earliest, offer) => {
      const until = new Date(offer.availableUntil);
      return until < earliest ? until : earliest;
    }, new Date(firstOffer.availableUntil));

    let subtotal = 0;
    let totalDiscountAmount = 0;
    const orderItems: OrderItemProcessed[] = [];
    const validationDetails: ItemValidationDetail[] = [];
    const updates: OrderQuantityUpdate[] = [];

    for (const itemDto of createOrderDto.items) {
      const offer = offers.find(o => o._id.toString() === itemDto.offerId);
      if (!offer) {
        validationDetails.push({
          offerId: new Types.ObjectId(itemDto.offerId),
          reason: `Offer ${itemDto.offerId} not found`,
        });
        continue;
      }

      const availableQuantity = offer.totalQuantity - offer.reservedQuantity - offer.soldQuantity;
      if (availableQuantity < itemDto.quantity) {
        validationDetails.push({
          offerId: offer._id,
          reason: `Insufficient quantity. Available: ${availableQuantity}, Requested: ${itemDto.quantity}`,
        });
        continue;
      }

      const selectedSlot = offer.pickupTimeSlots.find(
        slot =>
          slot.startTime.trim() === createOrderDto.pickupTimeSlot.startTime.trim() &&
          slot.endTime.trim() === createOrderDto.pickupTimeSlot.endTime.trim(),
      );

      if (!selectedSlot) {
        validationDetails.push({
          offerId: offer._id,
          reason: 'Selected pickup time slot is not available for this offer',
        });
        continue;
      }

      if (
        selectedSlot.maxOrders !== null &&
        selectedSlot.maxOrders !== undefined &&
        selectedSlot.currentOrders >= selectedSlot.maxOrders
      ) {
        validationDetails.push({
          offerId: offer._id,
          reason: `This pickup slot is full — the restaurant allows a maximum of ${selectedSlot.maxOrders} order${selectedSlot.maxOrders === 1 ? '' : 's'} per slot.`,
        });
        continue;
      }

      const itemTotal = offer.pricing.discountedPrice * itemDto.quantity;
      const itemOriginalTotal = offer.pricing.originalPrice * itemDto.quantity;
      const itemDiscount = itemOriginalTotal - itemTotal;

      subtotal += itemTotal;
      totalDiscountAmount += itemDiscount;

      orderItems.push({
        offerId: offer._id,
        offerTitle: offer.title,
        quantity: itemDto.quantity,
        unitPrice: offer.pricing.discountedPrice,
        totalPrice: itemTotal,
        originalPrice: offer.pricing.originalPrice,
        discountAmount: itemDiscount,
        ...offerCopiesOf(offer),
        impact: itemImpactOf(offer),
      });

      updates.push({
        offerId: offer._id,
        quantity: itemDto.quantity,
        slotStart: selectedSlot.startTime,
        slotEnd: selectedSlot.endTime,
      });
    }

    if (validationDetails.length > 0) {
      // The per-offer reasons are internal (ids, stock numbers); logged, not sent.
      this.appLogger.warn(
        `Order validation failed: ${JSON.stringify(validationDetails)}`,
        'OrderService',
      );
      throw new BadRequestException(appError('ORDER_OFFERS_UNAVAILABLE'));
    }

    return { orderItems, subtotal, totalDiscountAmount, updates, earliestOfferExpiry };
  }
  /**
   * Marks the named orders the caller handles (`handlesOrder`) as approved for
   * expiry. One the caller does not handle is left out, exactly like one that
   * does not exist, so the answer tells nothing about other shops' orders. A
   * location manager with no point handles no order at all and is refused
   * before anything is read.
   */
  async approveOrdersForExpiration(
    orderIds: string[],
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ) {
    if (userRole === UserRole.LOCATION_MANAGER && assignedEstablishmentId === undefined) {
      throw new ForbiddenException(appError('ORDER_NOT_YOURS'));
    }

    const named = await this.orderModel
      .find({ _id: { $in: orderIds.map(id => new Types.ObjectId(id)) } })
      .select('merchantId establishmentId')
      .lean<Array<Pick<OrderDocument, '_id' | 'merchantId' | 'establishmentId'>>>();
    const handled = named
      .filter(order => OrdersService.handlesOrder(order, userId, userRole, assignedEstablishmentId))
      .map(order => order._id);

    const result = await this.orderModel.updateMany(
      { _id: { $in: handled }, status: { $ne: OrderStatus.EXPIRED } },
      { merchantApprovedExpiration: true },
    );

    return result;
  }

  /** Whoever handles the order (`handlesOrder`) answers its customer's request for more time. */
  async handlePickupExtensionApproval(
    orderId: string,
    approved: boolean,
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ) {
    const order = await this.orderModel.findById(orderId);
    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }
    if (!OrdersService.handlesOrder(order, userId, userRole, assignedEstablishmentId)) {
      throw new ForbiddenException(appError('ORDER_NOT_YOURS'));
    }
    if (order.pickupExtensionRequest === null || order.pickupExtensionRequest === undefined) {
      throw new BadRequestException(appError('PICKUP_EXTENSION_NOT_FOUND'));
    }

    const pickupExtensionRequest = order.pickupExtensionRequest;

    pickupExtensionRequest.approved = approved;
    if (approved) {
      order.pickupDetails.scheduledDate = pickupExtensionRequest.newDate;
    }

    await order.save();
    return { message: approved ? 'Pickup extended' : 'Pickup extension rejected' };
  }

  // =============================================================================
  // PICKUP SECURITY METHODS
  // =============================================================================

  /**
   * What each role proves a handover with. A consumer types the pickup code the
   * merchant shows them; a QR they send proves nothing, because they hold their
   * own QR (`ConsumerPickupDetailsDto`, `GET :id/qr-code`). A merchant sees the
   * pickup code, so theirs is the customer's QR. A location manager and an admin
   * use the pickup code. The check and the atomic claim both read this.
   */
  private static pickupCredential(role: UserRole): 'pickupCode' | 'qrCode' {
    return role === UserRole.MERCHANT ? 'qrCode' : 'pickupCode';
  }

  /**
   * Whether this caller works on the shop side of this order: an admin on any
   * order, a merchant on their own, a location manager on their assigned
   * establishment's. No other role does. Every shop-side read and action on
   * one order asks this (detail, receipt, QR code, cancel, pickup extension,
   * expiry approval, confirm-pickup, unlock), each with its own refusal.
   */
  static handlesOrder(
    order: Pick<OrderDocument, 'merchantId' | 'establishmentId'>,
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ): boolean {
    switch (userRole) {
      case UserRole.ADMIN:
        return true;
      case UserRole.MERCHANT:
        return idOf(order.merchantId) === userId;
      case UserRole.LOCATION_MANAGER:
        return (
          assignedEstablishmentId !== undefined &&
          idOf(order.establishmentId) === assignedEstablishmentId
        );
      default:
        return false;
    }
  }

  /**
   * Who may confirm a pickup: the consumer who placed the order, or whoever
   * handles it on the shop side (`handlesOrder`; a merchant must also send the
   * order's QR code). The route already admits only those four roles; any other
   * role is refused here as well.
   *
   * Runs before anything else about the order is answered: a stranger gets 403
   * without learning its lock, status, expiry or delivery mode, and never
   * counts a failed attempt.
   */
  private assertMayConfirmPickup(
    order: OrderDocument,
    confirmDto: ConfirmPickupDto,
    userId: string,
    userRole: UserRole,
    assignedEstablishmentId?: string,
  ): void {
    switch (userRole) {
      case UserRole.CONSUMER:
        if (idOf(order.customerId) !== userId) {
          throw new ForbiddenException(appError('PICKUP_OWNER_ONLY'));
        }
        return;
      case UserRole.MERCHANT:
      case UserRole.LOCATION_MANAGER:
      case UserRole.ADMIN:
        if (!OrdersService.handlesOrder(order, userId, userRole, assignedEstablishmentId)) {
          throw new ForbiddenException(appError('PICKUP_MERCHANT_ONLY'));
        }
        if (OrdersService.pickupCredential(userRole) === 'qrCode' && !confirmDto.qrCode) {
          throw new ForbiddenException(appError('PICKUP_QR_REQUIRED'));
        }
        return;
      default:
        throw new ForbiddenException(appError('FORBIDDEN'));
    }
  }

  private static pickupLockedError(lockedAt: Date | undefined): ForbiddenException {
    return new ForbiddenException(
      appError('PICKUP_LOCKED', undefined, { lockedAt, contactSupport: true }),
    );
  }

  /**
   * Counts one wrong pickup code (atomically, see recordFailedCodeAttempt) and
   * logs it, never with the code itself. Returns whether the order is now locked.
   */
  private async trackFailedPickupAttempt(orderId: string, userId: string): Promise<boolean> {
    const counted = await recordFailedCodeAttempt(this.orderModel, orderId);
    if (!counted) {
      return isLockedAfterAttempt(counted);
    }

    if (counted.locked) {
      this.appLogger.warn(
        `Order ${orderId} LOCKED: ${counted.attempts} failed pickup attempts by user ${userId}`,
        'OrderService.PickupSecurity',
      );
    } else {
      this.appLogger.log(
        `Failed pickup attempt ${counted.attempts}/${MAX_FAILED_CODE_ATTEMPTS} for order ${orderId} by user ${userId}`,
        'OrderService.PickupSecurity',
      );
    }
    return isLockedAfterAttempt(counted);
  }

  /**
   * Unlocks an order locked by wrong codes, pickup or delivery alike: the lock
   * and its counter are one on both (`recordFailedCodeAttempt`).
   *
   * Whoever handles the order may (`handlesOrder`): an admin on any order,
   * which is how support clears a locked delivery; a merchant on their own; a
   * location manager on their assigned establishment's. Asked before the lock
   * is read, so nobody else learns whether an order is locked.
   *
   * @returns Updated order, with `commission` when the role may see it
   */
  async unlockPickup(
    orderId: string,
    unlockedBy: string,
    unlockerRole: UserRole,
    assignedEstablishmentId?: string,
  ): Promise<OrderDocument> {
    const order = await this.orderModel
      .findById(orderId)
      .select('merchantId establishmentId pickupLocked')
      .lean<Pick<OrderDocument, 'merchantId' | 'establishmentId' | 'pickupLocked'>>();

    if (!order) {
      throw new NotFoundException(appError('ORDER_NOT_FOUND'));
    }

    if (!OrdersService.handlesOrder(order, unlockedBy, unlockerRole, assignedEstablishmentId)) {
      throw new ForbiddenException(appError('ORDER_NOT_YOURS'));
    }

    if (!order.pickupLocked) {
      throw new BadRequestException(appError('ORDER_NOT_LOCKED'));
    }

    await this.orderModel.findByIdAndUpdate(orderId, {
      pickupLocked: false,
      failedPickupAttempts: 0,
      pickupLockedAt: null,
      pickupLockedReason: null,
      $push: {
        'metadata.orderTracking.statusHistory': {
          status: 'pickup_unlocked',
          timestamp: new Date(),
          updatedBy: unlockedBy,
        },
      },
    });

    this.appLogger.log(
      `Order ${orderId} pickup UNLOCKED by ${unlockedBy}`,
      'OrderService.PickupSecurity',
    );

    return this.readOrderDetail(orderId, {
      includeCommission: canSeeCommission(unlockerRole),
    });
  }

  // =============================================================================
  // ADMIN USER EVENT HANDLERS
  // =============================================================================

  /**
   * Cancel all pending orders for a user (triggered by admin suspension/blocking)
   * Used when admin suspends or blocks a user account
   *
   * @param userId - User ID whose orders should be cancelled
   * @param reason - Reason for cancellation (e.g., "Account suspended by admin")
   * @returns Number of orders cancelled
   */
  async cancelUserPendingOrders(userId: string, reason: string): Promise<number> {
    const candidates = await this.orderModel
      .find({
        customerId: new Types.ObjectId(userId),
        status: { $in: OrdersService.ACCOUNT_CLOSURE_CANCELLABLE },
      })
      .select('_id establishmentId')
      .lean();

    if (candidates.length === 0) {
      this.appLogger.debug(
        `No pending orders to cancel for user ${userId}`,
        'OrderService.cancelUserPendingOrders',
      );
      return 0;
    }

    // One transaction per order: a failure rolls back that order only, and
    // is reported after the others have been handled.
    const merchantIds = new Set<string>();
    const establishmentIds = new Set<string>();
    const failures: string[] = [];
    // Only this call's own claims: a concurrent call's cancellations are its.
    let cancelled = 0;
    for (const candidate of candidates) {
      try {
        const result = await this.cancelOneOrder(candidate._id, {
          statuses: OrdersService.ACCOUNT_CLOSURE_CANCELLABLE,
          reason,
        });
        if (result) {
          cancelled++;
          merchantIds.add(result.merchantId);
          const establishmentId = idOf(candidate.establishmentId);
          if (establishmentId) {
            establishmentIds.add(establishmentId);
          }
        }
      } catch (error) {
        failures.push(candidate._id.toString());
        this.appLogger.error(
          `Failed to cancel order ${candidate._id.toString()} for user ${userId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          'OrderService.cancelUserPendingOrders',
        );
      }
    }

    this.appLogger.log(
      `Cancelled ${cancelled} pending orders for user ${userId}. Reason: ${reason}`,
      'OrderService.cancelUserPendingOrders',
    );

    // Not awaited - the cancellations already committed - but caught, so a
    // Redis outage is logged rather than swallowed by the global
    // unhandledRejection handler in main.ts.
    invalidateOrderStatsCaches(
      this.cacheService,
      userId,
      ...merchantIds,
      ...establishmentIds,
    ).catch((err: unknown) => {
      this.appLogger.error(
        `Cache invalidation failed after cancelling orders for user ${userId}: ${String(err)}`,
        'OrderService.cancelUserPendingOrders',
      );
    });

    if (failures.length > 0) {
      // Not thrown: the deletion listener anonymises the user's orders after
      // this, and one order's failure must not skip that. Each failed order
      // rolled back whole and is unchanged; a rerun picks up exactly those.
      this.appLogger.error(
        `Cancelled ${cancelled} order(s) for user ${userId}; ${failures.length} could not be cancelled and are unchanged: ${failures.join(', ')}`,
        'OrderService.cancelUserPendingOrders',
      );
    }
    return cancelled;
  }

  /**
   * Statuses an account closure cancels. Never OUT_FOR_DELIVERY, which only
   * the failed-delivery workflow may end (see order-cancellation.util.ts).
   * RESERVED since 2026-11-21 (owner): a cash pickup order starts there, and
   * a closed account will not collect it.
   */
  private static readonly ACCOUNT_CLOSURE_CANCELLABLE: readonly OrderStatus[] = [
    OrderStatus.PENDING,
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
  ];

  /**
   * Statuses a store stop cancels: the closure's, and DRIVER_ASSIGNED (the
   * driver has not collected the food; they are unassigned). Never
   * OUT_FOR_DELIVERY: the driver holds the food and the cash.
   */
  private static readonly STORE_STOP_CANCELLABLE: readonly OrderStatus[] = [
    ...OrdersService.ACCOUNT_CLOSURE_CANCELLABLE,
    OrderStatus.DRIVER_ASSIGNED,
  ];

  /**
   * Cancels every open order of a store that stopped trading, each in its own
   * transaction (claim, refund, stock release, and for DRIVER_ASSIGNED the
   * driver's unassignment), with the stop's code next to its reason.
   *
   * Returns only the orders this call cancelled: a rerun, or a concurrent
   * sweep, finds the others already cancelled and reports nothing for them,
   * so each customer is told once. A failed order rolled back whole and is
   * listed in `failed`; the next sweep tries it again.
   *
   * `stillStopped` is asked before each order is claimed: once it says no
   * (the store trades again, or a newer stop replaced this one), the orders
   * left are not touched and `interrupted` is true, so a reactivation or a
   * later "keep the orders" choice made while this runs is honoured for
   * every order not yet cancelled.
   */
  async cancelOpenOrdersOfStore(
    establishmentId: string,
    stop: { code: OrderCancellationCode; reason: string },
    stillStopped?: () => Promise<boolean>,
  ): Promise<StoreStopCancellations> {
    const candidates = await this.orderModel
      .find({
        establishmentId: new Types.ObjectId(establishmentId),
        status: { $in: OrdersService.STORE_STOP_CANCELLABLE },
      })
      .select('_id')
      .sort({ _id: 1 })
      .lean();

    const cancelled: StoreStopCancellation[] = [];
    const failed: string[] = [];
    let interrupted = false;
    for (const candidate of candidates) {
      if (stillStopped && !(await this.isStillStopped(stillStopped, establishmentId))) {
        interrupted = true;
        break;
      }
      try {
        const result = await this.cancelOneOrder(candidate._id, {
          statuses: OrdersService.STORE_STOP_CANCELLABLE,
          reason: stop.reason,
          code: stop.code,
        });
        if (result) {
          cancelled.push(result);
        }
      } catch (error) {
        failed.push(candidate._id.toString());
        this.appLogger.error(
          `Failed to cancel order ${candidate._id.toString()} of stopped store ${establishmentId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          'OrderService.cancelOpenOrdersOfStore',
        );
      }
    }

    if (cancelled.length > 0) {
      // Not awaited - the cancellations already committed - but caught.
      invalidateOrderStatsCaches(
        this.cacheService,
        ...new Set(cancelled.flatMap(c => [c.customerId, c.merchantId])),
        establishmentId,
      ).catch((err: unknown) => {
        this.appLogger.error(
          `Cache invalidation failed after cancelling orders of store ${establishmentId}: ${String(err)}`,
          'OrderService.cancelOpenOrdersOfStore',
        );
      });
    }
    return { cancelled, failed, interrupted };
  }

  /**
   * Asks `stillStopped`; a failure to answer counts as no, so the loop stops
   * with what it already cancelled (returned, and audited) rather than
   * throwing it away. The orders left are the sweep's.
   */
  private async isStillStopped(
    stillStopped: () => Promise<boolean>,
    establishmentId: string,
  ): Promise<boolean> {
    try {
      const answer = await stillStopped();
      return answer;
    } catch (error) {
      this.appLogger.error(
        `Could not re-read stopped store ${establishmentId}; its other orders are left for the sweep: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'OrderService.cancelOpenOrdersOfStore',
      );
      return false;
    }
  }

  /**
   * Owed store-stop notices: cancelled by a store stop (`cancellationCode`,
   * so never an order its customer, its merchant or an account closure
   * cancelled), marked pending by that cancellation, not yet told.
   */
  private static readonly PENDING_STORE_STOP_NOTICE = {
    storeStopNoticePending: true,
    status: OrderStatus.CANCELLED,
    cancellationCode: { $exists: true },
  } as const;

  private static readonly STORE_STOP_NOTICE_FIELDS =
    'establishmentId orderNumber customerId merchantId paymentStatus cancelledAt driverUnassignments';

  /**
   * The owed notices of one store (`PENDING_STORE_STOP_NOTICE`): this run's
   * and any a crashed run left. Who to tell is read from each stored order
   * (`storeStopNoticeOf`).
   */
  async findUnnoticedStoreStopCancellations(
    establishmentId: string,
  ): Promise<StoreStopCancellation[]> {
    const orders = await this.orderModel
      .find({
        ...OrdersService.PENDING_STORE_STOP_NOTICE,
        establishmentId: new Types.ObjectId(establishmentId),
      })
      .select(OrdersService.STORE_STOP_NOTICE_FIELDS)
      .sort({ _id: 1 })
      .lean<StoreStopNoticeSource[]>()
      .exec();
    return orders.map(storeStopNoticeOf);
  }

  /**
   * The oldest `limit` owed notices of any store, whatever became of its
   * stop (cleared by a reactivation, an extension or a payment). Served by
   * the `store_stop_notice_pending` partial index.
   */
  async findPendingStoreStopNotices(limit: number): Promise<PendingStoreStopNotice[]> {
    const orders = await this.orderModel
      .find(OrdersService.PENDING_STORE_STOP_NOTICE)
      .select(OrdersService.STORE_STOP_NOTICE_FIELDS)
      .sort({ _id: 1 })
      .limit(limit)
      .lean<Array<StoreStopNoticeSource & { establishmentId: Types.ObjectId }>>()
      .exec();
    return orders.map(order => ({
      ...storeStopNoticeOf(order),
      establishmentId: String(order.establishmentId),
    }));
  }

  /**
   * Claims the lease on one owed notice, compare-and-set: the instant it
   * wrote, or null when it is no longer owed or another run holds a lease
   * younger than `STORE_STOP_NOTICE_LEASE_MS`. An older lease belongs to a
   * run that crashed and is taken over. Not a change of the order itself,
   * so `updatedAt` is left alone.
   */
  async claimStoreStopNotice(orderId: string): Promise<Date | null> {
    const at = new Date();
    const claimed = await this.orderModel
      .updateOne(
        {
          _id: new Types.ObjectId(orderId),
          storeStopNoticePending: true,
          // Absent, or older than the lease: `$not` also matches a missing field.
          storeStopNoticeClaimedAt: {
            $not: { $gt: new Date(at.getTime() - STORE_STOP_NOTICE_LEASE_MS) },
          },
        },
        { $set: { storeStopNoticeClaimedAt: at } },
        { timestamps: false },
      )
      .exec();
    return claimed.modifiedCount === 1 ? at : null;
  }

  /** Gives back a lease whose notice could not be queued, so the next run need not wait for it. */
  async releaseStoreStopNotice(orderId: string, claimedAt: Date): Promise<void> {
    await this.orderModel
      .updateOne(
        { _id: new Types.ObjectId(orderId), storeStopNoticeClaimedAt: claimedAt },
        { $unset: { storeStopNoticeClaimedAt: '' } },
        { timestamps: false },
      )
      .exec();
  }

  /**
   * Records, once every channel is queued, that the notice went: stamped,
   * no longer owed, the lease dropped. Under this run's own lease only; a
   * run that lost it to a takeover leaves the stamp to the run that took it.
   */
  async markStoreStopNoticeTold(orderId: string, claimedAt: Date): Promise<void> {
    await this.orderModel
      .updateOne(
        { _id: new Types.ObjectId(orderId), storeStopNoticeClaimedAt: claimedAt },
        {
          $set: { storeStopNoticeAt: new Date() },
          $unset: { storeStopNoticePending: '', storeStopNoticeClaimedAt: '' },
        },
        { timestamps: false },
      )
      .exec();
  }

  /**
   * Cancel one order for the platform (an account closure, a store stop):
   * claim, then everything the claim implies, in one transaction.
   *
   * The claim re-checks eligibility on the stored order and returns its
   * pre-image, so the refund and stock decisions are made on the state the
   * claim actually won - an order paid, picked up, refunded or cancelled in
   * between is left exactly as it is. Refunds follow the rules every other
   * cancellation path uses: a Konnect-paid order gets its refund case and its
   * wallet reversal; a legacy held or completed payment is refunded through
   * the refund service. The reservation is released once.
   *
   * A DRIVER_ASSIGNED order loses its driver in the same transaction: an
   * `auto` entry in `driverUnassignments` (the audit trail every release
   * writes) and the store-pay lock dropped, since only DRIVER_ASSIGNED orders
   * count towards the store's reservations.
   *
   * @returns what this call cancelled, else null (claimed by someone else)
   */
  private async cancelOneOrder(
    orderId: Types.ObjectId,
    claim: { statuses: readonly OrderStatus[]; reason: string; code?: OrderCancellationCode },
  ): Promise<StoreStopCancellation | null> {
    const session = await this.orderModel.db.startSession();
    let result: StoreStopCancellation | null = null;
    let refundCaseOpened = false;
    let transitions: SoldOutTransition[] = [];
    try {
      await session.withTransaction(async () => {
        result = null;
        refundCaseOpened = false;
        let refunded = false;
        // One instant for the cancellation and the driver's unassignment:
        // it is how the stored order says which driver this cancellation
        // released (`storeStopNoticeOf`).
        const now = new Date();
        const before = await this.orderModel.findOneAndUpdate(
          { _id: orderId, status: { $in: claim.statuses } },
          {
            status: OrderStatus.CANCELLED,
            cancellationReason: claim.reason,
            // A store stop's cancellation owes its customer a notice from the
            // moment it commits, whatever happens to the run or the stop after.
            ...(claim.code ? { cancellationCode: claim.code, storeStopNoticePending: true } : {}),
            cancelledAt: now,
            cancelledBy: 'system',
          },
          { session, new: false },
        );
        if (!before) {
          return;
        }

        const releasedDriver =
          before.status === OrderStatus.DRIVER_ASSIGNED && before.driverId ? before.driverId : null;
        if (releasedDriver) {
          await this.orderModel.updateOne(
            { _id: orderId },
            {
              $set: { driverId: null },
              $unset: { driverAssignedAt: '', storePayLock: '' },
              $push: {
                driverUnassignments: {
                  driverId: releasedDriver,
                  auto: true,
                  at: now,
                  reason: claim.reason,
                },
              },
            },
            { session },
          );
        }

        if (before.status === OrderStatus.PENDING_PAYMENT) {
          await this.paymentAttemptModel.updateMany(
            { orderId, active: true },
            { status: 'expired', active: false, failedReason: 'Order cancelled' },
            { session },
          );
        }

        if (
          before.paymentProvider === 'konnect' &&
          before.paymentStatus === OrderPaymentStatus.PAID
        ) {
          await this.orderModel.updateOne(
            { _id: orderId },
            { paymentStatus: OrderPaymentStatus.REFUND_PENDING },
            { session },
          );
          await this.konnectOrderService.processRefundRequest(
            before,
            before.customerId as Types.ObjectId,
            'merchant_cancel',
            session,
          );
          refundCaseOpened = true;
          refunded = true;
        } else {
          const payment = await this.paymentModel
            .findOne({
              orderId,
              status: { $in: [PaymentStatus.HELD, PaymentStatus.COMPLETED] },
            })
            .session(session);
          if (payment) {
            const refund = await this.refundService.processFullRefund(
              payment._id.toString(),
              claim.reason,
              session,
            );
            if (!refund.success) {
              // Aborts this order's transaction: never cancelled-but-unrefunded.
              throw new Error(`refund failed: ${refund.error ?? 'unknown'}`);
            }
            // The order says so too, as every refunded cancellation does
            // (`RefundService.processCancelledOrderRefund`).
            await this.orderModel.updateOne(
              { _id: orderId },
              { paymentStatus: OrderPaymentStatus.REFUNDED },
              { session },
            );
            refunded = true;
          }
        }

        transitions = await releaseReservation(this.offerModel, before.items, session);
        result = {
          orderId: orderId.toString(),
          orderNumber: before.orderNumber,
          customerId: String(before.customerId),
          merchantId: String(before.merchantId),
          refunded,
          ...(releasedDriver ? { driverId: String(releasedDriver) } : {}),
        };
      });
    } finally {
      await session.endSession();
    }
    this.logSoldOutTransitions(transitions);
    if (refundCaseOpened) {
      this.announceRefundCase(orderId.toString());
    }
    return result;
  }

  /**
   * Erases the personal data an erased customer's orders hold themselves; the
   * orders stay as transaction records. The customer's name, email and phone
   * are not on the order: it points at the user row, which the anonymisation
   * already cleared. What is on it: the delivery address and the free-text
   * pickup instructions they typed.
   *
   * The earlier version also set `customerInfo.*`, `pickupDetails.contact*`
   * and `anonymized*`, none of which the Order schema declares, so strict mode
   * dropped them without a word; only `deliveryAddress` was ever written.
   *
   * @param userId - User ID whose order data should be anonymized
   */
  async anonymizeUserOrders(userId: string): Promise<void> {
    try {
      const result = await this.orderModel.updateMany(
        { customerId: new Types.ObjectId(userId) },
        { $set: { deliveryAddress: null }, $unset: { 'pickupDetails.instructions': '' } },
      );

      this.appLogger.log(
        `Anonymized ${result.modifiedCount} orders for deleted user ${userId} (GDPR compliance)`,
        'OrderService.anonymizeUserOrders',
      );

      // Log for compliance audit trail
      this.appLogger.warn(
        `GDPR: User ${userId} order history anonymized - ${result.modifiedCount} orders affected`,
        'OrderService.GDPRCompliance',
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.appLogger.error(
        `Failed to anonymize orders for user ${userId}: ${errorMessage}`,
        'OrderService.anonymizeUserOrders',
      );
      throw error;
    }
  }
}
