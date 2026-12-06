/**
 * `order.created` (owner ruling R2, 2026-10-31: an order placed after a push
 * is that push's attributed order, paid or not). Every order
 * `OrdersService.create` places announces it once, after the commit of its
 * transaction: a cash order (RESERVED / CONFIRMED) and an online one still
 * waiting for its payment (PENDING_PAYMENT) alike. Never for a transaction
 * that aborted, never for an idempotent replay. The payment confirmation
 * (`KonnectOrderService.handleOrderWebhook`) announces no outcome event of
 * its own: a successful purchase is read at completion (`order.completed`),
 * so a paid order that is never completed stays attributed only.
 *
 * Real: OrdersService.create and KonnectOrderService.handleOrderWebhook on a
 * replica set (transactions, stock, order, payment attempt, refund case).
 * Stand-ins: the event bus (a recorder), Konnect's API (a map of what it
 * reports), createSaleRecords (a marker in the same transaction) and the side
 * channels.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/order-created-event
 */
import mongoose, { type ClientSession, type Connection, type Model, Types } from 'mongoose';

import { insertActiveShopOwner } from '../../../test/helpers/active-shop-owner';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ORDER_CREATED_EVENT } from '../../common/events/order.events';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import {
  PaymentAttemptSchema,
  type PaymentAttempt,
} from '../../payments/schemas/payment-attempt.schema';
import { RefundRequestSchema } from '../../payments/schemas/refund-request.schema';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { toMillimes } from '../../subscription/services/konnect.service';
import { UserSchema } from '../../users/schemas/user.schema';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../schemas/order.schema';

const HOUR = 3_600_000;
const SLOT = { startTime: '17:00', endTime: '18:00' };

type Emitted = Array<[string, Record<string, unknown>]>;

describe('order.created (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let attemptModel: Model<PaymentAttempt>;
  let refundModel: Model<unknown>;
  let orders: OrdersService;
  let konnect: KonnectOrderService;
  const emitted: Emitted = [];
  /** What Konnect reports per payment reference (completed when absent). */
  const reported = new Map<string, string>();
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
  const bus = {
    emit: jest.fn(async (name: string, payload: Record<string, unknown>) => {
      await Promise.resolve();
      emitted.push([name, payload]);
    }),
  };
  /** The marker createSaleRecords writes in the confirming transaction; a test may make it throw. */
  const saleRecords = jest.fn(async (order: OrderDocument, _a: unknown, session: ClientSession) => {
    await connection.collection('sale_markers').insertOne({ orderId: order._id }, { session });
  });

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `order_created_event_${process.pid}`,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    attemptModel = connection.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<PaymentAttempt>;
    refundModel = connection.model(
      'RefundRequest',
      RefundRequestSchema,
    ) as unknown as Model<unknown>;
    const userModel = connection.model('User', UserSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    for (const m of [
      orderModel,
      offerModel,
      attemptModel,
      refundModel,
      userModel,
      establishmentModel,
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
      configService: {
        get: (key: string, fallback?: unknown) =>
          key === 'FEATURE_ONLINE_PAYMENT' ? 'true' : fallback,
      },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: { emit: jest.fn() },
      eventBus: bus,
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });
    konnect = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(konnect, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      refundRequestModel: refundModel,
      logger: noop(),
      // It has no bus any more; one handed over here would record anything it announced.
      eventBus: bus,
      createSaleRecords: saleRecords,
      konnectService: {
        getPaymentDetails: jest.fn(async (ref: string) => {
          const attempt = await attemptModel.findOne({ reference: ref }).lean();
          return {
            payment: {
              status: reported.get(ref) ?? 'completed',
              amount: toMillimes(attempt?.amount ?? 0),
              id: `kp-${ref}`,
            },
          };
        }),
      },
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    emitted.length = 0;
    reported.clear();
    bus.emit.mockClear();
    saleRecords.mockClear();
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
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    });
    return id;
  };

  const bag = async (establishmentId: Types.ObjectId, total: number): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      establishmentId,
      title: 'Surprise bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      totalQuantity: total,
      reservedQuantity: 0,
      soldQuantity: 0,
      pricing: { originalPrice: 30, discountedPrice: 12 },
      availableFrom: new Date(Date.now() - HOUR),
      availableUntil: new Date(Date.now() + 6 * HOUR),
      pickupTimeSlots: [{ ...SLOT, currentOrders: 0 }],
    } as never);
    return id;
  };

  const request = (
    offers: Types.ObjectId[],
    establishmentId: Types.ObjectId,
    paymentMethod: 'cash_on_pickup' | 'online' = 'cash_on_pickup',
  ): CreateOrderDto =>
    ({
      items: offers.map(offerId => ({ offerId: offerId.toHexString(), quantity: 1 })),
      establishmentId: establishmentId.toHexString(),
      pickupTimeSlot: SLOT,
      pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
      paymentMethod,
    }) as CreateOrderDto;

  /** An online order waiting for its payment, with its live Konnect attempt. */
  const online = async (): Promise<{ order: OrderDocument; who: string; ref: string }> => {
    const [who, where] = [await customer(), await shop()];
    const order = await orders.create(request([await bag(where, 3)], where, 'online'), who);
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
    return { order, who, ref };
  };
  const statusOf = async (order: OrderDocument) =>
    (await orderModel.findById(order._id).select('-_id status paymentStatus').lean()) as {
      status: string;
      paymentStatus: string;
    };
  const created = (order: OrderDocument, who: string, offerIds: string[]) => [
    ORDER_CREATED_EVENT,
    { orderId: String(order._id), userId: who, offerIds, createdAt: order.createdAt },
  ];

  describe('a cash order: announced when it is placed', () => {
    it('announces the committed order once, with its customer, every offer and its creation time', async () => {
      const [who, where] = [await customer(), await shop()];
      const [first, second] = [await bag(where, 3), await bag(where, 3)];

      const order = await orders.create(request([first, second], where), who);

      expect(order.status).toBe(OrderStatus.RESERVED);
      expect(emitted).toEqual([created(order, who, [first.toHexString(), second.toHexString()])]);
      expect(order.createdAt).toBeInstanceOf(Date);
    });

    it('an order whose transaction aborts (the last bag already gone) announces nothing', async () => {
      const [who, where] = [await customer(), await shop()];
      const gone = await bag(where, 0);

      await expect(orders.create(request([gone], where), who)).rejects.toThrow();

      expect(emitted).toEqual([]);
      expect(await orderModel.countDocuments({ customerId: new Types.ObjectId(who) })).toBe(0);
    });

    it('a transaction that aborts after the order was written announces nothing', async () => {
      const [who, where] = [await customer(), await shop()];
      const offer = await bag(where, 3);
      // The first step after `order.save` inside the transaction throws.
      const perf = jest.spyOn(orders as unknown as { perf: (l: string) => void }, 'perf');
      perf.mockImplementation((label: string) => {
        if (label === 'order.save') {
          throw new Error('aborted after the save');
        }
      });

      try {
        await expect(orders.create(request([offer], where), who)).rejects.toThrow();
      } finally {
        perf.mockRestore();
      }

      expect(emitted).toEqual([]);
      expect(await orderModel.countDocuments({ customerId: new Types.ObjectId(who) })).toBe(0);
    });

    it('an idempotent replay returns the first order and announces nothing more', async () => {
      const [who, where] = [await customer(), await shop()];
      const offer = await bag(where, 3);
      const key = `key-${new Types.ObjectId().toHexString()}`;

      await orders.createIdempotent(request([offer], where), who, key);
      await orders.createIdempotent(request([offer], where), who, key);

      expect(emitted.map(([name]) => name)).toEqual([ORDER_CREATED_EVENT]);
    });

    it('a bus that throws does not fail the committed order', async () => {
      const [who, where] = [await customer(), await shop()];
      const offer = await bag(where, 3);
      bus.emit.mockRejectedValueOnce(new Error('listener exploded'));

      const order = await orders.create(request([offer], where), who);

      expect(await orderModel.countDocuments({ _id: order._id })).toBe(1);
    });
  });

  describe('an online order: announced when it is placed, not again when it is paid', () => {
    it('placing it announces it once, still waiting for its payment', async () => {
      const { order, who } = await online();

      expect(order.status).toBe(OrderStatus.PENDING_PAYMENT);
      expect(emitted).toEqual([created(order, who, [String(order.items[0]?.offerId)])]);
    });

    it('its payment confirmed, by a webhook received twice and twice at once: nothing more', async () => {
      const { order, ref } = await online();
      emitted.length = 0;

      await Promise.all([konnect.handleOrderWebhook(ref), konnect.handleOrderWebhook(ref)]);
      await konnect.handleOrderWebhook(ref);

      expect(await statusOf(order)).toEqual({
        status: OrderStatus.RESERVED,
        paymentStatus: 'paid',
      });
      expect(emitted).toEqual([]);
    });

    it.each(['failed', 'pending', 'expired'])(
      'Konnect reports the payment %s: nothing',
      async status => {
        const { order, ref } = await online();
        emitted.length = 0;
        reported.set(ref, status);

        await konnect.handleOrderWebhook(ref);

        expect((await statusOf(order)).status).toBe(OrderStatus.PENDING_PAYMENT);
        expect(emitted).toEqual([]);
      },
    );

    it.each([OrderStatus.CANCELLED, OrderStatus.EXPIRED])(
      '%s before the payment came: the late payment is set aside for a refund, nothing more announced',
      async closed => {
        const { order, ref } = await online();
        emitted.length = 0;
        await orderModel.updateOne({ _id: order._id }, { $set: { status: closed } });

        await konnect.handleOrderWebhook(ref);

        expect((await statusOf(order)).status).toBe(closed);
        expect(await refundModel.countDocuments({ orderId: order._id })).toBe(1);
        expect(emitted).toEqual([]);
      },
    );

    it('a confirmation whose transaction aborts after the order was written: nothing more', async () => {
      const { order, ref } = await online();
      emitted.length = 0;
      saleRecords.mockRejectedValueOnce(new Error('ledger down'));

      await expect(konnect.handleOrderWebhook(ref)).rejects.toThrow('ledger down');

      expect(await statusOf(order)).toEqual({
        status: OrderStatus.PENDING_PAYMENT,
        paymentStatus: 'pending',
      });
      expect(emitted).toEqual([]);
    });

    it('a bus that throws on its placement does not fail the order, nor its payment after', async () => {
      bus.emit.mockRejectedValueOnce(new Error('listener exploded'));
      const { order, ref } = await online();

      expect(order.status).toBe(OrderStatus.PENDING_PAYMENT);
      await expect(konnect.handleOrderWebhook(ref)).resolves.toBeUndefined();
      expect(await statusOf(order)).toEqual({
        status: OrderStatus.RESERVED,
        paymentStatus: 'paid',
      });
    });
  });
});
