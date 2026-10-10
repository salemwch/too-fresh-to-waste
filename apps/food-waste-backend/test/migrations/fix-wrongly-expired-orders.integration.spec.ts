import { MongoClient, ObjectId } from 'mongodb';

import { repairWronglyExpiredOrders } from '../../scripts/migrations/fix-wrongly-expired-orders';
import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const DB_NAME = 'fix_wrongly_expired_orders_test';
const silent = (): void => undefined;

describe('fix-wrongly-expired-orders (real replica set)', () => {
  let client: MongoClient;

  const orders = () => client.db(DB_NAME).collection('orders');
  const offers = () => client.db(DB_NAME).collection('offers');

  const offer = async (reservedQuantity: number): Promise<ObjectId> => {
    const { insertedId } = await offers().insertOne({ reservedQuantity });
    return insertedId;
  };

  const reserved = async (id: ObjectId): Promise<unknown> =>
    (await offers().findOne({ _id: id }))?.['reservedQuantity'];

  /** A pickup the expiry cron wrongly overwrote: confirmed, then expired. */
  const wronglyExpired = (items: unknown[], overrides: Record<string, unknown> = {}) => ({
    status: 'expired',
    paymentStatus: 'paid',
    deliveryMode: 'pickup',
    cancellationReason: 'Order expired',
    pickupDetails: { actualPickupTime: new Date('2026-04-20T10:00:00Z') },
    items,
    ...overrides,
  });

  beforeAll(async () => {
    client = new MongoClient(requireMongoTestUri());
    await client.connect();
    // Transactions cannot create collections on older servers; create them first.
    await client.db(DB_NAME).createCollection('orders');
    await client.db(DB_NAME).createCollection('offers');
  });

  afterEach(async () => {
    await orders().deleteMany({});
    await offers().deleteMany({});
  });

  afterAll(async () => {
    await client.db(DB_NAME).dropDatabase();
    await client.close();
  });

  it('restores the order and adds the double-released quantity back', async () => {
    const offerId = await offer(5);
    const { insertedId } = await orders().insertOne(wronglyExpired([{ offerId, quantity: 2 }]));

    const summary = await repairWronglyExpiredOrders(client, true, {
      dbName: DB_NAME,
      log: silent,
    });

    expect(summary).toEqual({ found: 1, fixed: 1, inventoryFixed: 1, errors: [] });
    const order = await orders().findOne({ _id: insertedId });
    expect(order?.['status']).toBe('picked_up');
    expect(order).not.toHaveProperty('cancellationReason');
    expect(await reserved(offerId)).toBe(7);
  });

  it('writes nothing in dry-run mode', async () => {
    const offerId = await offer(5);
    const { insertedId } = await orders().insertOne(wronglyExpired([{ offerId, quantity: 2 }]));

    const summary = await repairWronglyExpiredOrders(client, false, {
      dbName: DB_NAME,
      log: silent,
    });

    expect(summary.found).toBe(1);
    expect(summary.fixed).toBe(0);
    expect((await orders().findOne({ _id: insertedId }))?.['status']).toBe('expired');
    expect(await reserved(offerId)).toBe(5);
  });

  it('is idempotent: a second run finds nothing and adds nothing', async () => {
    const offerId = await offer(5);
    await orders().insertOne(wronglyExpired([{ offerId, quantity: 2 }]));

    await repairWronglyExpiredOrders(client, true, { dbName: DB_NAME, log: silent });
    const second = await repairWronglyExpiredOrders(client, true, { dbName: DB_NAME, log: silent });

    expect(second.found).toBe(0);
    expect(await reserved(offerId)).toBe(7);
  });

  it.each([
    ['a paid order that genuinely expired unclaimed', { pickupDetails: {} }],
    ['an order with no pickupDetails at all', { pickupDetails: undefined }],
    ['a delivery order', { deliveryMode: 'delivery' }],
    ['an unpaid order', { paymentStatus: 'pending' }],
  ])('leaves %s untouched', async (_label, overrides) => {
    const offerId = await offer(5);
    const { insertedId } = await orders().insertOne(
      wronglyExpired([{ offerId, quantity: 2 }], overrides),
    );

    const summary = await repairWronglyExpiredOrders(client, true, {
      dbName: DB_NAME,
      log: silent,
    });

    expect(summary.found).toBe(0);
    expect((await orders().findOne({ _id: insertedId }))?.['status']).toBe('expired');
    expect(await reserved(offerId)).toBe(5);
  });

  it('skips an order with a malformed item and writes nothing for it', async () => {
    const offerId = await offer(5);
    const { insertedId } = await orders().insertOne(
      wronglyExpired([
        { offerId, quantity: 2 },
        { offerId, quantity: -100 },
      ]),
    );

    const summary = await repairWronglyExpiredOrders(client, true, {
      dbName: DB_NAME,
      log: silent,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.errors).toEqual([expect.stringContaining('items[1]')]);
    expect((await orders().findOne({ _id: insertedId }))?.['status']).toBe('expired');
    expect(await reserved(offerId)).toBe(5);
  });

  it('rolls the whole order back when an offer is missing mid-transaction', async () => {
    const present = await offer(5);
    const missing = new ObjectId();
    const { insertedId } = await orders().insertOne(
      wronglyExpired([
        { offerId: present, quantity: 2 },
        { offerId: missing, quantity: 1 },
      ]),
    );

    const summary = await repairWronglyExpiredOrders(client, true, {
      dbName: DB_NAME,
      log: silent,
    });

    expect(summary.fixed).toBe(0);
    expect(summary.errors).toEqual([expect.stringContaining(`offer ${missing.toHexString()}`)]);
    // The first $inc and the status flip both happened inside the aborted transaction.
    expect((await orders().findOne({ _id: insertedId }))?.['status']).toBe('expired');
    expect(await reserved(present)).toBe(5);
  });
});
