/**
 * Nearby online drivers hear about a new delivery order once the shop can
 * prepare it (`ORDER_PREPARABLE_EVENT`): a cash order when it is placed, an
 * online one only once its payment is confirmed, and once however often that
 * payment is confirmed. An order still waiting for its payment, or closed
 * before the drivers would be told, reaches no driver. Against a real MongoDB
 * replica set.
 *
 * Real: `OrdersService.create` (and the creation hooks it runs after its
 * commit), `KonnectOrderService.handleOrderWebhook`, Nest's event emitter
 * with `DeliveryOrderListener` and `DriverNotificationsService` (the
 * `$near` read over the drivers' 2dsphere index). Stand-ins: Konnect's API,
 * the sale records written inside the payment transaction, the cache, the
 * pickup reminder, and the push send itself (a recorder of who would be
 * told).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/drivers/__tests__/new-delivery-order-drivers
 */
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { type ClientSession, type Connection, type Model, Types } from 'mongoose';

import { insertActiveShopOwner } from '../../../test/helpers/active-shop-owner';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ORDER_PREPARABLE_EVENT, OrderPreparableEvent } from '../../common/events/order.events';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { NotificationService } from '../../notifications/services/notification.service';
import { NotificationTrigger } from '../../notifications/types/notification.types';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import type { CreateOrderDto } from '../../orders/DTO/create-order.dto';
import { OrdersService } from '../../orders/order.service';
import {
  Order,
  OrderSchema,
  OrderStatus,
  type OrderDocument,
} from '../../orders/schemas/order.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { RefundRequestSchema } from '../../payments/schemas/refund-request.schema';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { toMillimes } from '../../subscription/services/konnect.service';
import { UserSchema } from '../../users/schemas/user.schema';
import { DeliveryOrderListener } from '../listeners/delivery-order.listener';
import {
  DriverProfile,
  DriverProfileSchema,
  type DriverProfileDocument,
} from '../schemas/driver-profile.schema';
import { DriverNotificationsService } from '../services/driver-notifications.service';

import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';

const HOUR = 3_600_000;
const SLOT = { startTime: '17:00', endTime: '18:00' };
/** The shop, [lng, lat]: the driver below is 300 m from it. */
const SHOP_AT: [number, number] = [10.18, 36.8];
const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

describe('a new delivery order reaches nearby drivers once it can be prepared (real MongoDB)', () => {
  let connection: Connection;
  let moduleRef: TestingModule;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let attemptModel: Model<unknown>;
  let driverModel: Model<DriverProfileDocument>;
  let emitter: EventEmitter2;
  let orders: OrdersService;
  let konnect: KonnectOrderService;

  /** Every push the drivers would get, one entry per driver per dispatch. */
  const pushed: ISendNotificationRequest[] = [];
  const notifications = {
    sendBulkNotification: jest.fn(async (requests: ISendNotificationRequest[]) => {
      await Promise.resolve();
      pushed.push(...requests);
      return requests.map(() => ({ success: true }));
    }),
  };
  const nearDriver = new Types.ObjectId();
  const offlineDriver = new Types.ObjectId();
  const farDriver = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `new_delivery_order_drivers_${process.pid}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model(Order.name, OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    attemptModel = connection.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<unknown>;
    const refundModel = connection.model('RefundRequest', RefundRequestSchema);
    driverModel = connection.model(
      DriverProfile.name,
      DriverProfileSchema,
    ) as unknown as Model<DriverProfileDocument>;
    const userModel = connection.model('User', UserSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    for (const m of [
      orderModel,
      offerModel,
      attemptModel,
      refundModel,
      driverModel,
      userModel,
      establishmentModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    await connection.createCollection('sale_markers');

    moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        DeliveryOrderListener,
        DriverNotificationsService,
        { provide: getModelToken(Order.name), useValue: orderModel },
        { provide: getModelToken(DriverProfile.name), useValue: driverModel },
        { provide: NotificationService, useValue: notifications },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();
    await moduleRef.init();
    emitter = moduleRef.get(EventEmitter2);
    Object.assign(moduleRef.get(DriverNotificationsService), { logger: noop() });
    Object.assign(moduleRef.get(DeliveryOrderListener), { logger: noop() });

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      configService: {
        get: (key: string, fallback?: unknown) =>
          key === 'FEATURE_ONLINE_PAYMENT' ? 'true' : fallback,
      },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: emitter,
      eventBus: new EventBusService(emitter),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });

    konnect = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(konnect, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      refundRequestModel: refundModel,
      eventEmitter: emitter,
      logger: noop(),
      createSaleRecords: async (order: OrderDocument, _a: unknown, session: ClientSession) => {
        await connection.collection('sale_markers').insertOne({ orderId: order._id }, { session });
      },
      konnectService: {
        getPaymentDetails: jest.fn(async (ref: string) => {
          const attempt = (await attemptModel.findOne({ reference: ref }).lean()) as {
            amount?: number;
          } | null;
          return {
            payment: { status: 'completed', amount: toMillimes(attempt?.amount ?? 0), id: ref },
          };
        }),
      },
    });
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    pushed.length = 0;
    notifications.sendBulkNotification.mockClear();
    await driverModel.collection.deleteMany({});
    const driver = (userId: Types.ObjectId, isOnline: boolean, at: [number, number]) => ({
      userId,
      idCardNumber: `ID-${userId.toHexString()}`,
      address: 'Tunis',
      isOnline,
      lastKnownLocation: { type: 'Point', coordinates: at },
    });
    await driverModel.collection.insertMany([
      driver(nearDriver, true, [10.183, 36.8]),
      driver(offlineDriver, false, [10.181, 36.8]),
      // Bizerte, ~60 km away: beyond the dispatch radius.
      driver(farDriver, true, [9.87, 37.27]),
    ] as never[]);
  });

  const customer = async (): Promise<string> => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      email: `c-${id.toHexString()}@example.test`,
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phoneNumber: '+21620123456',
    });
    return id.toHexString();
  };

  const shop = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('establishments').insertOne({
      _id: id,
      name: 'Patisserie Test',
      ownerId: await insertActiveShopOwner(connection),
      phoneNumber: '+21671000000',
      type: 'bakery',
      address: {
        street: '1 Rue de Test',
        city: 'Tunis',
        coordinates: { type: 'Point', coordinates: SHOP_AT },
      },
    });
    return id;
  };

  const bag = async (establishmentId: Types.ObjectId): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      establishmentId,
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
    } as never);
    return id;
  };

  /** Places an order through `OrdersService.create`, its creation hooks included. */
  const place = async (
    deliveryMode: 'delivery' | 'pickup',
    paymentMethod: 'online' | 'pay_on_delivery' | 'cash_on_pickup',
  ): Promise<OrderDocument> => {
    const where = await shop();
    const offerId = await bag(where);
    const order = await orders.create(
      {
        items: [{ offerId: offerId.toHexString(), quantity: 1 }],
        establishmentId: where.toHexString(),
        pickupTimeSlot: SLOT,
        pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
        paymentMethod,
        deliveryMode,
        ...(deliveryMode === 'delivery' && {
          deliveryAddress: {
            city: 'Tunis',
            coordinates: { lat: 36.81, lng: 10.19 },
          },
        }),
      } as CreateOrderDto,
      await customer(),
    );
    return order;
  };

  /** Its live Konnect attempt, for the webhook to settle. */
  const awaitingPayment = async (order: OrderDocument): Promise<string> => {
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
    return ref;
  };

  /** Waits until `n` pushes are recorded (the listener runs after the emit returns), then a little more. */
  const pushedAfter = async (n: number, withinMs = 3000): Promise<string[]> => {
    const deadline = Date.now() + withinMs;
    while (pushed.length < n && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    // Long enough for a second, unwanted round to show up.
    await new Promise(resolve => setTimeout(resolve, 150));
    return pushed.map(push => push.target.userId ?? '');
  };

  it('a cash delivery order reaches the online driver nearby when it is placed, once', async () => {
    const order = await placeOrderExpecting('pay_on_delivery', OrderStatus.CONFIRMED);

    expect(await pushedAfter(1)).toEqual([nearDriver.toHexString()]);
    expect(pushed[0]).toMatchObject({
      trigger: NotificationTrigger.DRIVER_NEW_ORDER_NEARBY,
      payload: { data: { orderId: String(order._id) } },
    });
    // The driver's pay, as the order fixed it at creation, read back from the order.
    expect(order.driverEarnings).toBeGreaterThan(0);
    expect(pushed[0]?.payload.body).toBe(
      `Pick up from Tunis and earn ${order.driverEarnings?.toFixed(3)} TND.`,
    );
  });

  it('an online delivery order waiting for its payment reaches no driver', async () => {
    await placeOrderExpecting('online', OrderStatus.PENDING_PAYMENT);

    expect(await pushedAfter(1, 400)).toEqual([]);
  });

  it('once paid it reaches the driver nearby once, however often the payment is confirmed', async () => {
    const order = await placeOrderExpecting('online', OrderStatus.PENDING_PAYMENT);
    const ref = await awaitingPayment(order);
    expect(await pushedAfter(1, 400)).toEqual([]);

    await Promise.all([konnect.handleOrderWebhook(ref), konnect.handleOrderWebhook(ref)]);
    await konnect.handleOrderWebhook(ref);

    expect((await orderModel.findById(order._id).select('status').lean())?.status).toBe(
      OrderStatus.CONFIRMED,
    );
    expect(await pushedAfter(1)).toEqual([nearDriver.toHexString()]);
    expect(pushed[0]?.payload.data).toMatchObject({ orderId: String(order._id) });
  });

  it('a payment that arrives after the order was cancelled reaches no driver', async () => {
    const order = await placeOrderExpecting('online', OrderStatus.PENDING_PAYMENT);
    const ref = await awaitingPayment(order);
    await orderModel.collection.updateOne(
      { _id: order._id },
      { $set: { status: OrderStatus.CANCELLED } },
    );

    await konnect.handleOrderWebhook(ref);

    expect(await pushedAfter(1, 400)).toEqual([]);
  });

  it('a pickup order reaches no driver', async () => {
    await place('pickup', 'cash_on_pickup');

    expect(await pushedAfter(1, 400)).toEqual([]);
  });

  it.each([
    OrderStatus.CANCELLED,
    OrderStatus.EXPIRED,
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.DRIVER_ASSIGNED,
  ])(
    'a delivery order already %s when the drivers would be told reaches no driver',
    async status => {
      const order = await placeOrderExpecting('pay_on_delivery', OrderStatus.CONFIRMED);
      await pushedAfter(1);
      pushed.length = 0;
      await orderModel.collection.updateOne({ _id: order._id }, { $set: { status } });

      emitter.emit(ORDER_PREPARABLE_EVENT, new OrderPreparableEvent(String(order._id)));

      expect(await pushedAfter(1, 400)).toEqual([]);
    },
  );

  async function placeOrderExpecting(
    paymentMethod: 'online' | 'pay_on_delivery',
    status: OrderStatus,
  ): Promise<OrderDocument> {
    const order = await place('delivery', paymentMethod);
    expect(order.status).toBe(status);
    return order;
  }
});
