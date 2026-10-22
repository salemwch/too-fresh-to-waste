/**
 * What an account erasure does to the customer's orders, on a real replica set
 * (`.claude/work/account-closure-anonymisation.md`): the orders stay as
 * transaction records, and the personal data they hold themselves goes - the
 * delivery address and the pickup instructions the customer typed. Their name,
 * email and phone live on the user row, which the anonymisation clears.
 *
 * Real code: OrdersService.anonymizeUserOrders on the real Order schema (strict
 * mode included: a path the schema does not declare is dropped, which is how
 * the earlier version wrote almost nothing). Stubbed: the logger.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { OrderStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrdersService } from '../order.service';
import { OrderSchema, type OrderDocument } from '../schemas/order.schema';

const MONGO_URI = requireMongoTestUri();

describe('Order data on account erasure - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let orders: OrdersService;

  const order = async (customerId: Types.ObjectId, over: Record<string, unknown> = {}) => {
    const _id = new Types.ObjectId();
    await connection.collection('orders').insertOne({
      _id,
      customerId,
      establishmentId: new Types.ObjectId(),
      status: OrderStatus.PICKED_UP,
      deliveryMode: 'delivery',
      deliveryAddress: { city: 'La Marsa', coordinates: { lat: 36.88, lng: 10.32 } },
      pickupDetails: {
        timeSlot: { startTime: '18:00', endTime: '19:00' },
        scheduledDate: new Date('2026-09-01T00:00:00Z'),
        qrCode: `qr-${_id.toString()}`,
        pickupCode: '123456',
        instructions: 'Call Amel on +21698123456 at the blue gate',
      },
      pricing: { subtotal: 12, deliveryFee: 3, total: 15 },
      ...over,
    });
    return _id;
  };

  const find = async (id: Types.ObjectId) => {
    const doc = await connection.collection('orders').findOne({ _id: id });
    return doc;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_erasure_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;

    // Only the model and the logger are read by anonymizeUserOrders.
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      appLogger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it("clears the erased customer's delivery address and pickup instructions, keeps the order", async () => {
    const customer = new Types.ObjectId();
    const first = await order(customer);
    const second = await order(customer, { status: OrderStatus.CANCELLED });
    const before = await find(first);

    await orders.anonymizeUserOrders(customer.toString());

    for (const id of [first, second]) {
      const doc = await find(id);
      expect(doc?.['deliveryAddress']).toBeNull();
      expect(doc?.['pickupDetails']).not.toHaveProperty('instructions');
      expect(JSON.stringify(doc)).not.toMatch(/marsa|amel|\+216|blue gate/i);
    }
    // The transaction record itself is untouched.
    const after = await find(first);
    expect(after).toMatchObject({
      customerId: customer,
      status: OrderStatus.PICKED_UP,
      pricing: before?.['pricing'],
      pickupDetails: expect.objectContaining({ pickupCode: '123456', qrCode: `qr-${first}` }),
    });
  });

  it("leaves every other customer's orders alone", async () => {
    const erased = new Types.ObjectId();
    const other = new Types.ObjectId();
    await order(erased);
    const kept = await order(other);
    const before = await find(kept);

    await orders.anonymizeUserOrders(erased.toString());

    expect(await find(kept)).toEqual(before);
  });

  it('running it again (the daily task republishing) changes nothing more', async () => {
    const customer = new Types.ObjectId();
    const id = await order(customer);
    await orders.anonymizeUserOrders(customer.toString());
    const once = await find(id);

    await orders.anonymizeUserOrders(customer.toString());

    const { updatedAt: _onceAt, ...onceRest } = once as Record<string, unknown>;
    const { updatedAt: _twiceAt, ...twiceRest } = (await find(id)) as Record<string, unknown>;
    expect(twiceRest).toEqual(onceRest);
  });

  it('a customer with no orders: nothing written, no error', async () => {
    await expect(
      orders.anonymizeUserOrders(new Types.ObjectId().toString()),
    ).resolves.toBeUndefined();
  });
});
