/**
 * What an order does to the favourite-back push before it (owner rulings R1,
 * R2, 2026-10-31; fix wave 2, part P), end to end through the event bus on a
 * real replica set. Two separate metrics:
 *
 * - attributed: the order was placed at most 3 h after the push (P1),
 *   credited once, at placement, paid or not (`order.created`);
 * - successful purchase: that order was then completed AND paid (P2): a
 *   pickup at the pickup-code confirmation, a delivery at DELIVERED; paid =
 *   the verified online payment, or the cash taken at the hand-over
 *   (`order.completed`). Placement (RESERVED) is never one (R1).
 *
 * A refund of a successful purchase takes it back once, on its own field and
 * counter (P3, `order.refunded`), so the rate is net of it; a refund or a
 * cancel of an order that never succeeded takes nothing back.
 *
 * Real: OrdersService.create and confirmPickup, KonnectOrderService's
 * payment confirmation, DriverCashService.onDelivered through
 * DriversService.markDelivered, OrderManagementService's refunds and cancel,
 * EventBusService on EventEmitter2, OutcomeListener, PaidCompletionCheck,
 * OutcomeRecorder and NotificationStatsService. Stand-ins: the push itself
 * (a `sent` row written as the engine leaves one, so its time is the real
 * clock the order services read), Konnect's API, the commission, payout and
 * refund-case bookkeeping (each its own suite), notifications, caches, logs.
 *
 *   pnpm --filter @foodwaste/backend test:db:local test/flows/push-purchase-outcome-flow
 */
import { OrderStatus, PaymentStatus, UserRole } from '@foodwaste/shared';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { type ClientSession, type Model, Types } from 'mongoose';

import { OrderManagementService } from '../../src/admin/services/order-management.service';
import {
  ORDER_COMPLETED_EVENT,
  ORDER_CREATED_EVENT,
  ORDER_REFUNDED_EVENT,
  type OrderCompletedEvent,
  type OrderCreatedEvent,
  type OrderRefundedEvent,
} from '../../src/common/events/order.events';
import { EventBusService } from '../../src/common/services/event-bus/event-bus.service';
import type { SentryService } from '../../src/common/services/sentry.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { DriverCashHandoverSchema } from '../../src/drivers/schemas/driver-cash-handover.schema';
import {
  DriverDeliveryCashSchema,
  type DriverDeliveryCashDocument,
} from '../../src/drivers/schemas/driver-delivery-cash.schema';
import { DriverFloatMovementSchema } from '../../src/drivers/schemas/driver-float-movement.schema';
import { DriverCashService } from '../../src/drivers/services/driver-cash.service';
import { OutcomeListener } from '../../src/notifications/outcomes/outcome.listener';
import { PaidCompletionCheck } from '../../src/notifications/outcomes/paid-completion.check';
import type { CreateOrderDto } from '../../src/orders/DTO/create-order.dto';
import { OrdersService } from '../../src/orders/order.service';
import type { OrderDocument } from '../../src/orders/schemas/order.schema';
import { announceOrderCreated } from '../../src/orders/utils/order-created-event.util';
import {
  PaymentAttemptSchema,
  type PaymentAttempt,
} from '../../src/payments/schemas/payment-attempt.schema';
import { PaymentSchema } from '../../src/payments/schemas/payment.schema';
import { RefundRequestSchema } from '../../src/payments/schemas/refund-request.schema';
import { KonnectOrderService } from '../../src/payments/services/konnect-order.service';
import { toMillimes } from '../../src/subscription/services/konnect.service';
import {
  type EngineHarness,
  engineHarness,
  oid,
  type Sendable,
} from '../helpers/notification-engine-harness';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SLOT = { startTime: '17:00', endTime: '18:00' };
/** The delivery order's code: the customer shows it, the driver types it at the door. */
const DOOR_CODE = '4829';
const AUDIT = {
  adminId: new Types.ObjectId().toHexString(),
  adminEmail: 'admin@toofreshtowaste.com',
  ipAddress: '127.0.0.1',
  userAgent: 'jest',
};
const OUTCOME_FIELDS = [
  'attributedAt',
  'attributionKind',
  'orderId',
  'purchasedAt',
  'purchaseKind',
  'purchaseReversedAt',
] as const;
/** Collections this spec writes beside the harness's own. */
const EXTRA = ['payments', 'paymentattempts', 'refundrequests', 'driver_delivery_cash'];
const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

type Json = Record<string, unknown>;

describe('push outcomes of an order: attributed, successful, taken back (real MongoDB)', () => {
  let h: EngineHarness;
  let orderModel: Model<OrderDocument>;
  let attemptModel: Model<PaymentAttempt>;
  let cashModel: Model<DriverDeliveryCashDocument>;
  let orders: OrdersService;
  let konnect: KonnectOrderService;
  let admin: OrderManagementService;
  let drivers: DriversService;
  let bus: EventBusService;
  let pending: Promise<void>[];
  /** When set, `order.completed` is parked here instead of heard. */
  let held: OrderCompletedEvent[] | null;
  let listener: OutcomeListener;

  /** Waits for every listener call the bus fired so far. */
  const settle = async (): Promise<void> => {
    while (pending.length > 0) {
      await Promise.all(pending.splice(0));
    }
  };

  beforeAll(async () => {
    h = await engineHarness(`push_purchase_flow_${process.pid}`);
    const conn = h.connection;
    orderModel = conn.model('Order') as unknown as Model<OrderDocument>;
    const offerModel = conn.model('Offer');
    const paymentModel = conn.model('Payment', PaymentSchema);
    attemptModel = conn.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<PaymentAttempt>;
    const refundModel = conn.model('RefundRequest', RefundRequestSchema);
    cashModel = conn.model(
      'DriverDeliveryCash',
      DriverDeliveryCashSchema,
    ) as unknown as Model<DriverDeliveryCashDocument>;
    const handoverModel = conn.model('DriverCashHandover', DriverCashHandoverSchema);
    const floatModel = conn.model('DriverFloatMovement', DriverFloatMovementSchema);
    for (const m of [orderModel, offerModel, paymentModel, attemptModel, refundModel, cashModel]) {
      await (m as unknown as Model<never>).createCollection();
      await (m as unknown as Model<never>).syncIndexes();
    }
    await conn.createCollection('sale_markers');

    listener = new OutcomeListener(
      h.recorder,
      h.sentry as unknown as SentryService,
      new PaidCompletionCheck(orderModel, cashModel),
    );
    const emitter = new EventEmitter2();
    emitter.on(ORDER_CREATED_EVENT, (event: OrderCreatedEvent) => {
      pending.push(listener.onOrderCreated(event));
    });
    emitter.on(ORDER_COMPLETED_EVENT, (event: OrderCompletedEvent) => {
      if (held !== null) {
        held.push(event);
        return;
      }
      pending.push(listener.onOrderCompleted(event));
    });
    emitter.on(ORDER_REFUNDED_EVENT, (event: OrderRefundedEvent) => {
      pending.push(listener.onOrderRefunded(event));
    });
    bus = new EventBusService(emitter);

    const commission = {
      applyForOrder: jest.fn().mockResolvedValue(null),
      reverseForOrder: jest.fn().mockResolvedValue(undefined),
    };
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel: conn.model('User'),
      establishmentModel: conn.model('Establishment'),
      paymentModel,
      commissionService: commission,
      payoutService: {
        findByOrderId: jest.fn().mockResolvedValue(null),
        createLedgerEntry: jest.fn().mockResolvedValue(undefined),
      },
      konnectOrderService: { processPickupConfirmation: jest.fn().mockResolvedValue(undefined) },
      configService: {
        get: (key: string, fallback?: unknown) =>
          key === 'FEATURE_ONLINE_PAYMENT' ? 'true' : fallback,
      },
      eventBus: bus,
      eventEmitter: { emit: jest.fn() },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });

    konnect = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(konnect, {
      connection: conn,
      orderModel,
      paymentAttemptModel: attemptModel,
      refundRequestModel: refundModel,
      logger: noop(),
      createSaleRecords: jest.fn(async (order: OrderDocument, _a: unknown, s: ClientSession) => {
        await conn.collection('sale_markers').insertOne({ orderId: order._id }, { session: s });
      }),
      konnectService: {
        getPaymentDetails: jest.fn(async (ref: string) => {
          const attempt = await attemptModel.findOne({ reference: ref }).lean();
          return {
            payment: { status: 'completed', amount: toMillimes(attempt?.amount ?? 0), id: ref },
          };
        }),
      },
    });

    admin = Object.create(OrderManagementService.prototype) as OrderManagementService;
    Object.assign(admin, {
      orderModel,
      offerModel,
      refundRequestModel: refundModel,
      commissionService: commission,
      konnectOrderService: { processRefundRequest: jest.fn().mockResolvedValue(undefined) },
      auditService: { createAuditLog: jest.fn().mockResolvedValue(undefined) },
      eventBus: bus,
      logger: noop(),
      getOrderDetail: jest.fn().mockResolvedValue({}),
    });

    const driverCash = new DriverCashService(
      conn,
      orderModel,
      cashModel,
      handoverModel as never,
      floatModel as never,
      paymentModel as never,
      commission as never,
      offerModel as never,
    );
    drivers = Object.create(DriversService.prototype) as DriversService;
    Object.assign(drivers, {
      orderModel,
      driverCash,
      deliveryTimeoutQueue: { getJob: jest.fn().mockResolvedValue(null) },
      driverNotifications: { notifyCustomerOrderDelivered: jest.fn() },
      eventBus: bus,
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(0) },
      logger: noop(),
    });
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    await h.reset();
    await Promise.all(
      EXTRA.map(async name => {
        await h.col(name).deleteMany({});
      }),
    );
    pending = [];
    held = null;
  });

  /** A person who saved an offer that can be ordered now, from a shop the order flow accepts. */
  const shopper = async (): Promise<Sendable> => {
    const now = new Date();
    const s = await h.sendable(now, {
      offer: {
        totalQuantity: 5,
        reservedQuantity: 0,
        soldQuantity: 0,
        availableFrom: new Date(now.getTime() - HOUR),
        availableUntil: new Date(now.getTime() + 6 * HOUR),
        pickupTimeSlots: [{ ...SLOT, currentOrders: 0 }],
        pricing: { originalPrice: 30, discountedPrice: 12 },
      },
      shop: {
        phoneNumber: '+21671000000',
        address: {
          street: '1 Rue de Test',
          city: 'Tunis',
          coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
        },
      },
      user: { firstName: 'Amira', lastName: 'Ben Salah', phoneNumber: '+21620123456' },
    });
    // The shop owner, whom the order detail looks up as its merchant.
    await h.col('users').insertOne({
      _id: oid(s.ownerId),
      firstName: 'Karim',
      email: `owner-${s.ownerId}@test.tn`,
    });
    return s;
  };
  /** The favourite-back push of the offer, `sent` `ago` before now (opened `openedAgo` before now). */
  const told = async (s: Sendable, ago: number, openedAgo?: number): Promise<string> => {
    const id = new Types.ObjectId();
    const sentAt = new Date(Date.now() - ago);
    await h.col('notification_sends').insertOne({
      _id: id,
      type: 'favorite_back',
      userId: oid(s.userId),
      offerId: oid(s.offerId),
      sendKey: `favorite_back:${s.userId}:${s.offerId}:${id.toHexString()}`,
      holdsKey: false,
      status: 'sent',
      dueAt: sentAt,
      sentAt,
      copyVersion: 0,
      locale: 'en',
      attempt: 1,
      dispatchCount: 1,
      mayHaveShown: true,
      devices: [],
      ...(openedAgo !== undefined ? { openedAt: new Date(Date.now() - openedAgo) } : {}),
    });
    return id.toHexString();
  };
  const outcomeOf = async (sendId: string): Promise<Json> => {
    const row = await h.row(sendId);
    return Object.fromEntries(
      OUTCOME_FIELDS.filter(f => row[f] !== undefined).map(f => [f, row[f]]),
    );
  };
  const totals = async () => {
    const read = await h.stats.read('2026-01-01', '2027-12-31');
    return read.total;
  };
  const place = async (
    s: Sendable,
    paymentMethod: 'cash_on_pickup' | 'online' = 'cash_on_pickup',
  ): Promise<OrderDocument> => {
    const order = await orders.create(
      {
        items: [{ offerId: s.offerId, quantity: 1 }],
        establishmentId: s.shopId,
        pickupTimeSlot: SLOT,
        pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
        paymentMethod,
      } as CreateOrderDto,
      s.userId,
    );
    await settle();
    return order;
  };
  /** Konnect confirms the online order's payment (the verified path). */
  const pay = async (order: OrderDocument): Promise<void> => {
    const ref = `ref-${String(order._id)}`;
    await attemptModel.collection.insertOne({
      orderId: order._id,
      attemptNumber: 1,
      provider: 'konnect',
      reference: ref,
      amount: order.pricing.total,
      currency: 'TND',
      status: 'pending',
      active: true,
    } as never);
    await konnect.handleOrderWebhook(ref);
    await settle();
  };
  /** The customer enters the pickup code. */
  const pickUp = async (order: OrderDocument, who: string): Promise<void> => {
    await orders.confirmPickup(
      String(order._id),
      { pickupCode: order.pickupDetails.pickupCode } as never,
      who,
      UserRole.CONSUMER,
    );
    await settle();
  };
  const refund = async (order: OrderDocument | Types.ObjectId): Promise<void> => {
    const id = order instanceof Types.ObjectId ? order : (order._id as Types.ObjectId);
    await admin.adminIssueRefund(id.toHexString(), { reason: 'spoiled' } as never, AUDIT);
    await settle();
  };
  const replay = async (name: string, event: object): Promise<void> => {
    await bus.emit(name, event);
    await settle();
  };
  const statusOf = async (order: OrderDocument) =>
    (await orderModel.findById(order._id).select('-_id status paymentStatus').lean()) as Json;

  /** A delivery out with its driver, created and attributed as OrdersService.create would. */
  const outForDelivery = async (
    s: Sendable,
    way: 'online' | 'cash',
  ): Promise<{ orderId: Types.ObjectId; driverId: Types.ObjectId }> => {
    const orderId = new Types.ObjectId();
    const driverId = new Types.ObjectId();
    const online = way === 'online';
    await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { reservedQuantity: 1 } });
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toHexString().slice(-8)}`,
      customerId: oid(s.userId),
      merchantId: oid(s.ownerId),
      establishmentId: oid(s.shopId),
      status: OrderStatus.OUT_FOR_DELIVERY,
      deliveryMode: 'delivery',
      driverId,
      ...(online ? { paymentProvider: 'konnect' } : {}),
      paymentStatus: online ? PaymentStatus.PAID : PaymentStatus.PENDING,
      paymentDetails: {
        method: online ? 'online' : 'pay_on_delivery',
        amount: 14,
        currency: 'TND',
      },
      pricing: { subtotal: 12, discountAmount: 0, deliveryFee: 2, total: 14, currency: 'TND' },
      items: [
        {
          offerId: oid(s.offerId),
          offerTitle: 'Surprise bag',
          quantity: 1,
          unitPrice: 12,
          totalPrice: 12,
          originalPrice: 30,
          discountAmount: 18,
        },
      ],
      pickupDetails: {
        timeSlot: SLOT,
        scheduledDate: new Date(),
        pickupCode: DOOR_CODE,
        qrCode: `QR-${orderId.toHexString()}`,
      },
      createdAt: new Date(),
    } as never);
    await cashModel.collection.insertOne({
      orderId,
      driverId,
      establishmentId: oid(s.shopId),
      paymentMethod: online ? 'online' : 'pay_on_delivery',
      kind: 'NORMAL',
      paidToMerchant: 12,
      expectedCash: online ? 0 : 14,
      collectedCash: null,
      collectionConfirmedByDriver: true,
      merchantReturnedCash: 0,
      driverKeeps: 1.6,
      tftwDeliveryRevenue: 0.4,
      tftwSettlement: 0,
      dueToTftw: null,
      handedOverCash: 0,
      outstandingCash: null,
      shortfall: 0,
      lossAmount: 0,
      status: 'EXPECTED',
      paidToMerchantAt: new Date(),
      handoverBatchIds: [],
    } as never);
    const order = await orderModel.findById(orderId).lean();
    await announceOrderCreated(bus, () => undefined, order as never);
    await settle();
    return { orderId, driverId };
  };

  describe('P1: attributed when placed, paid or not', () => {
    it('R1: a cash pickup placed (RESERVED) is attributed, never yet a successful purchase', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);

      const order = await place(s);

      expect(order.status).toBe(OrderStatus.RESERVED);
      expect(await outcomeOf(push)).toEqual({
        attributedAt: order.createdAt,
        attributionKind: 'without_open',
        orderId: order._id,
      });
      expect((await totals()).counts).toMatchObject({
        attributedWithoutOpen: 1,
        attributedAfterOpen: 0,
        purchasedAfterOpen: 0,
        purchasedWithoutOpen: 0,
      });
    });

    it('an online order still waiting for its payment is attributed too, after the open', async () => {
      const s = await shopper();
      const push = await told(s, 30 * MINUTE, 20 * MINUTE);

      const order = await place(s, 'online');

      expect(order.status).toBe(OrderStatus.PENDING_PAYMENT);
      expect(await outcomeOf(push)).toMatchObject({ attributionKind: 'after_open' });
      expect((await totals()).counts.attributedAfterOpen).toBe(1);
    });

    it('a push more than 3 h before the order: nothing attributed', async () => {
      const s = await shopper();
      const push = await told(s, 3 * HOUR + MINUTE);

      await place(s);

      expect(await outcomeOf(push)).toEqual({});
    });

    it("one order is one push's: the latest one not yet attributed, then the next order the one before", async () => {
      const s = await shopper();
      const older = await told(s, 2 * HOUR);
      const latest = await told(s, HOUR);

      const first = await place(s);
      const second = await place(s);

      expect((await outcomeOf(latest))['orderId']).toEqual(first._id);
      expect((await outcomeOf(older))['orderId']).toEqual(second._id);
      expect((await totals()).counts.attributedWithoutOpen).toBe(2);
    });

    it('the same order announced again: attributed once, the other push left alone', async () => {
      const s = await shopper();
      const older = await told(s, 2 * HOUR);
      const latest = await told(s, HOUR);
      const order = await place(s);
      const again = await orderModel.findById(order._id).lean();

      await announceOrderCreated(bus, () => undefined, again as never);
      await Promise.all([
        announceOrderCreated(bus, () => undefined, again as never),
        announceOrderCreated(bus, () => undefined, again as never),
      ]);
      await settle();

      expect((await outcomeOf(latest))['orderId']).toEqual(order._id);
      expect(await outcomeOf(older)).toEqual({});
      expect((await totals()).counts.attributedWithoutOpen).toBe(1);
    });
  });

  describe('P2: a successful purchase is completed AND paid', () => {
    it('the pickup-code confirmation of a cash order credits it once; a replay and a second confirmation do not', async () => {
      const s = await shopper();
      const push = await told(s, 30 * MINUTE, 20 * MINUTE);
      const order = await place(s);

      await pickUp(order, s.userId);
      await expect(pickUp(order, s.userId)).rejects.toThrow();
      await replay(ORDER_COMPLETED_EVENT, { orderId: String(order._id), completedAt: new Date() });

      expect(await statusOf(order)).toEqual({
        status: OrderStatus.PICKED_UP,
        paymentStatus: PaymentStatus.PAID,
      });
      expect(await outcomeOf(push)).toMatchObject({
        attributionKind: 'after_open',
        purchasedAt: expect.any(Date),
        purchaseKind: 'after_open',
      });
      expect((await totals()).counts).toMatchObject({
        attributedAfterOpen: 1,
        purchasedAfterOpen: 1,
      });
    });

    it('an online pickup: paid is not enough; its pickup-code confirmation (COMPLETED) credits it', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const order = await place(s, 'online');

      await pay(order);
      expect(await statusOf(order)).toEqual({
        status: OrderStatus.RESERVED,
        paymentStatus: PaymentStatus.PAID,
      });
      expect((await outcomeOf(push))['purchasedAt']).toBeUndefined();

      await pickUp(order, s.userId);

      expect((await statusOf(order))['status']).toBe(OrderStatus.COMPLETED);
      expect(await outcomeOf(push)).toMatchObject({ purchaseKind: 'without_open' });
      expect((await totals()).counts.purchasedWithoutOpen).toBe(1);
    });

    it('online, paid, then cancelled before completion: attributed only, even if a completion is replayed', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const order = await place(s, 'online');
      await pay(order);

      await admin.adminCancelOrder(String(order._id), { reason: 'shop closed' } as never, AUDIT);
      await replay(ORDER_COMPLETED_EVENT, { orderId: String(order._id), completedAt: new Date() });

      expect((await statusOf(order))['status']).toBe(OrderStatus.CANCELLED);
      expect(await outcomeOf(push)).toEqual({
        attributedAt: order.createdAt,
        attributionKind: 'without_open',
        orderId: order._id,
      });
      expect((await totals()).counts).toMatchObject({
        attributedWithoutOpen: 1,
        purchasedWithoutOpen: 0,
        purchaseReversed: 0,
      });
    });

    it('an online delivery, paid, DELIVERED: credited once, a second delivery call changes nothing', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const { orderId, driverId } = await outForDelivery(s, 'online');

      await drivers.markDelivered(orderId.toHexString(), driverId.toHexString(), DOOR_CODE);
      await settle();
      // The repeat succeeds (the driver's retry) and emits nothing.
      await drivers.markDelivered(orderId.toHexString(), driverId.toHexString(), DOOR_CODE);
      await settle();

      expect(await outcomeOf(push)).toMatchObject({ orderId, purchaseKind: 'without_open' });
      expect((await totals()).counts.purchasedWithoutOpen).toBe(1);
    });

    it('a cash delivery collected in full at the door: credited', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const { orderId, driverId } = await outForDelivery(s, 'cash');

      await drivers.markDelivered(orderId.toHexString(), driverId.toHexString(), DOOR_CODE);
      await settle();

      expect((await outcomeOf(push))['purchasedAt']).toEqual(expect.any(Date));
    });

    it('a cash delivery reads its own door record, never the first one found', async () => {
      // Another order's door record, collected short and stored first. A
      // delivery now always records the full amount (owner rule, 2026-11-04),
      // so a SHORT record can only be someone else's or a legacy one.
      await cashModel.collection.insertOne({
        orderId: new Types.ObjectId(),
        driverId: new Types.ObjectId(),
        collectedCash: 10,
        shortfall: 4,
        status: 'SHORT',
      } as never);
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const { orderId, driverId } = await outForDelivery(s, 'cash');

      await drivers.markDelivered(orderId.toHexString(), driverId.toHexString(), DOOR_CODE);
      await settle();

      expect(await cashModel.findOne({ orderId }).select('status').lean()).toMatchObject({
        status: 'COLLECTED',
      });
      expect((await outcomeOf(push))['purchasedAt']).toEqual(expect.any(Date));
    });

    it('a completion of an order no push led to: nothing written, nothing counted', async () => {
      const s = await shopper();
      const order = await place(s);

      await pickUp(order, s.userId);

      expect(await h.col('notification_sends').countDocuments({})).toBe(0);
      expect((await totals()).counts.purchasedWithoutOpen).toBe(0);
    });

    it('refunded before the completion was heard: never credited', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const order = await place(s);
      held = [];
      await pickUp(order, s.userId);
      const parked = held;
      held = null;

      await refund(order);
      for (const event of parked) {
        await replay(ORDER_COMPLETED_EVENT, event);
      }

      expect((await statusOf(order))['status']).toBe(OrderStatus.REFUNDED);
      expect((await outcomeOf(push))['purchasedAt']).toBeUndefined();
      expect((await totals()).counts).toMatchObject({
        purchasedWithoutOpen: 0,
        purchaseReversed: 0,
      });
    });
  });

  describe('P3: a refund of a successful purchase takes it back once', () => {
    it('online: completed, then refunded, the refund heard twice: reversed once, the rate net of it', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const order = await place(s, 'online');
      await pay(order);
      await pickUp(order, s.userId);

      await refund(order);
      await replay(ORDER_REFUNDED_EVENT, {
        orderId: String(order._id),
        reason: 'replayed',
        refundedAt: new Date(),
      });

      expect(await outcomeOf(push)).toMatchObject({
        purchasedAt: expect.any(Date),
        purchaseReversedAt: expect.any(Date),
      });
      const { counts, rates } = await totals();
      expect(counts).toMatchObject({
        attributedWithoutOpen: 1,
        purchasedWithoutOpen: 1,
        purchaseReversed: 1,
      });
      expect(rates.purchase).toBe(0);
    });

    it('cash: completed, refunded in person; a second refund is refused, a replay changes nothing', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const order = await place(s);
      await pickUp(order, s.userId);

      await refund(order);
      await expect(refund(order)).rejects.toThrow();
      await replay(ORDER_REFUNDED_EVENT, {
        orderId: String(order._id),
        reason: 'replayed',
        refundedAt: new Date(),
      });

      expect((await outcomeOf(push))['purchaseReversedAt']).toEqual(expect.any(Date));
      expect((await totals()).counts.purchaseReversed).toBe(1);
    });

    it('a refund of a paid order never completed takes nothing back', async () => {
      const s = await shopper();
      const push = await told(s, 10 * MINUTE);
      const order = await place(s, 'online');
      await pay(order);

      await refund(order);

      expect((await outcomeOf(push))['purchaseReversedAt']).toBeUndefined();
      expect((await totals()).counts.purchaseReversed).toBe(0);
    });
  });

  it('a listener failure is reported, never thrown into the order flow', async () => {
    const s = await shopper();
    await told(s, 10 * MINUTE);
    jest.spyOn(h.recorder, 'attribute').mockRejectedValueOnce(new Error('mongo down'));

    const order = await place(s);

    expect(order.status).toBe(OrderStatus.RESERVED);
    expect(h.sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
      notificationOutcome: { event: ORDER_CREATED_EVENT },
    });
  });
});
