/**
 * A store that stops trading, against a real MongoDB replica set
 * (`.claude/work/store-suspension-orders.md`).
 *
 * Real code: the trial scan and its sweep, StoreStopService, the admin
 * suspension, the order creation transaction, the per-order cancellation
 * claim (stock release, driver unassignment), the offer withdrawal and the
 * offer detail read. Stubbed side channels: the event bus, the cron lock
 * (runs the task), caches, the audit log (recorded), notifications (recorded).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/admin/__tests__/store-stop
 */
import { EstablishmentStatus, OfferStatus, OrderStatus, UserRole } from '@foodwaste/shared';
import type { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { CacheService } from '../../common/services/cache.service';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import type { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import type { NotificationService } from '../../notifications/services/notification.service';
import type { CreateOfferDto } from '../../offers/DTO/create-offer.dto';
import { OffersService } from '../../offers/offers.service';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import type { CreateOrderDto } from '../../orders/DTO/create-order.dto';
import { OrdersService } from '../../orders/order.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { PaymentSchema } from '../../payments/schemas/payment.schema';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import type { UpdateEstablishmentStatusDto } from '../dto/establishment-management.dto';
import type { AdminAuditService } from '../services/admin-audit.service';
import { EstablishmentManagementService } from '../services/establishment-management.service';
import { StoreStopService } from '../services/store-stop.service';
import { TrialExpiryTask } from '../tasks/trial-expiry.task';

const HOUR = 3_600_000;
const SECOND = 1000;
const SLOT = { startTime: '17:00', endTime: '18:00' };

describe('a store that stops trading (real MongoDB)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let offerModel: Model<OfferDocument>;
  let orderModel: Model<OrderDocument>;
  let orders: OrdersService;
  let offers: OffersService;
  let storeStop: StoreStopService;
  let task: TrialExpiryTask;
  let admin: EstablishmentManagementService;
  const emit = jest.fn().mockResolvedValue(undefined);
  const notices: ISendNotificationRequest[] = [];
  const logEstablishmentAction = jest.fn().mockResolvedValue(undefined);
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `store_stop_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    const paymentModel = connection.model('Payment', PaymentSchema);
    const attemptModel = connection.model('PaymentAttempt', PaymentAttemptSchema);
    for (const m of [
      establishmentModel,
      offerModel,
      orderModel,
      userModel,
      paymentModel,
      attemptModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    await connection.createCollection('sale_markers');

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      paymentModel,
      paymentAttemptModel: attemptModel,
      refundService: { processFullRefund: jest.fn() },
      konnectOrderService: { processRefundRequest: jest.fn() },
      configService: { get: (_key: string, fallback?: unknown) => fallback },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: { emit: jest.fn() },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });

    offers = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offers, {
      offerModel,
      logger: noop(),
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      establishmentsService: {
        findById: async (id: string) => {
          const doc = await establishmentModel.findById(id).lean();
          return doc;
        },
      },
    });

    const notifications = {
      queueNotification: jest.fn(async (request: ISendNotificationRequest) => {
        await Promise.resolve();
        notices.push(request);
      }),
    } as unknown as NotificationService;
    storeStop = new StoreStopService(establishmentModel, userModel, offers, orders, notifications);

    const cache = { del: jest.fn().mockResolvedValue(undefined) } as unknown as CacheService;
    task = new TrialExpiryTask(
      establishmentModel,
      { emit } as unknown as EventBusService,
      {
        runExclusive: async (_name: string, _ttl: number, run: () => Promise<unknown>) => {
          const result = await run();
          return result;
        },
      } as unknown as CronLockService,
      cache,
      storeStop,
    );
    admin = new EstablishmentManagementService(
      establishmentModel,
      orderModel,
      offerModel,
      { logEstablishmentAction } as unknown as AdminAuditService,
      { emit } as unknown as EventBusService,
      { get: jest.fn() } as unknown as ConfigService,
      {} as RegexSecurityUtil,
      cache,
      storeStop,
      notifications,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    emit.mockClear();
    logEstablishmentAction.mockClear();
    notices.length = 0;
    // Each case owns its stores; the scan reads all of them.
    await establishmentModel.deleteMany({});
  });

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  const customer = async (language = 'en'): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      email: `c-${id.toHexString()}@example.test`,
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phoneNumber: '+21620123456',
      preferences: { language },
    });
    return id;
  };

  const store = async (fields: Record<string, unknown> = {}): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id: id,
      name: 'Patisserie Lac',
      description: 'Bread and pastries',
      ownerId: new Types.ObjectId(),
      phoneNumber: '+21671000000',
      email: 'lac@example.test',
      type: 'bakery',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      subscriptionStatus: 'trial',
      trialEndsAt: new Date(Date.now() + 30 * 24 * HOUR),
      address: {
        street: '1 Rue du Lac',
        city: 'Tunis',
        postalCode: '1053',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
      ...fields,
    } as never);
    return id;
  };

  const bag = async (
    establishmentId: Types.ObjectId,
    fields: Record<string, unknown> = {},
  ): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      establishmentId,
      merchantId: new Types.ObjectId(),
      title: 'Surprise bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      totalQuantity: 5,
      reservedQuantity: 0,
      soldQuantity: 0,
      pricing: { originalPrice: 30, discountedPrice: 12 },
      availableFrom: new Date(Date.now() - HOUR),
      availableUntil: new Date(Date.now() + 6 * HOUR),
      pickupTimeSlots: [{ ...SLOT, currentOrders: 0 }],
      ...fields,
    } as never);
    return id;
  };

  /** An order already holding one bag of `offerId` (its reservation counted on the offer). */
  const openOrder = async (
    establishmentId: Types.ObjectId,
    offerId: Types.ObjectId,
    status: OrderStatus,
    fields: Record<string, unknown> = {},
  ): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    const customerId = (fields['customerId'] as Types.ObjectId | undefined) ?? (await customer());
    await offerModel.collection.updateOne({ _id: offerId }, { $inc: { reservedQuantity: 1 } });
    await orderModel.collection.insertOne({
      _id: id,
      orderNumber: `ORD-${id.toHexString().slice(-8)}`,
      customerId,
      merchantId: new Types.ObjectId(),
      establishmentId,
      status,
      deliveryMode: 'pickup',
      paymentStatus: 'pending',
      paymentDetails: { method: 'cash_on_pickup', amount: 12, currency: 'TND' },
      pricing: {
        subtotal: 12,
        discountAmount: 0,
        taxAmount: 0,
        deliveryFee: 0,
        total: 12,
        currency: 'TND',
      },
      items: [
        {
          offerId,
          offerTitle: 'Surprise bag',
          quantity: 1,
          unitPrice: 12,
          totalPrice: 12,
          originalPrice: 30,
          discountAmount: 18,
        },
      ],
      expiresAt: new Date(Date.now() + 8 * HOUR),
      pickupDetails: {
        timeSlot: SLOT,
        scheduledDate: new Date(Date.now() + 2 * HOUR),
        pickupCode: '1234',
        qrCode: `QR-${id.toHexString()}`,
      },
      createdAt: new Date(),
      ...fields,
    } as never);
    return id;
  };

  const orderOf = async (id: Types.ObjectId) => {
    const doc = await orderModel.findById(id).lean();
    return doc as unknown as Record<string, unknown> & { status: OrderStatus };
  };
  const offerOf = async (id: Types.ObjectId) => {
    const doc = await offerModel.findById(id).lean();
    return doc as unknown as { status: OfferStatus; reservedQuantity: number };
  };
  const stopOf = async (id: Types.ObjectId) => {
    const doc = await establishmentModel.findById(id).lean();
    return doc?.tradingStop;
  };

  const request = (offerId: Types.ObjectId, establishmentId: Types.ObjectId): CreateOrderDto =>
    ({
      items: [{ offerId: offerId.toHexString(), quantity: 1 }],
      establishmentId: establishmentId.toHexString(),
      pickupTimeSlot: SLOT,
      pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
      paymentMethod: 'cash_on_pickup',
    }) as CreateOrderDto;

  const codeOf = async (promise: Promise<unknown>): Promise<unknown> => {
    const error = (await promise.then(
      () => null,
      (e: unknown) => e,
    )) as { getResponse?: () => { code?: string } } | null;
    return error?.getResponse?.().code ?? error;
  };

  const suspend = async (
    id: Types.ObjectId,
    choice: Partial<Pick<UpdateEstablishmentStatusDto, 'suspensionKind' | 'openOrders'>> = {},
  ) => {
    const result = await admin.updateEstablishmentStatus(
      id.toHexString(),
      {
        status: EstablishmentStatus.SUSPENDED,
        reason: 'Hygiene inspection',
        sendNotification: false,
        ...choice,
      } as UpdateEstablishmentStatusDto,
      new Types.ObjectId().toHexString(),
      'ops@toofreshtowaste.com',
      '127.0.0.1',
      'jest',
    );
    return result;
  };

  // ─── Trial end ────────────────────────────────────────────────────────────

  describe('the trial scan', () => {
    it('cancels the open orders of a store whose trial ended, with TRIAL_EXPIRED, and releases their bags', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const reserved = await openOrder(shop, offer, OrderStatus.RESERVED);
      const confirmed = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const ready = await openOrder(shop, offer, OrderStatus.READY_FOR_PICKUP);

      await task.handleTrialExpiryScan();

      for (const id of [reserved, confirmed, ready]) {
        const order = await orderOf(id);
        expect(order.status).toBe(OrderStatus.CANCELLED);
        expect(order['cancellationCode']).toBe('TRIAL_EXPIRED');
        expect(order['cancellationReason']).toBe('The shop’s free trial ended');
      }
      const after = await offerOf(offer);
      expect(after.reservedQuantity).toBe(0);
      expect(after.status).toBe(OfferStatus.SUSPENDED);
      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.subscriptionStatus).toBe('suspended');
      expect(stored?.tradingStop).toMatchObject({ code: 'TRIAL_EXPIRED', cancelOpenOrders: true });
      expect(stored?.tradingStop?.settledAt).toBeInstanceOf(Date);
    });

    it('withdraws a SOLD_OUT offer too, so the released bags do not put it back on sale', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop, { totalQuantity: 1, status: OfferStatus.SOLD_OUT });
      await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleTrialExpiryScan();

      expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
    });

    it('unassigns the driver of a DRIVER_ASSIGNED order and leaves OUT_FOR_DELIVERY and PICKED_UP alone', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const driverId = new Types.ObjectId();
      const assigned = await openOrder(shop, offer, OrderStatus.DRIVER_ASSIGNED, {
        deliveryMode: 'delivery',
        driverId,
        driverAssignedAt: new Date(),
        storePayLock: { amount: 9.72 },
      });
      const onTheWay = await openOrder(shop, offer, OrderStatus.OUT_FOR_DELIVERY, {
        deliveryMode: 'delivery',
        driverId,
      });
      const collected = await openOrder(shop, offer, OrderStatus.PICKED_UP);

      await task.handleTrialExpiryScan();

      const released = await orderOf(assigned);
      expect(released.status).toBe(OrderStatus.CANCELLED);
      expect(released['driverId']).toBeNull();
      expect(released['storePayLock']).toBeUndefined();
      expect(released['driverUnassignments']).toEqual([
        expect.objectContaining({ driverId, auto: true, reason: 'The shop’s free trial ended' }),
      ]);
      expect((await orderOf(onTheWay)).status).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect((await orderOf(collected)).status).toBe(OrderStatus.PICKED_UP);
      // Only the cancelled order gave its bag back.
      expect((await offerOf(offer)).reservedQuantity).toBe(2);
    });

    it('tells each customer once, by push and email, in their language', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const french = await customer('fr');
      const arabic = await customer('ar');
      const first = await openOrder(shop, offer, OrderStatus.RESERVED, { customerId: french });
      await openOrder(shop, offer, OrderStatus.CONFIRMED, { customerId: arabic });

      await task.handleTrialExpiryScan();

      expect(notices).toHaveLength(4);
      const toFrench = notices.filter(n => n.target.userId === french.toHexString());
      expect(toFrench.map(n => n.type).sort()).toEqual(['email', 'push']);
      expect(toFrench[0]?.payload.title).toBe('Votre commande a été annulée');
      expect(toFrench[0]?.payload.body).toContain(`ORD-${first.toHexString().slice(-8)}`);
      expect(toFrench[0]?.payload.body).toContain('Vous n’avez rien à payer.');
      const toArabic = notices.filter(n => n.target.userId === arabic.toHexString());
      expect(toArabic[0]?.payload.title).toBe('تم إلغاء طلبك');

      // A second run (or the sweep) finds nothing more to do and tells no one again.
      await task.handleTrialExpiryScan();
      await task.handleStoreStopSweep();
      expect(notices).toHaveLength(4);
      expect(
        emit.mock.calls.filter(([name]) => name === 'establishment.trial.expired'),
      ).toHaveLength(1);
    });

    it('leaves a store whose trial has not ended yet trading', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() + HOUR) });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.RESERVED);

      await task.handleTrialExpiryScan();

      expect((await orderOf(id)).status).toBe(OrderStatus.RESERVED);
      expect((await offerOf(offer)).status).toBe(OfferStatus.ACTIVE);
      expect(await stopOf(shop)).toBeUndefined();
    });

    it('stops a store whose paid period ended with SUBSCRIPTION_EXPIRED', async () => {
      const shop = await store({
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: new Date(Date.now() - SECOND),
      });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleStoreStopSweep();

      expect(await orderOf(id)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'SUBSCRIPTION_EXPIRED',
      });
    });
  });

  // ─── Recovery ─────────────────────────────────────────────────────────────

  describe('the sweep', () => {
    it('finishes a stop the scan recorded but did not settle (a crash after the flip)', async () => {
      const shop = await store({
        subscriptionStatus: 'suspended',
        isActive: false,
        trialEndsAt: new Date(Date.now() - HOUR),
        tradingStop: {
          code: 'TRIAL_EXPIRED',
          at: new Date(Date.now() - HOUR),
          cancelOpenOrders: true,
        },
      });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleStoreStopSweep();

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    it('cancels nothing for a store that trades again before its stop was settled, and drops the stop', async () => {
      // The trial was extended after the stop was recorded.
      const shop = await store({
        subscriptionStatus: 'trial',
        trialEndsAt: new Date(Date.now() + 10 * 24 * HOUR),
        tradingStop: {
          code: 'TRIAL_EXPIRED',
          at: new Date(Date.now() - HOUR),
          cancelOpenOrders: true,
        },
      });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleStoreStopSweep();

      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
      expect((await offerOf(offer)).status).toBe(OfferStatus.ACTIVE);
      expect(await stopOf(shop)).toBeUndefined();
      expect(notices).toHaveLength(0);
    });
  });

  // ─── Admin suspension ─────────────────────────────────────────────────────

  describe('an admin suspension', () => {
    it('cancels the open orders by default, with STORE_SUSPENDED, and the audit lists them', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.RESERVED);

      await suspend(shop);

      expect(await orderOf(id)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'STORE_SUSPENDED',
        cancellationReason: 'The shop was suspended: Hygiene inspection',
      });
      expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
      expect(logEstablishmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: expect.objectContaining({
            suspensionKind: 'administrative',
            openOrders: 'cancel',
            cancelledOrders: [`ORD-${id.toHexString().slice(-8)}`],
          }),
        }),
      );
      expect(await stopOf(shop)).toMatchObject({ code: 'STORE_SUSPENDED', kind: 'administrative' });
    });

    it('keeps the open orders when asked, withdraws the offers, and the store can still finish them', async () => {
      const shop = await store();
      // A real user row: the order read populates its merchant.
      const merchantId = await customer();
      await establishmentModel.updateOne({ _id: shop }, { $set: { ownerId: merchantId } });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED, { merchantId });

      await suspend(shop, { suspensionKind: 'subscription', openOrders: 'keep' });

      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
      expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
      expect(notices).toHaveLength(0);
      // The sweep honours the choice.
      await task.handleStoreStopSweep();
      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);

      await orders.updateStatus(
        id.toHexString(),
        { status: OrderStatus.READY_FOR_PICKUP } as never,
        merchantId.toHexString(),
        UserRole.MERCHANT,
      );
      expect((await orderOf(id)).status).toBe(OrderStatus.READY_FOR_PICKUP);
    });

    it('refuses a safety suspension that keeps the orders, before anything is written', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      expect(await codeOf(suspend(shop, { suspensionKind: 'safety', openOrders: 'keep' }))).toBe(
        'SAFETY_SUSPENSION_CANCELS_ORDERS',
      );

      expect((await establishmentModel.findById(shop).lean())?.status).toBe(
        EstablishmentStatus.ACTIVE,
      );
      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
      expect((await offerOf(offer)).status).toBe(OfferStatus.ACTIVE);
    });

    it('a reactivation drops the stop', async () => {
      const shop = await store();
      await suspend(shop);

      await admin.updateEstablishmentStatus(
        shop.toHexString(),
        {
          status: EstablishmentStatus.ACTIVE,
          reason: 'Inspection passed',
          sendNotification: false,
        } as UpdateEstablishmentStatusDto,
        new Types.ObjectId().toHexString(),
        'ops@toofreshtowaste.com',
        '127.0.0.1',
        'jest',
      );

      expect(await stopOf(shop)).toBeUndefined();
    });
  });

  // ─── Order creation ───────────────────────────────────────────────────────

  describe('order creation', () => {
    it('refuses an order once the trial has ended, before the scan ran, and moves no stock', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const who = await customer();

      expect(await codeOf(orders.create(request(offer, shop), who.toHexString()))).toBe(
        'STORE_NOT_TRADING',
      );
      expect((await offerOf(offer)).reservedQuantity).toBe(0);
      expect(await orderModel.countDocuments({ customerId: who })).toBe(0);
    });

    it('refuses an order of an admin-suspended store', async () => {
      // Offers still ACTIVE: the clock rule holds even if the withdrawal failed.
      const shop = await store({ status: EstablishmentStatus.SUSPENDED });
      const offer = await bag(shop);

      expect(
        await codeOf(orders.create(request(offer, shop), (await customer()).toHexString())),
      ).toBe('STORE_NOT_TRADING');
    });

    it('takes the order of a store still trading', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() + HOUR) });
      const offer = await bag(shop);

      const order = await orders.create(request(offer, shop), (await customer()).toHexString());

      expect(order.status).toBe(OrderStatus.RESERVED);
    });
  });

  // ─── Offers ───────────────────────────────────────────────────────────────

  describe('offers', () => {
    it('offer detail answers 404 to a customer once the store stopped, and still shows it to the owner', async () => {
      const ownerId = new Types.ObjectId();
      const shop = await store({ ownerId, trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const customerViewer = { userId: (await customer()).toHexString(), role: UserRole.CONSUMER };

      expect(await codeOf(offers.findById(offer.toHexString(), customerViewer))).toBe(
        'OFFER_NOT_FOUND',
      );
      const seen = await offers.findById(offer.toHexString(), {
        userId: ownerId.toHexString(),
        role: UserRole.MERCHANT,
      });
      expect(String(seen._id)).toBe(offer.toHexString());
      // The store's trading fields never reach the answer.
      expect((seen as unknown as Record<string, unknown>)['_store']).toBeUndefined();
    });

    it('offer detail still answers a customer while the store trades', async () => {
      const shop = await store();
      const offer = await bag(shop);

      const seen = await offers.findById(offer.toHexString(), {
        userId: (await customer()).toHexString(),
        role: UserRole.CONSUMER,
      });

      expect(String(seen._id)).toBe(offer.toHexString());
    });

    it('refuses a new offer for an admin-suspended store', async () => {
      const ownerId = new Types.ObjectId();
      const shop = await store({ ownerId, status: EstablishmentStatus.SUSPENDED });

      expect(
        await codeOf(
          offers.create(
            { establishmentId: shop.toHexString() } as CreateOfferDto,
            ownerId.toHexString(),
            UserRole.MERCHANT,
          ),
        ),
      ).toBe('ESTABLISHMENT_SUSPENDED');
    });

    it('refuses a new offer once the trial ended by the clock', async () => {
      const ownerId = new Types.ObjectId();
      const shop = await store({ ownerId, trialEndsAt: new Date(Date.now() - SECOND) });

      expect(
        await codeOf(
          offers.create(
            { establishmentId: shop.toHexString() } as CreateOfferDto,
            ownerId.toHexString(),
            UserRole.MERCHANT,
          ),
        ),
      ).toBe('TRIAL_EXPIRED');
    });
  });

  // ─── Account closure ──────────────────────────────────────────────────────

  describe('account closure', () => {
    it('cancels a RESERVED order (owner, 2026-11-21) and releases its bag, with no store code', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const who = await customer();
      const id = await openOrder(shop, offer, OrderStatus.RESERVED, { customerId: who });

      await orders.cancelUserPendingOrders(who.toHexString(), 'Account closed');

      const order = await orderOf(id);
      expect(order.status).toBe(OrderStatus.CANCELLED);
      expect(order['cancellationCode']).toBeUndefined();
      expect((await offerOf(offer)).reservedQuantity).toBe(0);
    });

    it('leaves a DRIVER_ASSIGNED order of a closed account to its driver, as before', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const who = await customer();
      const id = await openOrder(shop, offer, OrderStatus.DRIVER_ASSIGNED, {
        customerId: who,
        deliveryMode: 'delivery',
        driverId: new Types.ObjectId(),
      });

      await orders.cancelUserPendingOrders(who.toHexString(), 'Account closed');

      expect((await orderOf(id)).status).toBe(OrderStatus.DRIVER_ASSIGNED);
    });
  });
});
