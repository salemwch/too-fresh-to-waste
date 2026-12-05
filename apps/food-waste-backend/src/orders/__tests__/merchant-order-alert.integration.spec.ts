/**
 * A shop hears about a new order once it can be prepared, on every device of
 * its owner and its active location managers, each in their own language
 * (`.claude/work/merchant-daily-availability.md`, decision "Merchant order
 * alerts"). Against a real MongoDB replica set.
 *
 * Real: `MerchantOrderAlertService` wired by Nest's event emitter (its
 * `@OnEvent` listener), `OrdersService.notifyMerchantNewOrder` (the creation
 * hook `create` calls after its commit), `KonnectOrderService.handleOrderWebhook`
 * (the one place an online order becomes paid), `NotificationService` with
 * its preference check and record, the queued job as Bull stores it (JSON)
 * run by `NotificationProcessor`, `PushNotificationService` and the
 * preference rows. Stubbed: FCM itself (`getMessaging().send`), Konnect's API,
 * the sale records written inside the payment transaction, the websocket
 * gateway, and the Bull queue's storage (an in-memory list).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/merchant-order-alert
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ORDER_PREPARABLE_EVENT, OrderPreparableEvent } from '../../common/events/order.events';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../establishments/schemas/establishment.schema';
import { NotificationProcessor } from '../../notifications/processors/notification.processor';
import { NotificationSchema } from '../../notifications/schemas/notification.schema';
import { NotificationPreferenceSchema } from '../../notifications/schemas/notification-preference.schema';
import { NotificationTemplateSchema } from '../../notifications/schemas/notification-template.schema';
import { NotificationService } from '../../notifications/services/notification.service';
import { PushNotificationService } from '../../notifications/services/push-notification.service';
import {
  NotificationTrigger,
  type NotificationPayload,
} from '../../notifications/types/notification.types';
import { hashToken } from '../../notifications/utils/push-device-result.util';
import { OfferSchema, OfferStatus } from '../../offers/schemas/offer.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { RefundRequestSchema } from '../../payments/schemas/refund-request.schema';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { WebSocketService } from '../../websocket/websocket.service';
import { OrdersService } from '../order.service';
import { isShopAlertStatus } from '../constants/shop-alert-order-statuses.constant';
import { Order, OrderSchema, OrderStatus, type OrderDocument } from '../schemas/order.schema';
import { MerchantOrderAlertService } from '../services/merchant-order-alert.service';

import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import type { Job } from 'bull';
import type { Message } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [Message]>();
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({ send: mockFcmSend }),
}));

const MONGO_URI = requireMongoTestUri();
const WEB = 'https://web.test';
const SUBTOTAL = 16;
type Json = Record<string, unknown>;
const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

describe('the new-order alert to the shop (real MongoDB)', () => {
  let connection: Connection;
  let moduleRef: TestingModule;
  let orderModel: Model<OrderDocument>;
  let userModel: Model<unknown>;
  let establishmentModel: Model<unknown>;
  let preferencesModel: Model<unknown>;
  let notificationModel: Model<unknown>;
  let attemptModel: Model<unknown>;
  let offerModel: Model<unknown>;
  let emitter: EventEmitter2;
  let orders: OrdersService;
  let konnect: KonnectOrderService;
  let processor: NotificationProcessor;
  let alertLog: ReturnType<typeof noop>;

  /** The queued jobs, as Bull stores them (JSON), in the order they were queued. */
  let queued: ISendNotificationRequest[];
  const websocket = { sendToUser: jest.fn() };
  const konnectApi = { getPaymentDetails: jest.fn() };

  const shop = new Types.ObjectId();
  const otherShop = new Types.ObjectId();
  const owner = new Types.ObjectId();
  const managerAr = new Types.ObjectId();
  const managerEn = new Types.ObjectId();
  const suspendedManager = new Types.ObjectId();
  const otherShopManager = new Types.ObjectId();
  const customer = new Types.ObjectId();

  /** Each person's one device; the owner allowed alerts in a browser (an Installation ID). */
  const DEVICE: ReadonlyArray<[Types.ObjectId, string, string]> = [
    [owner, 'owner-browser', 'web'],
    [managerAr, 'manager-ar-phone', 'android'],
    [managerEn, 'manager-en-phone', 'android'],
    [suspendedManager, 'suspended-phone', 'android'],
    [otherShopManager, 'other-shop-phone', 'android'],
  ];

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `merchant_order_alert_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model(Order.name, OrderSchema) as unknown as Model<OrderDocument>;
    userModel = connection.model(User.name, UserSchema) as unknown as Model<unknown>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<unknown>;
    preferencesModel = connection.model(
      'NotificationPreference',
      NotificationPreferenceSchema,
    ) as unknown as Model<unknown>;
    notificationModel = connection.model(
      'Notification',
      NotificationSchema,
    ) as unknown as Model<unknown>;
    const templateModel = connection.model('NotificationTemplate', NotificationTemplateSchema);
    attemptModel = connection.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<unknown>;
    const refundModel = connection.model('RefundRequest', RefundRequestSchema);
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<unknown>;
    for (const m of [
      orderModel,
      offerModel,
      attemptModel,
      refundModel,
      notificationModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
    }
    await connection.createCollection('sale_markers');

    const push = Object.create(PushNotificationService.prototype) as PushNotificationService;
    Object.assign(push, {
      preferencesModel,
      firebaseAdminService: { isInitialized: () => true },
      logger: noop(),
    });
    const queue = {
      add: jest.fn(async (_name: string, data: ISendNotificationRequest) => {
        await Promise.resolve();
        queued.push(JSON.parse(JSON.stringify(data)) as ISendNotificationRequest);
        return { id: String(queued.length) };
      }),
    };
    const notifications = new NotificationService(
      notificationModel as never,
      preferencesModel as never,
      templateModel as never,
      push,
      {} as never,
      {} as never,
      {} as never,
      new EventEmitter2(),
      new SanitizationUtil(),
      queue as never,
    );
    Object.assign(notifications, { logger: noop() });
    processor = new NotificationProcessor(notifications);
    Object.assign(processor, { logger: noop() });

    moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        MerchantOrderAlertService,
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
        { provide: NotificationService, useValue: notifications },
        { provide: WebSocketService, useValue: websocket },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => (key === 'WEB_FRONTEND_URL' ? WEB : undefined) },
        },
      ],
    }).compile();
    await moduleRef.init();
    emitter = moduleRef.get(EventEmitter2);
    alertLog = noop();
    Object.assign(moduleRef.get(MerchantOrderAlertService), { logger: alertLog });

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, { eventBus: new EventBusService(emitter), eventEmitter: emitter });

    konnect = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(konnect, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      refundRequestModel: refundModel,
      konnectService: konnectApi,
      eventEmitter: emitter,
      logger: noop(),
      createSaleRecords: async (order: OrderDocument, _a: unknown, session: unknown) => {
        await connection
          .collection('sale_markers')
          .insertOne({ orderId: order._id }, { session: session as never });
      },
    });
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const person = (_id: Types.ObjectId, role: UserRole, language: string, extra: Json = {}) => ({
    _id,
    email: `${_id.toHexString()}@test.tn`,
    firstName: 'Test',
    lastName: 'Person',
    role,
    status: UserStatus.ACTIVE,
    preferences: { language },
    ...extra,
  });

  beforeEach(async () => {
    queued = [];
    websocket.sendToUser.mockReset();
    konnectApi.getPaymentDetails.mockReset();
    mockFcmSend.mockReset();
    mockFcmSend.mockResolvedValue('fcm-id');
    Object.values(alertLog).forEach(fn => fn.mockClear());
    for (const m of [
      orderModel,
      userModel,
      establishmentModel,
      preferencesModel,
      notificationModel,
      attemptModel,
      offerModel,
    ]) {
      await (m as unknown as Model<never>).collection.deleteMany({});
    }
    await establishmentModel.collection.insertMany([
      { _id: shop, ownerId: owner, name: 'Boulangerie', status: EstablishmentStatus.ACTIVE },
      {
        _id: otherShop,
        ownerId: new Types.ObjectId(),
        name: 'Other',
        status: EstablishmentStatus.ACTIVE,
      },
    ] as never[]);
    await userModel.collection.insertMany([
      person(owner, UserRole.MERCHANT, 'fr'),
      person(managerAr, UserRole.LOCATION_MANAGER, 'ar', { assignedEstablishmentId: shop }),
      person(managerEn, UserRole.LOCATION_MANAGER, 'en', { assignedEstablishmentId: shop }),
      person(suspendedManager, UserRole.LOCATION_MANAGER, 'fr', {
        assignedEstablishmentId: shop,
        status: UserStatus.SUSPENDED,
      }),
      person(otherShopManager, UserRole.LOCATION_MANAGER, 'en', {
        assignedEstablishmentId: otherShop,
      }),
      person(customer, UserRole.CONSUMER, 'en', { firstName: 'Amira', lastName: 'B.' }),
    ] as never[]);
    await preferencesModel.collection.insertMany(
      DEVICE.map(([userId, token, platform]) => ({
        userId,
        globalPushEnabled: true,
        deviceTokens: [token],
        deviceState: [
          { tokenHash: hashToken(token), osPermission: 'granted', platform, updatedAt: new Date() },
        ],
      })) as never[],
    );
  });

  /** An order of 2 + 1 items for the shop, pickup 19:00-21:00, pickup code 4821. */
  async function placeOrder(extra: Json = {}): Promise<OrderDocument> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: 'ORD-20261202-0042',
      customerId: customer,
      establishmentId: shop,
      merchantId: owner,
      status: OrderStatus.RESERVED,
      paymentStatus: 'pending',
      paymentProvider: 'cash',
      deliveryMode: 'pickup',
      items: [
        { offerId: new Types.ObjectId(), offerTitle: 'Panier du soir', quantity: 2, unitPrice: 6 },
        { offerId: new Types.ObjectId(), offerTitle: 'Croissants', quantity: 1, unitPrice: 4 },
      ],
      pricing: { subtotal: SUBTOTAL, total: SUBTOTAL, currency: 'TND' },
      pickupDetails: {
        timeSlot: { startTime: '19:00', endTime: '21:00' },
        scheduledDate: new Date('2026-12-02T18:00:00.000Z'),
        pickupCode: '4821',
        qrCode: `QR-${_id.toHexString()}`,
      },
      ...extra,
    } as never);
    const order = await orderModel.findById(_id).orFail();
    return order;
  }

  /** The creation hook `OrdersService.create` runs once its transaction committed. */
  const afterCreation = async (order: OrderDocument): Promise<void> => {
    await (
      orders as unknown as { notifyMerchantNewOrder(o: OrderDocument): Promise<void> }
    ).notifyMerchantNewOrder(order);
  };

  /** Waits until `n` alerts are queued (the listener runs after the emit returns), then a little more. */
  const queuedAfter = async (n: number, withinMs = 3000): Promise<ISendNotificationRequest[]> => {
    const deadline = Date.now() + withinMs;
    while (queued.length < n && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    // Long enough for a second, unwanted round to show up.
    await new Promise(resolve => setTimeout(resolve, 150));
    return queued;
  };

  /** Runs every queued job through the real processor, as Bull would. */
  const deliverQueued = async (): Promise<void> => {
    for (const [i, data] of queued.entries()) {
      await processor.handleSend({
        id: `job-${i}`,
        data,
      } as unknown as Job<ISendNotificationRequest>);
    }
  };

  const recipientsOf = (jobs: ISendNotificationRequest[]): string[] =>
    jobs.map(job => job.target.userId ?? '').sort();
  const STAFF = [owner, managerAr, managerEn].map(id => id.toHexString()).sort();
  const payloadFor = (userId: Types.ObjectId): NotificationPayload | undefined =>
    queued.find(job => job.target.userId === userId.toHexString())?.payload;

  describe('a cash order, at creation', () => {
    it('reaches the owner and every active manager of the shop, nobody else', async () => {
      const order = await placeOrder();

      await afterCreation(order);

      expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
      expect(queued.every(job => job.trigger === NotificationTrigger.MERCHANT_NEW_ORDER)).toBe(
        true,
      );
      expect(queued.every(job => job.type === 'push' && job.priority === 'high')).toBe(true);
    });

    it('each reads it in their own language, opening that order on the dashboard', async () => {
      const order = await placeOrder();
      const id = order._id.toHexString();

      await afterCreation(order);
      await queuedAfter(3);

      expect(payloadFor(owner)).toMatchObject({
        title: 'Nouvelle commande n° ORD-20261202-0042',
        body: 'Articles à préparer : 3. Retrait de 19:00 à 21:00.',
        clickAction: `${WEB}/fr/merchant/orders/${id}`,
      });
      expect(payloadFor(managerAr)).toMatchObject({
        title: 'طلب جديد رقم ORD-20261202-0042',
        body: 'عدد المنتجات المطلوب تحضيرها: 3. الاستلام من 19:00 إلى 21:00.',
        clickAction: `${WEB}/ar/merchant/orders/${id}`,
      });
      expect(payloadFor(managerEn)).toMatchObject({
        title: 'New order #ORD-20261202-0042',
        body: '3 items to prepare, pickup 19:00 - 21:00.',
        clickAction: `${WEB}/en/merchant/orders/${id}`,
      });
    });

    it('is urgent, tagged with the order, and never shows the pickup code', async () => {
      const order = await placeOrder();
      const id = order._id.toHexString();

      await afterCreation(order);
      await queuedAfter(3);

      for (const job of queued) {
        expect(job.payload).toMatchObject({ tag: `order-${id}`, urgent: true });
        expect(job.payload.data).toEqual({
          trigger: NotificationTrigger.MERCHANT_NEW_ORDER,
          orderId: id,
          establishmentId: shop.toHexString(),
        });
        expect(JSON.stringify(job.payload)).not.toContain('4821');
      }
    });

    it('a delivery order is told as one to prepare for the driver', async () => {
      const order = await placeOrder({ deliveryMode: 'delivery', status: OrderStatus.CONFIRMED });

      await afterCreation(order);
      await queuedAfter(3);

      expect(payloadFor(managerEn)?.body).toBe('3 items to prepare for delivery.');
      expect(payloadFor(owner)?.body).toBe('Articles à préparer pour la livraison : 3.');
      expect(payloadFor(managerAr)?.body).toBe('عدد المنتجات المطلوب تحضيرها للتوصيل: 3.');
    });

    it('the dashboard of each of them gets the order at once, with its pickup code', async () => {
      const order = await placeOrder();

      await afterCreation(order);
      await queuedAfter(3);

      const told = websocket.sendToUser.mock.calls.map(([userId]) => String(userId)).sort();
      expect(told).toEqual(STAFF);
      for (const [, event, data] of websocket.sendToUser.mock.calls) {
        expect(event).toBe('order:new');
        expect(data).toMatchObject({
          orderId: order._id.toHexString(),
          orderNumber: 'ORD-20261202-0042',
          customerName: 'Amira B.',
          pickupDetails: { pickupCode: '4821', timeSlot: { startTime: '19:00', endTime: '21:00' } },
          pricing: { subtotal: SUBTOTAL },
          items: [
            { title: 'Panier du soir', quantity: 2, unitPrice: 6 },
            { title: 'Croissants', quantity: 1, unitPrice: 4 },
          ],
        });
        expect(JSON.stringify(data)).not.toContain('"total"');
      }
    });

    it.each([
      [{ firstName: 'Amira', lastName: null }, 'Amira'],
      [{ firstName: null, lastName: 'B.' }, 'B.'],
      [{ firstName: null, lastName: null }, 'Customer'],
    ])('a customer named %j shows on the dashboard as %p', async (names, shown) => {
      await userModel.collection.updateOne({ _id: customer }, { $set: names });
      const order = await placeOrder();

      await afterCreation(order);
      await queuedAfter(3);

      for (const [, , data] of websocket.sendToUser.mock.calls) {
        expect((data as Json)['customerName']).toBe(shown);
      }
      expect(websocket.sendToUser).toHaveBeenCalledTimes(3);
    });

    it('the queued job, run as Bull runs it, reaches the browser urgent and tagged, and each phone tagged', async () => {
      const order = await placeOrder();
      const id = order._id.toHexString();

      await afterCreation(order);
      await queuedAfter(3);
      await deliverQueued();

      const sent = mockFcmSend.mock.calls.map(([message]) => message);
      const browser = sent.find(message => 'fid' in message);
      expect(browser).toMatchObject({
        fid: 'owner-browser',
        webpush: {
          headers: { Urgency: 'high' },
          notification: {
            title: 'Nouvelle commande n° ORD-20261202-0042',
            tag: `order-${id}`,
            requireInteraction: true,
          },
          fcmOptions: { link: `${WEB}/fr/merchant/orders/${id}` },
        },
      });
      expect(
        sent
          .filter(message => 'token' in message)
          .map(message => ('token' in message ? message.token : ''))
          .sort(),
      ).toEqual(['manager-ar-phone', 'manager-en-phone']);
      // A phone shows one notification per order: a retry replaces it, never stacks.
      for (const phone of sent.filter(message => 'token' in message)) {
        expect(phone).toMatchObject({
          android: { notification: { tag: `order-${id}`, priority: 'high' } },
          apns: { headers: { 'apns-collapse-id': `order-${id}` } },
        });
        expect(phone).not.toHaveProperty('webpush');
      }
      expect(await notificationModel.countDocuments({ trigger: 'merchant_new_order' })).toBe(3);
    });

    it('a shop with nobody to tell (owner closed, no active manager) queues nothing and says so', async () => {
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.DELETED } },
      );
      await userModel.collection.updateMany(
        { _id: { $in: [managerAr, managerEn] } },
        { $set: { status: UserStatus.SUSPENDED } },
      );
      const order = await placeOrder();

      await afterCreation(order);

      expect(await queuedAfter(1, 300)).toEqual([]);
      expect(websocket.sendToUser).not.toHaveBeenCalled();
      expect(alertLog.warn).toHaveBeenCalledWith(expect.stringContaining('nobody to tell'));
    });
  });

  /**
   * The whole path, from the customer's tap: a pickup cash order placed by
   * the real `OrdersService.create` (its transaction, its reservation, its
   * creation hooks), heard by the listener, queued, run as Bull runs it, and
   * sent to every device of the shop's people.
   */
  describe('a pickup cash order placed through OrdersService.create', () => {
    const HOUR = 3_600_000;
    const SLOT = { startTime: '17:00', endTime: '18:00' };

    it('reaches the owner and both active managers, each in their own language, and their dashboards', async () => {
      await establishmentModel.collection.updateOne({ _id: shop }, {
        $set: {
          phoneNumber: '+21671000000',
          type: 'bakery',
          address: {
            street: '1 Rue de Test',
            city: 'Tunis',
            coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
          },
        },
      } as never);
      await userModel.collection.updateOne(
        { _id: customer },
        { $set: { phoneNumber: '+21620123456' } },
      );
      const offerId = new Types.ObjectId();
      await offerModel.collection.insertOne({
        _id: offerId,
        establishmentId: shop,
        title: 'Panier du soir',
        status: OfferStatus.ACTIVE,
        isActive: true,
        totalQuantity: 5,
        reservedQuantity: 0,
        soldQuantity: 0,
        pricing: { originalPrice: 30, discountedPrice: 12 },
        availableFrom: new Date(Date.now() - HOUR),
        availableUntil: new Date(Date.now() + 6 * HOUR),
        pickupTimeSlots: [{ ...SLOT, currentOrders: 0 }],
      } as never);
      const realOrders = Object.create(OrdersService.prototype) as OrdersService;
      Object.assign(realOrders, {
        orderModel,
        offerModel,
        userModel,
        establishmentModel,
        configService: { get: (_key: string, fallback?: unknown) => fallback },
        appLogger: noop(),
        logger: noop(),
        cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
        eventEmitter: emitter,
        eventBus: new EventBusService(emitter),
        schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
      });

      const order = await realOrders.create(
        {
          items: [{ offerId: offerId.toHexString(), quantity: 1 }],
          establishmentId: shop.toHexString(),
          pickupTimeSlot: SLOT,
          pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
          paymentMethod: 'cash_on_pickup',
        } as CreateOrderDto,
        customer.toHexString(),
      );
      const id = String(order._id);
      const number = order.orderNumber;
      expect(order.status).toBe(OrderStatus.RESERVED);

      expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
      expect(
        websocket.sendToUser.mock.calls
          .map(([userId, event]) => `${String(userId)} ${event}`)
          .sort(),
      ).toEqual(STAFF.map(userId => `${userId} order:new`));
      for (const [, , data] of websocket.sendToUser.mock.calls) {
        expect(data).toMatchObject({ orderId: id, orderNumber: number, customerName: 'Amira B.' });
      }

      await deliverQueued();

      const sent = mockFcmSend.mock.calls.map(([message]) => message);
      expect(sent).toHaveLength(3);
      expect(sent.find(message => 'fid' in message)).toMatchObject({
        fid: 'owner-browser',
        webpush: {
          notification: { title: `Nouvelle commande n° ${number}`, tag: `order-${id}` },
          fcmOptions: { link: `${WEB}/fr/merchant/orders/${id}` },
        },
      });
      const phone = (token: string) =>
        sent.find(message => 'token' in message && message.token === token);
      expect(phone('manager-ar-phone')).toMatchObject({
        notification: { title: `طلب جديد رقم ${number}` },
        android: { notification: { tag: `order-${id}` } },
      });
      expect(phone('manager-en-phone')).toMatchObject({
        notification: { title: `New order #${number}` },
        android: { notification: { tag: `order-${id}` } },
      });
    });
  });

  describe('the order as the alert reads it', () => {
    // The event was emitted while the order could be prepared; by the time the
    // listener reads it, it may have been cancelled or expired, never have left
    // PENDING_PAYMENT, or moved on (a driver took it, it is ready). The shop is
    // told of every order it still has to see through.
    const STATUSES = Object.values(OrderStatus);

    it.each(STATUSES.filter(status => isShopAlertStatus(status)))(
      'an order now %s is still told to the shop',
      async status => {
        const order = await placeOrder({ status });

        emitter.emit(ORDER_PREPARABLE_EVENT, new OrderPreparableEvent(order._id.toHexString()));

        expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
        expect(websocket.sendToUser).toHaveBeenCalledTimes(3);
      },
    );

    it.each(STATUSES.filter(status => !isShopAlertStatus(status)))(
      'an order now %s tells nobody',
      async status => {
        const order = await placeOrder({ status });

        emitter.emit(ORDER_PREPARABLE_EVENT, new OrderPreparableEvent(order._id.toHexString()));

        expect(await queuedAfter(1, 400)).toEqual([]);
        expect(websocket.sendToUser).not.toHaveBeenCalled();
        expect(alertLog.log).toHaveBeenCalledWith(expect.stringContaining(`it is ${status} now`));
      },
    );

    it('a cash delivery order a driver took before the read is still told, as one for delivery', async () => {
      const order = await placeOrder({
        deliveryMode: 'delivery',
        status: OrderStatus.DRIVER_ASSIGNED,
      });

      emitter.emit(ORDER_PREPARABLE_EVENT, new OrderPreparableEvent(order._id.toHexString()));

      expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
      expect(payloadFor(managerEn)?.body).toBe('3 items to prepare for delivery.');
    });
  });

  describe('who is told, by account status', () => {
    const managerIds = [managerAr, managerEn].map(id => id.toHexString());
    const ownerId = owner.toHexString();

    /**
     * The owner is told unless their account is closed: an owner who has not
     * verified their email yet, or whom an administrator suspended or
     * blocked, still has a shop that takes orders, and someone has to hear of
     * them. A closed account (DELETED, ANONYMIZED) is nobody's to tell.
     */
    it.each([
      [UserStatus.ACTIVE, true],
      [UserStatus.PENDING, true],
      [UserStatus.SUSPENDED, true],
      [UserStatus.BLOCKED, true],
      [UserStatus.DELETED, false],
      [UserStatus.ANONYMIZED, false],
    ] as const)('an owner whose account is %s is told: %p', async (status, told) => {
      await userModel.collection.updateOne({ _id: owner }, { $set: { status } });
      const order = await placeOrder();

      await afterCreation(order);

      const expected = (told ? [ownerId, ...managerIds] : managerIds).sort();
      expect(recipientsOf(await queuedAfter(expected.length))).toEqual(expected);
      expect(websocket.sendToUser.mock.calls.map(([id]) => String(id)).sort()).toEqual(expected);
    });

    it('names every account status in the owner table', () => {
      expect(Object.values(UserStatus).sort()).toEqual(
        [
          UserStatus.ACTIVE,
          UserStatus.PENDING,
          UserStatus.SUSPENDED,
          UserStatus.BLOCKED,
          UserStatus.DELETED,
          UserStatus.ANONYMIZED,
        ].sort(),
      );
    });

    /** A location manager speaks for the shop only while their account is active. */
    it.each(Object.values(UserStatus))(
      'a location manager whose account is %s is told only if active',
      async status => {
        await userModel.collection.updateOne({ _id: managerEn }, { $set: { status } });
        const order = await placeOrder();

        await afterCreation(order);

        const expected = [
          ownerId,
          managerAr.toHexString(),
          ...(status === UserStatus.ACTIVE ? [managerEn.toHexString()] : []),
        ].sort();
        expect(recipientsOf(await queuedAfter(expected.length))).toEqual(expected);
      },
    );

    it('a manager of another shop, or a merchant who owns another shop, is never told', async () => {
      await userModel.collection.insertOne(
        person(new Types.ObjectId(), UserRole.MERCHANT, 'en') as never,
      );
      const order = await placeOrder();

      await afterCreation(order);

      expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
    });
  });

  describe('an online order', () => {
    const AMOUNT_MILLIMES = SUBTOTAL * 1000;

    async function placeUnpaid(): Promise<{ order: OrderDocument; ref: string }> {
      const order = await placeOrder({
        status: OrderStatus.PENDING_PAYMENT,
        paymentProvider: 'konnect',
        paymentExpiresAt: new Date(Date.now() + 15 * 60_000),
      });
      const ref = `ref-${order._id.toHexString()}`;
      await attemptModel.collection.insertOne({
        orderId: order._id,
        attemptNumber: 1,
        provider: 'konnect',
        reference: ref,
        amount: SUBTOTAL,
        currency: 'TND',
        status: 'pending',
        active: true,
      } as never);
      return { order, ref };
    }

    it('is not told at creation, only once paid, and once however often the payment is confirmed', async () => {
      const { order, ref } = await placeUnpaid();

      await afterCreation(order);
      expect(await queuedAfter(1, 300)).toEqual([]);
      expect(websocket.sendToUser).not.toHaveBeenCalled();

      konnectApi.getPaymentDetails.mockResolvedValue({
        payment: { status: 'completed', amount: AMOUNT_MILLIMES, id: 'kp-1' },
      });
      await konnect.handleOrderWebhook(ref);
      // The same payment confirmed again: Konnect's retry, the app's check.
      await konnect.handleOrderWebhook(ref);
      await konnect.handleOrderWebhook(ref);

      expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
      expect(websocket.sendToUser).toHaveBeenCalledTimes(3);
      expect((await orderModel.findById(order._id).lean())?.status).toBe(OrderStatus.RESERVED);
    });

    it('two confirmations of the payment at once tell the shop once', async () => {
      const { ref } = await placeUnpaid();
      konnectApi.getPaymentDetails.mockResolvedValue({
        payment: { status: 'completed', amount: AMOUNT_MILLIMES, id: 'kp-1' },
      });

      await Promise.all([konnect.handleOrderWebhook(ref), konnect.handleOrderWebhook(ref)]);

      expect(recipientsOf(await queuedAfter(3))).toEqual(STAFF);
    });

    it('a payment not completed tells nobody', async () => {
      const { ref } = await placeUnpaid();
      konnectApi.getPaymentDetails.mockResolvedValue({
        payment: { status: 'pending', amount: AMOUNT_MILLIMES, id: 'kp-1' },
      });

      await konnect.handleOrderWebhook(ref);

      expect(await queuedAfter(1, 300)).toEqual([]);
    });

    it('a payment that arrives after the order was cancelled tells nobody', async () => {
      const { order, ref } = await placeUnpaid();
      await orderModel.collection.updateOne(
        { _id: order._id },
        { $set: { status: OrderStatus.CANCELLED } },
      );
      konnectApi.getPaymentDetails.mockResolvedValue({
        payment: { status: 'completed', amount: AMOUNT_MILLIMES, id: 'kp-1' },
      });

      await konnect.handleOrderWebhook(ref);

      expect(await queuedAfter(1, 300)).toEqual([]);
    });
  });
});
