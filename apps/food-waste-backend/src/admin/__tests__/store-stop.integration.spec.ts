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
import type { EventEmitter2 } from '@nestjs/event-emitter';
import Bull from 'bull';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { insertActiveShopOwner } from '../../../test/helpers/active-shop-owner';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import type { CacheService } from '../../common/services/cache.service';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import type { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { EstablishmentsService } from '../../establishments/establishments.service';
import { trialEndAtTunisMidnight } from '../../establishments/utils/store-trading.util';
import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import { NotificationService } from '../../notifications/services/notification.service';
import type { CreateOfferDto } from '../../offers/DTO/create-offer.dto';
import { OffersService } from '../../offers/offers.service';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import type { CreateOrderDto } from '../../orders/DTO/create-order.dto';
import { OrdersService } from '../../orders/order.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { PaymentSchema } from '../../payments/schemas/payment.schema';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import type {
  ExtendTrialDto,
  MarkAsPaidDto,
  UpdateEstablishmentStatusDto,
} from '../dto/establishment-management.dto';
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
  let userModel: Model<UserDocument>;
  let orders: OrdersService;
  let offers: OffersService;
  let storeStop: StoreStopService;
  let task: TrialExpiryTask;
  let admin: EstablishmentManagementService;
  const emit = jest.fn().mockResolvedValue(undefined);
  const notices: ISendNotificationRequest[] = [];
  const logEstablishmentAction = jest.fn().mockResolvedValue(undefined);
  /** The Bull job id of each notice a stop queued, in order. */
  const jobIds: string[] = [];
  let enqueueNotification: jest.Mock;
  /** What the stubbed queue does unless a case says otherwise: records the notice and its job id. */
  const recordNotice = async (
    request: ISendNotificationRequest,
    options: { jobId: string },
  ): Promise<void> => {
    await Promise.resolve();
    notices.push(request);
    jobIds.push(options.jobId);
  };
  const processFullRefund = jest.fn();
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);
  /** Spies a case sets up; restored after it. */
  const spies: Array<{ mockRestore: () => void }> = [];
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
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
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
      refundService: { processFullRefund },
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
      cacheService: { invalidateNamespace },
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
      enqueueNotification: jest.fn(),
    } as unknown as NotificationService;
    enqueueNotification = (notifications as unknown as { enqueueNotification: jest.Mock })
      .enqueueNotification;
    const cache = { del: jest.fn().mockResolvedValue(undefined) } as unknown as CacheService;
    storeStop = new StoreStopService(
      establishmentModel,
      userModel,
      offers,
      orders,
      notifications,
      { logEstablishmentAction } as unknown as AdminAuditService,
      cache,
      storePageRevalidationStub(),
    );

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
      storePageRevalidationStub(),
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
      storePageRevalidationStub(),
      defaultBagListingStub(),
      notifications,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  afterEach(() => {
    for (const spy of spies.splice(0)) {
      spy.mockRestore();
    }
  });

  beforeEach(async () => {
    emit.mockReset();
    emit.mockResolvedValue(undefined);
    logEstablishmentAction.mockClear();
    invalidateNamespace.mockClear();
    processFullRefund.mockReset();
    processFullRefund.mockResolvedValue({ success: true });
    notices.length = 0;
    jobIds.length = 0;
    enqueueNotification.mockReset();
    enqueueNotification.mockImplementation(recordNotice);
    // Each case owns its stores and orders; the scan and the sweep read all of them.
    await establishmentModel.deleteMany({});
    await orderModel.deleteMany({});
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
      ownerId: await insertActiveShopOwner(connection),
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
      expect(released['driverAssignedAt']).toBeUndefined();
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

    it('stops a store whose paid period ended a minute ago at the next sweep, not at midnight', async () => {
      const shop = await store({
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: new Date(Date.now() - 60 * SECOND),
      });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleStoreStopSweep();

      expect(await orderOf(id)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'SUBSCRIPTION_EXPIRED',
      });
      expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
    });

    it('never overrides an admin stop: orders an admin kept stay open when the trial then ends', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { suspensionKind: 'subscription', openOrders: 'keep' });
      const adminStop = await stopOf(shop);
      await establishmentModel.updateOne(
        { _id: shop },
        { $set: { trialEndsAt: new Date(Date.now() - SECOND) } },
      );

      await task.handleTrialExpiryScan();

      expect((await orderOf(kept)).status).toBe(OrderStatus.CONFIRMED);
      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.subscriptionStatus).toBe('suspended');
      expect(stored?.isActive).toBe(false);
      expect(stored?.tradingStop).toEqual(adminStop);
    });

    it('replaces an old admin stop left on a store that trades again, and cancels its orders', async () => {
      // Reactivated on schedule: ACTIVE again, its settled suspension still stored.
      const shop = await store({
        trialEndsAt: new Date(Date.now() - SECOND),
        tradingStop: {
          code: 'STORE_SUSPENDED',
          at: new Date(Date.now() - 48 * HOUR),
          kind: 'administrative',
          cancelOpenOrders: false,
          settledAt: new Date(Date.now() - 48 * HOUR),
        },
      });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleTrialExpiryScan();

      expect(await orderOf(id)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'TRIAL_EXPIRED',
      });
      expect(await stopOf(shop)).toMatchObject({ code: 'TRIAL_EXPIRED', cancelOpenOrders: true });
    });

    it.each([
      [
        'establishment.trial.expired',
        { subscriptionStatus: 'trial', trialEndsAt: new Date(Date.now() - SECOND) },
      ],
      [
        'establishment.subscription.expired',
        { subscriptionStatus: 'paid', subscriptionExpiresAt: new Date(Date.now() - SECOND) },
      ],
    ])('settles the stop before %s tells the owner', async (event, fields) => {
      const shop = await store(fields);
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      let statusWhenTold: OrderStatus | undefined;
      emit.mockImplementation(async (name: string) => {
        if (name === event) {
          statusWhenTold = (await orderOf(id)).status;
        }
      });

      await task.handleTrialExpiryScan();

      expect(statusWhenTold).toBe(OrderStatus.CANCELLED);
    });

    it('records its stop on a suspended store that has none yet (suspended before stops were recorded)', async () => {
      const shop = await store({
        status: EstablishmentStatus.SUSPENDED,
        isActive: false,
        trialEndsAt: new Date(Date.now() - SECOND),
      });

      await task.handleTrialExpiryScan();

      expect(await stopOf(shop)).toMatchObject({ code: 'TRIAL_EXPIRED', cancelOpenOrders: true });
    });

    it('a failing warning step still stops the stores whose trial ended', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const warn = jest
        .spyOn(task as unknown as { notifyExpiringSoon: () => Promise<void> }, 'notifyExpiringSoon')
        .mockRejectedValueOnce(new Error('warning failed'));
      spies.push(warn);

      await task.handleTrialExpiryScan();

      expect(warn).toHaveBeenCalled();
      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
    });

    it('two overlapping scans stop the store, tell the owner and each customer once', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await Promise.all([task.handleTrialExpiryScan(), task.handleTrialExpiryScan()]);

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect(
        emit.mock.calls.filter(([name]) => name === 'establishment.trial.expired'),
      ).toHaveLength(1);
      expect(notices).toHaveLength(2);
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
      // Nothing left to do: the stop is settled, orders kept.
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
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
          offers.create({ establishmentId: shop.toHexString() } as CreateOfferDto, {
            userId: ownerId.toHexString(),
            role: UserRole.MERCHANT,
          }),
        ),
      ).toBe('ESTABLISHMENT_SUSPENDED');
    });

    it('refuses a new offer once the trial ended by the clock', async () => {
      const ownerId = new Types.ObjectId();
      const shop = await store({ ownerId, trialEndsAt: new Date(Date.now() - SECOND) });

      expect(
        await codeOf(
          offers.create({ establishmentId: shop.toHexString() } as CreateOfferDto, {
            userId: ownerId.toHexString(),
            role: UserRole.MERCHANT,
          }),
        ),
      ).toBe('TRIAL_EXPIRED');
    });
  });

  // ─── Settling, under change ───────────────────────────────────────────────

  const reactivate = async (id: Types.ObjectId) => {
    const result = await admin.updateEstablishmentStatus(
      id.toHexString(),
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
    return result;
  };

  /** A held online payment for `orderId`: its cancellation goes through the refund. */
  const heldPayment = async (orderId: Types.ObjectId): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('payments').insertOne({
      _id: id,
      orderId,
      merchantTransactionId: `TX-${id.toHexString()}`,
      amount: 12,
      currency: 'TND',
      status: 'held',
      createdAt: new Date(),
    });
    return id;
  };

  /** A store the scan stopped (trial ended) and has not settled yet. */
  const unsettledTrialStop = (at = new Date(Date.now() - HOUR)) => ({
    subscriptionStatus: 'suspended',
    isActive: false,
    trialEndsAt: at,
    tradingStop: { code: 'TRIAL_EXPIRED', at, cancelOpenOrders: true },
  });

  /** Runs `between` right after the first order of a settle is cancelled. */
  const afterFirstCancel = (between: () => Promise<void>): void => {
    const target = orders as unknown as {
      cancelOneOrder: (...args: unknown[]) => Promise<unknown>;
    };
    const original = target.cancelOneOrder.bind(orders);
    const spy = jest.spyOn(target, 'cancelOneOrder').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      await between();
      return result;
    });
    spies.push(spy);
  };

  const statusesOf = async (ids: Types.ObjectId[]) => {
    const docs = await Promise.all(ids.map(orderOf));
    return docs.map(d => d.status).sort();
  };

  describe('settling while the store changes', () => {
    it('stops cancelling once the store trades again part way, and does not mark the stop settled', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const first = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const second = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      // Paid meanwhile (the Konnect webhook leaves the stop stored).
      afterFirstCancel(async () => {
        await establishmentModel.updateOne(
          { _id: shop },
          {
            $set: {
              subscriptionStatus: 'paid',
              isActive: true,
              subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * HOUR),
            },
          },
        );
      });

      await storeStop.settle(shop.toHexString());

      expect(await statusesOf([first, second])).toEqual(
        [OrderStatus.CANCELLED, OrderStatus.CONFIRMED].sort(),
      );
      expect((await stopOf(shop))?.settledAt).toBeUndefined();
    });

    it('a newer stop recorded meanwhile is not settled by the older one, nor given its choice', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const first = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const second = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const newer = {
        code: 'STORE_SUSPENDED',
        at: new Date(),
        kind: 'subscription',
        cancelOpenOrders: false,
      };
      afterFirstCancel(async () => {
        await establishmentModel.updateOne(
          { _id: shop },
          { $set: { status: EstablishmentStatus.SUSPENDED, tradingStop: newer } },
        );
      });

      await storeStop.settle(shop.toHexString());

      expect(await statusesOf([first, second])).toEqual(
        [OrderStatus.CANCELLED, OrderStatus.CONFIRMED].sort(),
      );
      const stored = await stopOf(shop);
      expect(stored).toMatchObject({ code: 'STORE_SUSPENDED', cancelOpenOrders: false });
      expect(stored?.settledAt).toBeUndefined();
    });

    it('one store whose orders keep failing does not starve the stores behind it', async () => {
      // Oldest of all, and no stop to settle: never one of the sweep's slots.
      await store();
      await store({
        tradingStop: {
          code: 'TRIAL_EXPIRED',
          at: new Date(Date.now() - 2 * HOUR),
          cancelOpenOrders: true,
          settledAt: new Date(Date.now() - HOUR),
        },
      });
      // Created first of the unsettled, so it is the oldest stop; its refund always fails.
      const stuck = await store(unsettledTrialStop());
      const stuckOffer = await bag(stuck);
      const stuckOrder = await openOrder(stuck, stuckOffer, OrderStatus.CONFIRMED);
      await heldPayment(stuckOrder);
      const next = await store(unsettledTrialStop());
      const nextOffer = await bag(next);
      const nextOrder = await openOrder(next, nextOffer, OrderStatus.CONFIRMED);
      processFullRefund.mockResolvedValue({ success: false, error: 'gateway down' });

      await storeStop.settlePending(1);
      await storeStop.settlePending(1);

      expect((await orderOf(stuckOrder)).status).toBe(OrderStatus.CONFIRMED);
      expect((await stopOf(stuck))?.settledAt).toBeUndefined();
      expect((await stopOf(stuck))?.lastTriedAt).toBeInstanceOf(Date);
      expect((await orderOf(nextOrder)).status).toBe(OrderStatus.CANCELLED);
      expect((await stopOf(next))?.settledAt).toBeInstanceOf(Date);
    });

    it('a store whose settle throws goes behind the others in the next sweep', async () => {
      const broken = await store(unsettledTrialStop());
      await bag(broken);
      const next = await store(unsettledTrialStop());
      await bag(next);
      spies.push(
        jest
          .spyOn(offers, 'deactivateEstablishmentOffers')
          .mockRejectedValueOnce(new Error('offers unreachable')),
      );

      await storeStop.settlePending(1);
      await storeStop.settlePending(1);

      expect((await stopOf(broken))?.settledAt).toBeUndefined();
      expect((await stopOf(broken))?.lastTriedAt).toBeInstanceOf(Date);
      expect((await stopOf(next))?.settledAt).toBeInstanceOf(Date);
    });

    it('refunds an online-paid order it cancels and tells the customer so', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED, { paymentStatus: 'paid' });
      const paymentId = await heldPayment(id);

      await storeStop.settle(shop.toHexString());

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect(processFullRefund).toHaveBeenCalledWith(
        paymentId.toHexString(),
        'The shop’s free trial ended',
        expect.anything(),
      );
      expect(notices.map(n => n.payload.body)).toEqual([
        expect.stringContaining('Your payment will be refunded.'),
        expect.stringContaining('Your payment will be refunded.'),
      ]);
    });

    it('still tells customers, in English, when their languages cannot be read', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      await openOrder(shop, offer, OrderStatus.CONFIRMED, { customerId: await customer('fr') });
      spies.push(
        jest.spyOn(userModel, 'find').mockImplementationOnce(() => {
          throw new Error('users unreachable');
        }),
      );

      await storeStop.settle(shop.toHexString());

      expect(notices).toHaveLength(2);
      expect(notices[0]?.payload.title).toBe('Your order was cancelled');
    });

    it('drops the cached discovery lists when it withdraws offers', async () => {
      const shop = await store(unsettledTrialStop());
      await bag(shop);

      await storeStop.settle(shop.toHexString());

      expect(invalidateNamespace).toHaveBeenCalled();
    });
  });

  describe('an admin suspension, when something fails', () => {
    it('a cancellation that fails is left for the sweep: listed in the audit, the stop not settled, then retried', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED, { paymentStatus: 'paid' });
      await heldPayment(id);
      processFullRefund.mockResolvedValueOnce({ success: false, error: 'gateway down' });

      await suspend(shop);

      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
      expect((await stopOf(shop))?.settledAt).toBeUndefined();
      expect(logEstablishmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: expect.objectContaining({ ordersLeftForSweep: [id.toHexString()] }),
        }),
      );

      await task.handleStoreStopSweep();

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    it('a store write failing after the save leaves the suspension, its stop and its audit', async () => {
      const shop = await store();
      const offer = await bag(shop);
      await openOrder(shop, offer, OrderStatus.CONFIRMED);
      spies.push(
        jest.spyOn(establishmentModel, 'updateOne').mockImplementationOnce(() => {
          throw new Error('write failed');
        }),
      );

      await suspend(shop);

      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.status).toBe(EstablishmentStatus.SUSPENDED);
      expect(stored?.tradingStop).toMatchObject({
        code: 'STORE_SUSPENDED',
        cancelOpenOrders: true,
      });
      expect(logEstablishmentAction).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('admin.establishment.suspended', expect.anything());
    });

    it('settling that throws leaves the suspension, its stop and its audit; the sweep finishes it', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      spies.push(
        jest
          .spyOn(offers, 'deactivateEstablishmentOffers')
          .mockRejectedValueOnce(new Error('offers unreachable')),
      );

      await suspend(shop);

      expect((await establishmentModel.findById(shop).lean())?.status).toBe(
        EstablishmentStatus.SUSPENDED,
      );
      expect((await stopOf(shop))?.settledAt).toBeUndefined();
      expect(logEstablishmentAction).toHaveBeenCalledTimes(1);
      // The audit says nothing was done, rather than inventing a result
      // (toHaveLength: an equality check would ignore undefined entries).
      const [entry] = logEstablishmentAction.mock.calls[0] as [
        {
          newValue: {
            offersWithdrawn: number;
            cancelledOrders: unknown[];
            ordersLeftForSweep: unknown[];
          };
        },
      ];
      expect(entry.newValue.offersWithdrawn).toBe(0);
      expect(entry.newValue.cancelledOrders).toHaveLength(0);
      expect(entry.newValue.ordersLeftForSweep).toHaveLength(0);

      await task.handleStoreStopSweep();

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    it('a blank reason stores the plain suspension text, with no ": "', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await admin.updateEstablishmentStatus(
        shop.toHexString(),
        {
          status: EstablishmentStatus.SUSPENDED,
          reason: '   ',
          sendNotification: false,
        } as UpdateEstablishmentStatusDto,
        new Types.ObjectId().toHexString(),
        'ops@toofreshtowaste.com',
        '127.0.0.1',
        'jest',
      );

      expect((await orderOf(id))['cancellationReason']).toBe('The shop was suspended');
    });
  });

  describe('an admin reactivation of a store whose subscription is still over', () => {
    it('stops it again with SUBSCRIPTION_EXPIRED and cancels the orders it had kept', async () => {
      const shop = await store({
        subscriptionStatus: 'suspended',
        isActive: false,
        trialEndsAt: null,
        subscriptionExpiresAt: new Date(Date.now() - 24 * HOUR),
      });
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { suspensionKind: 'subscription', openOrders: 'keep' });
      expect((await orderOf(kept)).status).toBe(OrderStatus.CONFIRMED);

      await reactivate(shop);

      expect(await orderOf(kept)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'SUBSCRIPTION_EXPIRED',
      });
      const stop = await stopOf(shop);
      expect(stop).toMatchObject({ code: 'SUBSCRIPTION_EXPIRED', cancelOpenOrders: true });
      expect(stop?.settledAt).toBeInstanceOf(Date);
    });

    it('stops it again with TRIAL_EXPIRED when its trial ended by the clock before the scan', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() + HOUR) });
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { openOrders: 'keep' });
      await establishmentModel.updateOne(
        { _id: shop },
        { $set: { trialEndsAt: new Date(Date.now() - SECOND) } },
      );

      await reactivate(shop);

      expect(await orderOf(kept)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'TRIAL_EXPIRED',
      });
      expect(await stopOf(shop)).toMatchObject({ code: 'TRIAL_EXPIRED' });
    });
  });

  describe('trial ends written by an admin', () => {
    const isTunisMidnight = (date: Date | undefined | null): boolean =>
      date instanceof Date &&
      trialEndAtTunisMidnight(date).getTime() === date.getTime() &&
      TimezoneUtil.getStartOfDay(date).getTime() === date.getTime();

    it('approval stores a trial end at a Tunis midnight', async () => {
      const shop = await store({ status: EstablishmentStatus.PENDING, trialEndsAt: null });

      await admin.approveEstablishment(
        shop.toHexString(),
        { approved: true, sendNotification: false } as never,
        new Types.ObjectId().toHexString(),
        'ops@toofreshtowaste.com',
        '127.0.0.1',
        'jest',
      );

      const stored = (await establishmentModel.findById(shop).lean())?.trialEndsAt;
      expect(isTunisMidnight(stored)).toBe(true);
    });

    it('an extension stores, audits and announces the same Tunis-midnight end', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() + HOUR) });

      await admin.extendTrial(
        shop.toHexString(),
        { extendByDays: 10 } as never,
        new Types.ObjectId().toHexString(),
        'ops@toofreshtowaste.com',
        '127.0.0.1',
        'jest',
      );

      const stored = (await establishmentModel.findById(shop).lean())?.trialEndsAt;
      expect(isTunisMidnight(stored)).toBe(true);
      expect(logEstablishmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: expect.objectContaining({ trialEndsAt: stored }),
        }),
      );
      expect(emit).toHaveBeenCalledWith(
        'establishment.trial.extended',
        expect.objectContaining({ newTrialEndsAt: stored }),
      );
    });
  });

  describe('admins and a stopped store', () => {
    const asAdmin = { userId: new Types.ObjectId().toHexString(), role: UserRole.ADMIN };

    it.each([
      [
        'suspended by an admin',
        { status: EstablishmentStatus.SUSPENDED },
        'ESTABLISHMENT_SUSPENDED',
      ],
      ['whose trial ended', { trialEndsAt: new Date(Date.now() - SECOND) }, 'TRIAL_EXPIRED'],
    ])('no admin route puts an offer of a store %s back on sale', async (_label, fields, code) => {
      const shop = await store(fields);
      const offer = await bag(shop, { status: OfferStatus.SUSPENDED });

      expect(
        await codeOf(offers.updateStatus(offer.toHexString(), OfferStatus.ACTIVE, asAdmin)),
      ).toBe(code);
      expect(
        await codeOf(
          offers.update(
            offer.toHexString(),
            { status: OfferStatus.ACTIVE } as never,
            asAdmin.userId,
            UserRole.ADMIN,
          ),
        ),
      ).toBe(code);
      expect(
        await codeOf(
          offers.reactivateOffer(
            offer.toHexString(),
            {
              availableFrom: new Date(Date.now() + HOUR).toISOString(),
              availableUntil: new Date(Date.now() + 5 * HOUR).toISOString(),
              pickupTimeSlots: [SLOT],
            } as never,
            asAdmin.userId,
            UserRole.ADMIN,
          ),
        ),
      ).toBe(code);
      expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
    });

    it('a signed-out reader gets 404 for an offer of a stopped store', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);

      expect(await codeOf(offers.findById(offer.toHexString()))).toBe('OFFER_NOT_FOUND');
    });

    it('a signed-out reader still reads an offer of a store that trades', async () => {
      const shop = await store();
      const offer = await bag(shop);

      const seen = await offers.findById(offer.toHexString());

      expect(String(seen._id)).toBe(offer.toHexString());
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
  // ─── Follow-ups (2026-11-21) ──────────────────────────────────────────────

  const SYSTEM_ACTOR = '000000000000000000000000';
  const numberOf = (id: Types.ObjectId): string => `ORD-${id.toHexString().slice(-8)}`;
  const systemAudits = () =>
    (logEstablishmentAction.mock.calls as Array<[{ adminId: string }]>)
      .map(([entry]) => entry)
      .filter(entry => entry.adminId === SYSTEM_ACTOR);
  const setStatus = async (
    id: Types.ObjectId,
    status: EstablishmentStatus,
    extra: Partial<UpdateEstablishmentStatusDto> = {},
  ) => {
    const result = await admin.updateEstablishmentStatus(
      id.toHexString(),
      { status, reason: 'Closed for works', sendNotification: false, ...extra } as never,
      new Types.ObjectId().toHexString(),
      'ops@toofreshtowaste.com',
      '127.0.0.1',
      'jest',
    );
    return result;
  };
  /** An order a crashed settle left: cancelled with its code, nobody told yet. */
  const crashLeftOrder = async (
    shop: Types.ObjectId,
    offer: Types.ObjectId,
    fields: Record<string, unknown> = {},
  ): Promise<Types.ObjectId> => {
    const id = await openOrder(shop, offer, OrderStatus.CANCELLED, {
      cancellationCode: 'TRIAL_EXPIRED',
      cancellationReason: 'The shop’s free trial ended',
      cancelledAt: new Date(Date.now() - 5 * 60 * SECOND),
      cancelledBy: 'system',
      // As the cancellation claim writes it.
      storeStopNoticePending: true,
      ...fields,
    });
    return id;
  };

  describe('the driver of an order a stop cancels', () => {
    it('is returned with the cancellation and told by push, in their language, not to collect it', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const driverId = await customer('fr');
      const id = await openOrder(shop, offer, OrderStatus.DRIVER_ASSIGNED, {
        deliveryMode: 'delivery',
        driverId,
        driverAssignedAt: new Date(),
      });

      const result = await storeStop.settle(shop.toHexString());

      expect(result?.cancelled).toEqual([
        expect.objectContaining({ orderId: id.toHexString(), driverId: driverId.toHexString() }),
      ]);
      const toDriver = notices.filter(n => n.target.userId === driverId.toHexString());
      // Push and email: an account notice, so a driver who muted order updates still learns it.
      expect(toDriver.map(n => n.type).sort()).toEqual(['email', 'push']);
      for (const notice of toDriver) {
        expect(notice).toMatchObject({
          trigger: 'driver_order_cancelled',
          payload: { title: 'Livraison annulée', data: { orderId: id.toHexString() } },
        });
        expect(notice.payload.body).toContain(numberOf(id));
        expect(notice.payload.body).toContain('Ne passez pas la récupérer.');
      }
      // Once, however often it runs.
      await task.handleStoreStopSweep();
      expect(notices.filter(n => n.target.userId === driverId.toHexString())).toHaveLength(2);
    });

    it('tells no driver for an order that had none', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      await openOrder(shop, offer, OrderStatus.CONFIRMED);

      const result = await storeStop.settle(shop.toHexString());

      expect(result?.cancelled[0]?.driverId).toBeUndefined();
      expect(notices.map(n => n.trigger)).toEqual(['order_cancelled', 'order_cancelled']);
    });

    it('is not the driver an earlier timeout released', async () => {
      // Released by its timeout, back to CONFIRMED, then the stop cancels it.
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const earlier = await customer();
      await openOrder(shop, offer, OrderStatus.CONFIRMED, {
        deliveryMode: 'delivery',
        driverId: null,
        driverUnassignments: [
          { driverId: earlier, auto: true, at: new Date(Date.now() - HOUR), reason: 'timeout' },
        ],
      });

      await storeStop.settle(shop.toHexString());

      expect(notices.filter(n => n.target.userId === earlier.toHexString())).toHaveLength(0);
      expect(notices).toHaveLength(2);
    });
  });

  describe('INACTIVE and REJECTED stop trading', () => {
    it.each([EstablishmentStatus.INACTIVE, EstablishmentStatus.REJECTED])(
      'an admin moving a trading store to %s withdraws its offers and cancels its open orders, whatever choice is sent',
      async status => {
        const shop = await store();
        const offer = await bag(shop);
        const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

        // The choice fields are for SUSPENDED only: ignored here.
        await setStatus(shop, status, { openOrders: 'keep', suspensionKind: 'subscription' });

        expect(await orderOf(id)).toMatchObject({
          status: OrderStatus.CANCELLED,
          cancellationCode: 'STORE_SUSPENDED',
          cancellationReason: 'The shop was suspended: Closed for works',
        });
        expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
        const stored = await establishmentModel.findById(shop).lean();
        expect(stored?.status).toBe(status);
        expect(stored?.isActive).toBe(false);
        expect(stored?.tradingStop).toMatchObject({
          code: 'STORE_SUSPENDED',
          cancelOpenOrders: true,
          reason: 'Closed for works',
        });
        expect(stored?.tradingStop?.kind).toBeUndefined();
        expect(stored?.tradingStop?.settledAt).toBeInstanceOf(Date);
        expect(stored?.rejectionReason).toBe(
          status === EstablishmentStatus.REJECTED ? 'Closed for works' : undefined,
        );
        expect(notices.filter(n => n.trigger === 'order_cancelled')).toHaveLength(2);
        // One audit entry, the request's own, listing the orders.
        expect(logEstablishmentAction).toHaveBeenCalledTimes(1);
        expect(logEstablishmentAction).toHaveBeenCalledWith(
          expect.objectContaining({
            newValue: expect.objectContaining({
              stopCode: 'STORE_SUSPENDED',
              cancelledOrders: [numberOf(id)],
            }),
          }),
        );
      },
    );

    it.each([EstablishmentStatus.INACTIVE, EstablishmentStatus.REJECTED])(
      'refuses an order of a %s store, even with its offers still on sale',
      async status => {
        const shop = await store({ status });
        const offer = await bag(shop);

        expect(
          await codeOf(orders.create(request(offer, shop), (await customer()).toHexString())),
        ).toBe('STORE_NOT_TRADING');
        expect((await offerOf(offer)).reservedQuantity).toBe(0);
      },
    );

    it('refuses a new offer for a REJECTED store, with the suspended copy', async () => {
      const ownerId = new Types.ObjectId();
      const shop = await store({ ownerId, status: EstablishmentStatus.REJECTED });

      expect(
        await codeOf(
          offers.create({ establishmentId: shop.toHexString() } as CreateOfferDto, {
            userId: ownerId.toHexString(),
            role: UserRole.MERCHANT,
          }),
        ),
      ).toBe('ESTABLISHMENT_SUSPENDED');
    });

    it('the scan keeps the stop of an INACTIVE store whose trial then ends', async () => {
      const shop = await store();
      await setStatus(shop, EstablishmentStatus.INACTIVE);
      const adminStop = await stopOf(shop);
      await establishmentModel.updateOne(
        { _id: shop },
        { $set: { trialEndsAt: new Date(Date.now() - SECOND) } },
      );

      await task.handleTrialExpiryScan();

      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.subscriptionStatus).toBe('suspended');
      expect(stored?.tradingStop).toEqual(adminStop);
    });

    it.each([
      ['a trading', {}],
      [
        'a stopped',
        {
          status: EstablishmentStatus.SUSPENDED,
          isActive: false,
          tradingStop: {
            code: 'STORE_SUSPENDED',
            at: new Date(Date.now() - HOUR),
            cancelOpenOrders: false,
            settledAt: new Date(Date.now() - HOUR),
          },
        },
      ],
    ])('refuses moving %s store back to PENDING, and writes nothing', async (_label, fields) => {
      const shop = await store(fields);
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const before = await establishmentModel.findById(shop).lean();

      const error = await setStatus(shop, EstablishmentStatus.PENDING).then(
        () => null,
        (e: unknown) => e as { getStatus?: () => number; getResponse?: () => { code?: string } },
      );

      expect(error?.getStatus?.()).toBe(400);
      expect(error?.getResponse?.().code).toBe('ESTABLISHMENT_CANNOT_RETURN_TO_PENDING');
      expect(await establishmentModel.findById(shop).lean()).toEqual(before);
      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
      expect(logEstablishmentAction).not.toHaveBeenCalled();
    });

    it('accepts PENDING on a store still waiting for review', async () => {
      const shop = await store({ status: EstablishmentStatus.PENDING });

      await setStatus(shop, EstablishmentStatus.PENDING);

      expect((await establishmentModel.findById(shop).lean())?.status).toBe(
        EstablishmentStatus.PENDING,
      );
    });
  });

  describe.each([
    [
      'an admin reactivation',
      async (id: Types.ObjectId) => {
        await reactivate(id);
      },
    ],
    [
      'a scheduled reactivation',
      async (id: Types.ObjectId) => {
        await establishmentModel.updateOne(
          { _id: id },
          {
            $set: {
              'metadata.scheduledReactivation': {
                status: 'pending',
                scheduledFor: new Date(Date.now() - SECOND),
                scheduledAt: new Date(Date.now() - HOUR),
                scheduledByAdminId: new Types.ObjectId().toHexString(),
                scheduledByAdminEmail: 'ops@toofreshtowaste.com',
              },
            },
          },
        );
        expect(await admin.reactivateDueEstablishments()).toBe(1);
      },
    ],
  ])('%s', (_label, reactivateStore) => {
    it('clears the stop of a store that trades again and switches it on; kept orders stay', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { suspensionKind: 'subscription', openOrders: 'keep' });

      await reactivateStore(shop);

      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.status).toBe(EstablishmentStatus.ACTIVE);
      expect(stored?.isActive).toBe(true);
      expect(stored?.lastActiveAt).toBeInstanceOf(Date);
      expect(stored?.tradingStop).toBeUndefined();
      expect((await orderOf(kept)).status).toBe(OrderStatus.CONFIRMED);
    });

    it('stops a store whose paid period lapsed meanwhile: SUBSCRIPTION_EXPIRED, kept orders cancelled, still off', async () => {
      const shop = await store({
        subscriptionStatus: 'suspended',
        isActive: false,
        trialEndsAt: null,
        subscriptionExpiresAt: new Date(Date.now() - 24 * HOUR),
      });
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { suspensionKind: 'subscription', openOrders: 'keep' });

      await reactivateStore(shop);

      expect(await orderOf(kept)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'SUBSCRIPTION_EXPIRED',
      });
      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.status).toBe(EstablishmentStatus.ACTIVE);
      expect(stored?.isActive).toBe(false);
      expect(stored?.tradingStop).toMatchObject({
        code: 'SUBSCRIPTION_EXPIRED',
        cancelOpenOrders: true,
      });
      expect(stored?.tradingStop?.settledAt).toBeInstanceOf(Date);
    });

    it('stops a store whose trial ended by the clock before the scan: TRIAL_EXPIRED', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() + HOUR) });
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { openOrders: 'keep' });
      await establishmentModel.updateOne(
        { _id: shop },
        { $set: { trialEndsAt: new Date(Date.now() - SECOND) } },
      );

      await reactivateStore(shop);

      expect(await orderOf(kept)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'TRIAL_EXPIRED',
      });
      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.isActive).toBe(false);
      expect(stored?.tradingStop).toMatchObject({ code: 'TRIAL_EXPIRED' });
    });
  });

  describe('a notice is never lost to a crash', () => {
    it('the next settle tells the customer of an order a crashed run cancelled, once', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const who = await customer('ar');
      const id = await crashLeftOrder(shop, offer, { customerId: who });

      await task.handleStoreStopSweep();
      await task.handleStoreStopSweep();

      const told = notices.filter(n => n.target.userId === who.toHexString());
      expect(told.map(n => n.type).sort()).toEqual(['email', 'push']);
      expect(told[0]?.payload.title).toBe('تم إلغاء طلبك');
      expect(told[0]?.payload.body).toContain(numberOf(id));
      expect(told.find(n => n.type === 'push')?.payload.data).toEqual({
        trigger: 'order_cancelled',
        orderId: id.toHexString(),
      });
      expect((await orderOf(id))['storeStopNoticeAt']).toBeInstanceOf(Date);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    it('tells a crash-left order of a stop that keeps orders too', async () => {
      const shop = await store({
        status: EstablishmentStatus.SUSPENDED,
        isActive: false,
        tradingStop: {
          code: 'STORE_SUSPENDED',
          at: new Date(Date.now() - HOUR),
          cancelOpenOrders: false,
        },
      });
      const offer = await bag(shop);
      const id = await crashLeftOrder(shop, offer, { cancellationCode: 'STORE_SUSPENDED' });

      await storeStop.settle(shop.toHexString());

      expect(notices).toHaveLength(2);
      expect((await orderOf(id))['storeStopNoticeAt']).toBeInstanceOf(Date);
    });

    it('tells the customers of a store that traded again before the sweep, then drops the stop', async () => {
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
      await crashLeftOrder(shop, offer);

      await task.handleStoreStopSweep();

      expect(notices).toHaveLength(2);
      expect(await stopOf(shop)).toBeUndefined();
    });

    it('keeps the stop of a store trading again while a notice cannot be queued, then drops it', async () => {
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
      await crashLeftOrder(shop, offer);
      enqueueNotification.mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new Error('queue down');
      });

      await storeStop.settle(shop.toHexString());

      expect((await stopOf(shop))?.lastTriedAt).toBeInstanceOf(Date);

      await storeStop.settle(shop.toHexString());

      expect(notices.map(n => n.type).sort()).toEqual(['email', 'push']);
      expect(await stopOf(shop)).toBeUndefined();
    });

    it.each([
      ['refund_pending', 'Your payment will be refunded.'],
      ['refunded', 'Your payment will be refunded.'],
      ['pending', 'You have nothing to pay.'],
    ])('reads the refund line from the stored order (payment %s)', async (paymentStatus, line) => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      await crashLeftOrder(shop, offer, { paymentStatus });

      await storeStop.settle(shop.toHexString());

      expect(notices[0]?.payload.body).toContain(line);
    });

    it('marks an order refunded through the refund service refunded, so its notice says so', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED, { paymentStatus: 'held' });
      await heldPayment(id);

      await storeStop.settle(shop.toHexString());

      expect((await orderOf(id))['paymentStatus']).toBe('refunded');
      expect(notices[0]?.payload.body).toContain('Your payment will be refunded.');
    });

    it('tells the driver of a crash-left order from the stored unassignment', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const driverId = await customer();
      const earlier = await customer();
      const cancelledAt = new Date(Date.now() - 5 * 60 * SECOND);
      await crashLeftOrder(shop, offer, {
        deliveryMode: 'delivery',
        driverId: null,
        cancelledAt,
        driverUnassignments: [
          { driverId: earlier, auto: true, at: new Date(Date.now() - HOUR), reason: 'timeout' },
          { driverId, auto: true, at: cancelledAt, reason: 'The shop’s free trial ended' },
        ],
      });

      await storeStop.settle(shop.toHexString());

      expect(
        notices
          .filter(n => n.target.userId === driverId.toHexString())
          .map(n => `${n.trigger}:${n.type}`)
          .sort(),
      ).toEqual(['driver_order_cancelled:email', 'driver_order_cancelled:push']);
      expect(notices.filter(n => n.target.userId === earlier.toHexString())).toHaveLength(0);
    });

    it('a notice that cannot be queued is unstamped and the stop stays unsettled; the next sweep sends it', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      enqueueNotification.mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new Error('queue down');
      });

      await storeStop.settle(shop.toHexString());

      const left = await orderOf(id);
      expect(left.status).toBe(OrderStatus.CANCELLED);
      expect(left['storeStopNoticeAt']).toBeUndefined();
      // Still owed, and the lease given back: the next run need not wait for it to run out.
      expect(left['storeStopNoticePending']).toBe(true);
      expect(left['storeStopNoticeClaimedAt']).toBeUndefined();
      expect((await stopOf(shop))?.settledAt).toBeUndefined();
      notices.length = 0;

      await task.handleStoreStopSweep();

      expect(notices.map(n => n.type).sort()).toEqual(['email', 'push']);
      const told = await orderOf(id);
      expect(told['storeStopNoticeAt']).toBeInstanceOf(Date);
      expect(told['storeStopNoticePending']).toBeUndefined();
      expect(told['storeStopNoticeClaimedAt']).toBeUndefined();
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    it('two settles at once tell each customer once', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      await crashLeftOrder(shop, offer);
      await crashLeftOrder(shop, offer);

      await Promise.all([
        storeStop.settle(shop.toHexString()),
        storeStop.settle(shop.toHexString()),
      ]);

      expect(notices).toHaveLength(4);
    });
  });

  describe('the audit of what a scan or sweep cancels', () => {
    it('the scan writes one system entry with the orders, the offers withdrawn and the code', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      const offer = await bag(shop);
      const first = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const second = await openOrder(shop, offer, OrderStatus.RESERVED);

      await task.handleTrialExpiryScan();
      await task.handleStoreStopSweep();

      expect(systemAudits()).toEqual([
        expect.objectContaining({
          adminEmail: 'system@foodwaste',
          action: 'establishment_suspended',
          userAgent: 'store-stop-sweep',
          establishmentId: shop.toHexString(),
          newValue: expect.objectContaining({
            stopCode: 'TRIAL_EXPIRED',
            offersWithdrawn: 1,
            cancelledOrders: [numberOf(first), numberOf(second)],
          }),
        }),
      ]);
    });

    it('the sweep audits the orders an admin request left for it, and the request keeps its own entry', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED, { paymentStatus: 'paid' });
      await heldPayment(id);
      processFullRefund.mockResolvedValueOnce({ success: false, error: 'gateway down' });
      await suspend(shop);
      expect(logEstablishmentAction).toHaveBeenCalledTimes(1);
      expect(systemAudits()).toHaveLength(0);

      await task.handleStoreStopSweep();

      expect(systemAudits()).toEqual([
        expect.objectContaining({
          newValue: expect.objectContaining({
            stopCode: 'STORE_SUSPENDED',
            cancelledOrders: [numberOf(id)],
          }),
        }),
      ]);
      expect(logEstablishmentAction).toHaveBeenCalledTimes(2);
    });

    it('a notice step that fails still audits what was cancelled; the sweep tells them, once', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      spies.push(
        jest
          .spyOn(orders, 'findUnnoticedStoreStopCancellations')
          .mockRejectedValueOnce(new Error('orders unreachable')),
      );

      await storeStop.settle(shop.toHexString());

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect(notices).toHaveLength(0);
      expect((await stopOf(shop))?.settledAt).toBeUndefined();
      expect(systemAudits()).toHaveLength(1);

      await task.handleStoreStopSweep();

      expect(notices).toHaveLength(2);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
      expect(systemAudits()).toHaveLength(1);
    });

    it('writes nothing when a stop cancels no order', async () => {
      const shop = await store({ trialEndsAt: new Date(Date.now() - SECOND) });
      await bag(shop);

      await task.handleTrialExpiryScan();

      expect(systemAudits()).toHaveLength(0);
    });
  });

  // ─── Second review wave (2026-11-22) ──────────────────────────────────────

  const ADMIN_ARGS = [
    new Types.ObjectId().toHexString(),
    'ops@toofreshtowaste.com',
    '127.0.0.1',
    'jest',
  ] as const;
  const extendTrial = async (id: Types.ObjectId) => {
    const result = await admin.extendTrial(
      id.toHexString(),
      { extendByDays: 30 } as ExtendTrialDto,
      ...ADMIN_ARGS,
    );
    return result;
  };
  const markAsPaid = async (id: Types.ObjectId) => {
    const result = await admin.markAsPaid(
      id.toHexString(),
      { cycle: 'monthly' } as MarkAsPaidDto,
      ...ADMIN_ARGS,
    );
    return result;
  };
  /** A scheduled reactivation of `id`, due now. */
  const scheduleDue = async (id: Types.ObjectId): Promise<void> => {
    await establishmentModel.updateOne(
      { _id: id },
      {
        $set: {
          'metadata.scheduledReactivation': {
            status: 'pending',
            scheduledFor: new Date(Date.now() - SECOND),
            scheduledAt: new Date(Date.now() - HOUR),
            scheduledByAdminId: new Types.ObjectId().toHexString(),
            scheduledByAdminEmail: 'ops@toofreshtowaste.com',
          },
        },
      },
    );
  };
  /** A store suspended by an admin who kept its orders, its stop settled. */
  const keptSuspension = (fields: Record<string, unknown> = {}) => ({
    status: EstablishmentStatus.SUSPENDED,
    isActive: false,
    tradingStop: {
      code: 'STORE_SUSPENDED',
      at: new Date(Date.now() - HOUR),
      cancelOpenOrders: false,
      settledAt: new Date(Date.now() - HOUR),
    },
    ...fields,
  });
  const MINUTE = 60 * SECOND;

  describe('a notice is claimed with a lease and stamped once queued', () => {
    it('queues each channel under its own job id: per order, recipient and channel', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.DRIVER_ASSIGNED, {
        deliveryMode: 'delivery',
        driverId: await customer(),
        driverAssignedAt: new Date(),
      });

      await storeStop.settle(shop.toHexString());

      const order = id.toHexString();
      expect([...jobIds].sort()).toEqual([
        `store-stop-${order}-customer-email`,
        `store-stop-${order}-customer-push`,
        `store-stop-${order}-driver-email`,
        `store-stop-${order}-driver-push`,
      ]);
    });

    it('marks the order told only once every channel is queued', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      let pendingWhileQueued: unknown;
      enqueueNotification.mockImplementation(
        async (request: ISendNotificationRequest, options: { jobId: string }) => {
          const order = await orderOf(id);
          pendingWhileQueued ??= {
            pending: order['storeStopNoticePending'],
            told: order['storeStopNoticeAt'],
          };
          await recordNotice(request, options);
        },
      );

      await storeStop.settle(shop.toHexString());

      expect(pendingWhileQueued).toEqual({ pending: true, told: undefined });
      const told = await orderOf(id);
      expect(told['storeStopNoticeAt']).toBeInstanceOf(Date);
      expect(told['storeStopNoticePending']).toBeUndefined();
      expect(told['storeStopNoticeClaimedAt']).toBeUndefined();
    });

    it('leaves alone a notice another run holds the lease of: nothing sent, the stop left for the sweep', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await crashLeftOrder(shop, offer, {
        storeStopNoticeClaimedAt: new Date(Date.now() - MINUTE),
      });

      await storeStop.settle(shop.toHexString());

      expect(notices).toHaveLength(0);
      expect((await orderOf(id))['storeStopNoticePending']).toBe(true);
      expect((await stopOf(shop))?.settledAt).toBeUndefined();
    });

    it('claims again a notice whose lease ran out (the run that held it crashed), and sends it', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await crashLeftOrder(shop, offer, {
        storeStopNoticeClaimedAt: new Date(Date.now() - 11 * MINUTE),
      });

      await storeStop.settle(shop.toHexString());

      expect(notices.map(n => n.type).sort()).toEqual(['email', 'push']);
      expect((await orderOf(id))['storeStopNoticeAt']).toBeInstanceOf(Date);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    describe('on a real Bull queue', () => {
      const REDIS = {
        host: process.env['REDIS_HOST'] ?? 'localhost',
        port: Number(process.env['REDIS_PORT'] ?? '6379'),
        ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
      };
      /** Bull keys of this run only, so the dev Redis's own queue is never touched. */
      const PREFIX = `test-store-stop-${process.pid}-${Date.now()}`;
      let queue: Bull.Queue;

      beforeAll(async () => {
        queue = new Bull(NOTIFICATION_QUEUE, { redis: REDIS, prefix: PREFIX });
        await queue.isReady();
      });

      afterAll(async () => {
        await queue.obliterate({ force: true });
        await queue.close();
      });

      beforeEach(() => {
        // The real enqueue, onto Redis; no worker runs, so every job stays waiting.
        const real = Object.create(NotificationService.prototype) as NotificationService;
        Object.assign(real, { notificationQueue: queue, logger: noop() });
        enqueueNotification.mockImplementation(
          async (request: ISendNotificationRequest, options: { jobId: string }) => {
            await real.enqueueNotification(request, options);
          },
        );
      });

      const jobsOf = async (orderId: Types.ObjectId): Promise<string[]> => {
        const waiting = await queue.getWaiting();
        return waiting
          .filter(
            job =>
              (job.data as ISendNotificationRequest).payload.data?.['orderId'] ===
              orderId.toHexString(),
          )
          .map(job => `${(job.data as ISendNotificationRequest).type}:${String(job.id)}`)
          .sort();
      };

      it('a run that crashed after queueing, before the stamp, is not sent twice: one job per channel', async () => {
        const shop = await store(unsettledTrialStop());
        const offer = await bag(shop);
        const id = await crashLeftOrder(shop, offer);
        spies.push(
          jest
            .spyOn(orders, 'markStoreStopNoticeTold')
            .mockRejectedValueOnce(new Error('crashed after queueing')),
        );

        await storeStop.settle(shop.toHexString());

        const queued = [
          `email:store-stop-${id.toHexString()}-customer-email`,
          `push:store-stop-${id.toHexString()}-customer-push`,
        ];
        expect(await jobsOf(id)).toEqual(queued);
        expect((await orderOf(id))['storeStopNoticeAt']).toBeUndefined();
        // Not stamped, so not told: the stop stays for the sweep.
        expect((await stopOf(shop))?.settledAt).toBeUndefined();

        // The crashed run's lease runs out; the next sweep claims the notice again.
        await orderModel.updateOne(
          { _id: id },
          { $set: { storeStopNoticeClaimedAt: new Date(Date.now() - 11 * MINUTE) } },
        );
        await task.handleStoreStopSweep();

        expect(await jobsOf(id)).toEqual(queued);
        expect((await orderOf(id))['storeStopNoticeAt']).toBeInstanceOf(Date);
        expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
      });

      it('two settles at once queue each channel once', async () => {
        const shop = await store(unsettledTrialStop());
        const offer = await bag(shop);
        const first = await crashLeftOrder(shop, offer);
        const second = await crashLeftOrder(shop, offer);

        await Promise.all([
          storeStop.settle(shop.toHexString()),
          storeStop.settle(shop.toHexString()),
        ]);

        expect(await jobsOf(first)).toHaveLength(2);
        expect(await jobsOf(second)).toHaveLength(2);
      });
    });
  });

  describe('the lease writes', () => {
    it.each([
      [
        'giving the lease back',
        async (id: string, at: Date) => {
          await orders.releaseStoreStopNotice(id, at);
        },
      ],
      [
        'stamping the notice told',
        async (id: string, at: Date) => {
          await orders.markStoreStopNoticeTold(id, at);
        },
      ],
    ])('%s touches only its own order, and not its updatedAt', async (_l, write) => {
      const shop = await store();
      const offer = await bag(shop);
      const at = new Date(Date.now() - MINUTE);
      const other = await crashLeftOrder(shop, offer, { storeStopNoticeClaimedAt: at });
      const id = await crashLeftOrder(shop, offer, { storeStopNoticeClaimedAt: at });
      const before = await orderOf(id);

      await write(id.toHexString(), at);

      const after = await orderOf(id);
      expect(after['storeStopNoticeClaimedAt']).toBeUndefined();
      expect(after['updatedAt']).toEqual(before['updatedAt']);
      const untouched = await orderOf(other);
      expect(untouched['storeStopNoticeClaimedAt']).toEqual(at);
      expect(untouched['storeStopNoticePending']).toBe(true);
    });
  });

  describe('a settle with nothing to settle answers null', () => {
    const endedTrialStop = {
      code: 'TRIAL_EXPIRED',
      at: new Date(Date.now() - HOUR),
      cancelOpenOrders: true,
    };

    it('for a store with no stop', async () => {
      const shop = await store();

      expect(await storeStop.settle(shop.toHexString())).toBeNull();
    });

    it('for a store trading again: its stop is dropped', async () => {
      const shop = await store({ tradingStop: endedTrialStop });

      expect(await storeStop.settle(shop.toHexString())).toBeNull();
      expect(await stopOf(shop)).toBeUndefined();
    });

    it('for a store trading again with a notice another run holds: its stop is kept', async () => {
      const shop = await store({ tradingStop: endedTrialStop });
      await crashLeftOrder(shop, await bag(shop), {
        storeStopNoticeClaimedAt: new Date(Date.now() - MINUTE),
      });

      expect(await storeStop.settle(shop.toHexString())).toBeNull();
      expect((await stopOf(shop))?.code).toBe('TRIAL_EXPIRED');
    });
  });

  describe('a pending notice is told whatever became of the stop', () => {
    it.each([
      ['an admin reactivation', reactivate],
      ['a trial extension', extendTrial],
      ['marking the store paid', markAsPaid],
    ])(
      'the sweep tells a notice left pending when %s cleared the stop, once',
      async (_l, clear) => {
        const shop = await store({
          status: EstablishmentStatus.SUSPENDED,
          isActive: false,
          tradingStop: {
            code: 'STORE_SUSPENDED',
            at: new Date(Date.now() - HOUR),
            cancelOpenOrders: true,
          },
        });
        const offer = await bag(shop);
        const id = await crashLeftOrder(shop, offer, { cancellationCode: 'STORE_SUSPENDED' });
        await clear(shop);
        expect(await stopOf(shop)).toBeUndefined();

        await task.handleStoreStopSweep();
        await task.handleStoreStopSweep();

        expect(notices.map(n => n.type).sort()).toEqual(['email', 'push']);
        expect((await orderOf(id))['storeStopNoticeAt']).toBeInstanceOf(Date);
      },
    );

    it('tells pending notices oldest first, a batch per run, across stores', async () => {
      const first = await store();
      const older = await crashLeftOrder(first, await bag(first));
      const second = await store();
      const newer = await crashLeftOrder(second, await bag(second));

      expect(await storeStop.tellPendingNotices(1)).toBe(1);

      expect(new Set(notices.map(n => n.payload.data?.['orderId']))).toEqual(
        new Set([older.toHexString()]),
      );

      expect(await storeStop.tellPendingNotices(1)).toBe(1);
      expect(await storeStop.tellPendingNotices(1)).toBe(0);
      expect(notices.filter(n => n.payload.data?.['orderId'] === newer.toHexString())).toHaveLength(
        2,
      );
    });

    it('never tells a store stop for an order its customer or an account closure cancelled', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const who = await customer();
      await openOrder(shop, offer, OrderStatus.RESERVED, { customerId: who });
      await orders.cancelUserPendingOrders(who.toHexString(), 'Account closed');
      await openOrder(shop, offer, OrderStatus.CANCELLED, {
        cancelledBy: 'customer',
        cancellationReason: 'Changed my mind',
      });
      // No writer leaves a flag without a code; the query still asks for the code.
      await openOrder(shop, offer, OrderStatus.CANCELLED, { storeStopNoticePending: true });

      await task.handleStoreStopSweep();
      await storeStop.settle(shop.toHexString());

      expect(notices).toHaveLength(0);
    });
  });

  describe('every stopped store gets a stop record', () => {
    it.each([
      [
        'admin-suspended',
        { status: EstablishmentStatus.SUSPENDED, isActive: false },
        'STORE_SUSPENDED',
      ],
      ['inactive', { status: EstablishmentStatus.INACTIVE, isActive: false }, 'STORE_SUSPENDED'],
      ['rejected', { status: EstablishmentStatus.REJECTED }, 'STORE_SUSPENDED'],
      [
        'paid-period-suspended',
        {
          subscriptionStatus: 'suspended',
          isActive: false,
          trialEndsAt: null,
          subscriptionExpiresAt: new Date(Date.now() - HOUR),
        },
        'SUBSCRIPTION_EXPIRED',
      ],
      [
        'trial-suspended',
        {
          subscriptionStatus: 'suspended',
          isActive: false,
          trialEndsAt: new Date(Date.now() - HOUR),
        },
        'TRIAL_EXPIRED',
      ],
    ])(
      'the sweep records and settles a stop on a %s store that has none',
      async (_l, fields, code) => {
        const shop = await store(fields);
        const offer = await bag(shop);
        const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

        await task.handleStoreStopSweep();

        const stop = await stopOf(shop);
        expect(stop).toMatchObject({ code, cancelOpenOrders: true });
        expect(stop?.at).toBeInstanceOf(Date);
        expect(stop?.settledAt).toBeInstanceOf(Date);
        expect(await orderOf(id)).toMatchObject({
          status: OrderStatus.CANCELLED,
          cancellationCode: code,
        });
        expect((await offerOf(offer)).status).toBe(OfferStatus.SUSPENDED);
      },
    );

    it('leaves an admin stop that keeps the orders as it is', async () => {
      const shop = await store(keptSuspension());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      const before = await stopOf(shop);

      await task.handleStoreStopSweep();

      expect(await stopOf(shop)).toEqual(before);
      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
    });

    it.each([
      [
        'a trial the scan has not reached yet',
        { subscriptionStatus: 'trial', trialEndsAt: new Date(Date.now() - HOUR) },
        'TRIAL_EXPIRED',
      ],
      [
        'a paid period that is over',
        {
          subscriptionStatus: 'paid',
          trialEndsAt: null,
          subscriptionExpiresAt: new Date(Date.now() - HOUR),
        },
        'SUBSCRIPTION_EXPIRED',
      ],
      [
        'a paid store with no end date',
        { subscriptionStatus: 'paid', trialEndsAt: null, subscriptionExpiresAt: null },
        'SUBSCRIPTION_EXPIRED',
      ],
    ])('records and settles at once the stop of %s', async (_l, fields, code) => {
      const shop = await store(fields);
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      expect(await storeStop.recordMissingStops()).toBe(1);

      const stop = await stopOf(shop);
      expect(stop).toMatchObject({ code, cancelOpenOrders: true });
      expect(stop?.settledAt).toBeInstanceOf(Date);
      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
    });

    it.each([
      ['on trial', {}],
      [
        'paid, inside its period',
        {
          subscriptionStatus: 'paid',
          trialEndsAt: null,
          subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * HOUR),
        },
      ],
    ])(
      'reads only stopped stores: a store %s ahead of them in the batch is never written',
      async (_l, fields) => {
        const trading = await store(fields);
        const stopped = await store({ status: EstablishmentStatus.SUSPENDED, isActive: false });

        expect(await storeStop.recordMissingStops(1)).toBe(1);

        expect(await stopOf(trading)).toBeUndefined();
        expect((await stopOf(stopped))?.code).toBe('STORE_SUSPENDED');
      },
    );

    it('two sweeps at once record the stop once', async () => {
      const shop = await store({ status: EstablishmentStatus.SUSPENDED, isActive: false });

      const [a, b] = await Promise.all([
        storeStop.recordMissingStops(),
        storeStop.recordMissingStops(),
      ]);

      expect(a + b).toBe(1);
      expect((await stopOf(shop))?.settledAt).toBeInstanceOf(Date);
    });

    const establishments = () =>
      new EstablishmentsService(
        establishmentModel,
        { emit: jest.fn() } as unknown as EventEmitter2,
        {
          del: jest.fn().mockResolvedValue(undefined),
          getOrSet: async (_key: string, load: () => Promise<unknown>) => {
            const value = await load();
            return value;
          },
        } as unknown as CacheService,
        storePageRevalidationStub(),
        defaultBagListingStub(),
      );

    // A rejection through the admin route is 'INACTIVE and REJECTED stop
    // trading' above: the stop with its code, reason and cancelled orders.
    it('an admin moving a store waiting for review to ACTIVE records no stop', async () => {
      const shop = await store({ status: EstablishmentStatus.PENDING });

      await setStatus(shop, EstablishmentStatus.ACTIVE);

      expect((await establishmentModel.findById(shop).lean())?.status).toBe(
        EstablishmentStatus.ACTIVE,
      );
      expect(await stopOf(shop)).toBeUndefined();
    });

    it('a soft delete records the stop in its own write; the sweep then cancels its open orders', async () => {
      const ownerId = new Types.ObjectId();
      const shop = await store({ ownerId });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await establishments().remove(shop.toHexString(), ownerId.toHexString(), UserRole.MERCHANT);
      await task.handleStoreStopSweep();

      expect(await orderOf(id)).toMatchObject({
        status: OrderStatus.CANCELLED,
        cancellationCode: 'STORE_SUSPENDED',
      });
      expect(notices.map(n => n.type).sort()).toEqual(['email', 'push']);

      // Read raw: the model's reads leave deleted stores out.
      const stored = await establishmentModel.collection.findOne({ _id: shop });
      expect(stored?.['status']).toBe(EstablishmentStatus.INACTIVE);
      expect(stored?.['tradingStop']).toMatchObject({
        code: 'STORE_SUSPENDED',
        cancelOpenOrders: true,
        reason: 'Owner deletion',
      });
    });
  });

  describe.each([
    ['a trial extension', extendTrial],
    ['marking the store paid', markAsPaid],
  ])('%s of a store an admin closed', (_label, change) => {
    it.each([EstablishmentStatus.INACTIVE, EstablishmentStatus.REJECTED])(
      'keeps a %s store stopped: its stop kept, still off',
      async status => {
        const shop = await store();
        await setStatus(shop, status);
        const adminStop = await stopOf(shop);

        await change(shop);

        const stored = await establishmentModel.findById(shop).lean();
        expect(stored?.status).toBe(status);
        expect(stored?.isActive).toBe(false);
        expect(stored?.tradingStop).toEqual(adminStop);
      },
    );

    it('records a stop on a rejected store that had none, and cancels its open orders', async () => {
      const shop = await store({ status: EstablishmentStatus.REJECTED, isActive: false });
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await change(shop);

      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.isActive).toBe(false);
      expect(stored?.tradingStop).toMatchObject({
        code: 'STORE_SUSPENDED',
        cancelOpenOrders: true,
      });
      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
    });

    it('switches an admin-suspended store back on and clears its stop', async () => {
      const shop = await store(keptSuspension());

      await change(shop);

      const stored = await establishmentModel.findById(shop).lean();
      expect(stored?.status).toBe(EstablishmentStatus.ACTIVE);
      expect(stored?.isActive).toBe(true);
      expect(stored?.tradingStop).toBeUndefined();
    });
  });

  describe('what the owner is told about the open orders', () => {
    it.each([
      ['trial', { trialEndsAt: new Date(Date.now() - SECOND) }, 'establishment.trial.expired'],
      [
        'paid period',
        {
          subscriptionStatus: 'paid',
          trialEndsAt: null,
          subscriptionExpiresAt: new Date(Date.now() - SECOND),
        },
        'establishment.subscription.expired',
      ],
    ])(
      'the scan names the owner and the store whose %s ended, and says the orders were cancelled',
      async (_l, fields, event) => {
        const ownerId = await customer();
        const shop = await store({ ownerId, ...fields });

        await task.handleTrialExpiryScan();

        const [, payload] = emit.mock.calls.find(([name]) => name === event) ?? [];
        expect(payload).toMatchObject({
          establishmentId: shop.toHexString(),
          establishmentName: 'Patisserie Lac',
          ownerId: ownerId.toHexString(),
          openOrdersCancelled: true,
        });
      },
    );

    it('says the open orders stay open when an admin stop in force keeps them', async () => {
      const ownerId = await customer();
      const shop = await store(
        keptSuspension({ ownerId, trialEndsAt: new Date(Date.now() - SECOND) }),
      );
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);

      await task.handleTrialExpiryScan();

      const [, payload] =
        emit.mock.calls.find(([name]) => name === 'establishment.trial.expired') ?? [];
      expect(payload).toMatchObject({ ownerId: ownerId.toHexString(), openOrdersCancelled: false });
      expect((await orderOf(id)).status).toBe(OrderStatus.CONFIRMED);
    });
  });

  describe('the audit survives a settle that throws after cancelling', () => {
    /** The write that marks a stop settled fails, after its orders were cancelled. */
    const failSettledWrite = (): void => {
      const original = establishmentModel.updateOne.bind(establishmentModel) as (
        ...args: unknown[]
      ) => unknown;
      spies.push(
        jest.spyOn(establishmentModel, 'updateOne').mockImplementation(((...args: unknown[]) => {
          if (JSON.stringify(args[1] ?? {}).includes('tradingStop.settledAt')) {
            throw new Error('store write failed');
          }
          return original(...args);
        }) as never),
      );
    };

    it('an admin suspension lists in its own audit the orders it cancelled', async () => {
      const shop = await store();
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      failSettledWrite();

      await suspend(shop);

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect(logEstablishmentAction).toHaveBeenCalledTimes(1);
      expect(logEstablishmentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: expect.objectContaining({ cancelledOrders: [numberOf(id)] }),
        }),
      );
    });

    it('the sweep writes the system entry, once, however the settle ended', async () => {
      const shop = await store(unsettledTrialStop());
      const offer = await bag(shop);
      const id = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      failSettledWrite();

      await task.handleStoreStopSweep();

      expect((await orderOf(id)).status).toBe(OrderStatus.CANCELLED);
      expect(systemAudits()).toEqual([
        expect.objectContaining({
          newValue: expect.objectContaining({ cancelledOrders: [numberOf(id)] }),
        }),
      ]);
    });
  });

  describe('a scheduled reactivation', () => {
    /** Runs `change` after the due stores were read, before the claim. */
    const beforeClaim = (change: () => Promise<unknown>): void => {
      const original = establishmentModel.findOneAndUpdate.bind(establishmentModel) as (
        ...args: unknown[]
      ) => PromiseLike<unknown>;
      spies.push(
        jest.spyOn(establishmentModel, 'findOneAndUpdate').mockImplementationOnce(((
          ...args: unknown[]
        ) => ({
          // A thenable, as the query the claim awaits: the change lands first.
          then: async (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
            try {
              await change();
              const claimed = await original(...args);
              resolve(claimed);
            } catch (error) {
              reject(error);
            }
          },
        })) as never),
      );
    };

    it.each([
      [
        'a trial extended',
        { subscriptionStatus: 'trial', trialEndsAt: new Date(Date.now() - SECOND) },
        { trialEndsAt: new Date(Date.now() + 30 * 24 * HOUR) },
      ],
      [
        'a paid period renewed',
        {
          subscriptionStatus: 'paid',
          trialEndsAt: null,
          subscriptionExpiresAt: new Date(Date.now() - SECOND),
        },
        { subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * HOUR) },
      ],
    ])(
      'of a store with %s between read and claim leaves it to the next run, which lets it trade',
      async (_l, fields, renewal) => {
        const shop = await store(keptSuspension(fields));
        const offer = await bag(shop);
        const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
        await scheduleDue(shop);
        beforeClaim(async () => {
          await establishmentModel.updateOne({ _id: shop }, { $set: renewal });
        });

        expect(await admin.reactivateDueEstablishments()).toBe(0);
        expect((await establishmentModel.findById(shop).lean())?.status).toBe(
          EstablishmentStatus.SUSPENDED,
        );

        expect(await admin.reactivateDueEstablishments()).toBe(1);
        const stored = await establishmentModel.findById(shop).lean();
        expect(stored?.isActive).toBe(true);
        expect(stored?.tradingStop).toBeUndefined();
        expect((await orderOf(kept)).status).toBe(OrderStatus.CONFIRMED);
      },
    );

    it('keeps a stop recorded between read and claim', async () => {
      const shop = await store(keptSuspension());
      await scheduleDue(shop);
      const newer = new Date();
      beforeClaim(async () => {
        await establishmentModel.updateOne(
          { _id: shop },
          {
            $set: {
              tradingStop: { code: 'STORE_SUSPENDED', at: newer, cancelOpenOrders: true },
            },
          },
        );
      });

      expect(await admin.reactivateDueEstablishments()).toBe(0);

      expect((await stopOf(shop))?.at).toEqual(newer);
    });

    it('that cancels orders writes the system audit entry with them', async () => {
      const shop = await store({
        subscriptionStatus: 'suspended',
        isActive: false,
        trialEndsAt: null,
        subscriptionExpiresAt: new Date(Date.now() - 24 * HOUR),
      });
      const offer = await bag(shop);
      const kept = await openOrder(shop, offer, OrderStatus.CONFIRMED);
      await suspend(shop, { suspensionKind: 'subscription', openOrders: 'keep' });
      await scheduleDue(shop);

      expect(await admin.reactivateDueEstablishments()).toBe(1);

      expect(systemAudits()).toEqual([
        expect.objectContaining({
          newValue: expect.objectContaining({
            stopCode: 'SUBSCRIPTION_EXPIRED',
            cancelledOrders: [numberOf(kept)],
          }),
        }),
      ]);
    });
  });
});
