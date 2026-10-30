/**
 * `order.created` (plan 1C, Task 3): announced once the order's transaction
 * has committed, with every offer it holds, and never for an order that
 * aborted or for an idempotent replay. Real: OrdersService.create on a
 * replica set (transaction, stock reservation, order insert). Stand-ins: the
 * event bus (a recorder) and the side channels.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/order-created-event
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ORDER_CREATED_EVENT } from '../../common/events/order.events';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';
import { OrderSchema, type OrderDocument } from '../schemas/order.schema';

const HOUR = 3_600_000;
const SLOT = { startTime: '17:00', endTime: '18:00' };

describe('order.created (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let orders: OrdersService;
  const emitted: Array<[string, Record<string, unknown>]> = [];
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `order_created_event_${process.pid}`,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    const userModel = connection.model('User', UserSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    for (const m of [
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      configService: { get: (_key: string, fallback?: unknown) => fallback },
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      eventEmitter: { emit: jest.fn() },
      eventBus: {
        emit: jest.fn(async (name: string, payload: Record<string, unknown>) => {
          await Promise.resolve();
          emitted.push([name, payload]);
        }),
      },
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    emitted.length = 0;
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
      ownerId: new Types.ObjectId(),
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

  const request = (offers: Types.ObjectId[], establishmentId: Types.ObjectId): CreateOrderDto =>
    ({
      items: offers.map(offerId => ({ offerId: offerId.toHexString(), quantity: 1 })),
      establishmentId: establishmentId.toHexString(),
      pickupTimeSlot: SLOT,
      pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
      paymentMethod: 'cash_on_pickup',
    }) as CreateOrderDto;

  it('announces a committed order once, with its customer, every offer and its creation time', async () => {
    const [who, where] = [await customer(), await shop()];
    const [first, second] = [await bag(where, 3), await bag(where, 3)];

    const order = await orders.create(request([first, second], where), who);

    expect(emitted).toEqual([
      [
        ORDER_CREATED_EVENT,
        {
          orderId: String(order._id),
          userId: who,
          offerIds: [first.toHexString(), second.toHexString()],
          createdAt: order.createdAt,
        },
      ],
    ]);
    expect(order.createdAt).toBeInstanceOf(Date);
  });

  it('an order whose transaction aborts (the last bag already gone) announces nothing', async () => {
    const [who, where] = [await customer(), await shop()];
    const gone = await bag(where, 0);

    await expect(orders.create(request([gone], where), who)).rejects.toThrow();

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
    const bus = (orders as unknown as { eventBus: { emit: jest.Mock } }).eventBus;
    bus.emit.mockRejectedValueOnce(new Error('listener exploded'));

    const order = await orders.create(request([offer], where), who);

    expect(await orderModel.countDocuments({ _id: order._id })).toBe(1);
  });
});
