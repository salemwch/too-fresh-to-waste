/**
 * Migration 20261104-01 against a real MongoDB replica set.
 *
 * Delivered = paid (owner, 2026-11-04). A cash delivery from before the handover
 * code stayed `paymentStatus: pending` for good, so every paid report skipped it.
 * Each case is a promise the migration makes: what it changes, what it leaves
 * alone (online orders, any other payment state, any other status), that a rerun
 * changes nothing, that `updatedAt` stays, and that it works past one batch.
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { deliveredCashOrdersPaid } from '../migrations/20261104-01-delivered-cash-orders-paid';
import { MIGRATIONS } from '../migrations';

const MONGO_URI = requireMongoTestUri();
const LONG_AGO = new Date('2026-09-01T09:00:00.000Z');
/** One more than a batch. */
const PAST_ONE_BATCH = 501;

type Json = Record<string, unknown>;

describe('Migration 20261104-01 delivered cash orders paid (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_delivered_paid_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const orders = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('orders');
  };

  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await deliveredCashOrdersPaid.up({ db: connection.db, connection, log: m => logs.push(m) });
  };

  const order = (over: Json = {}): Json => ({
    _id: new Types.ObjectId(),
    status: 'delivered',
    deliveryMode: 'delivery',
    paymentStatus: 'pending',
    paymentDetails: { method: 'pay_on_delivery' },
    updatedAt: LONG_AGO,
    ...over,
  });

  const paymentStatusOf = async (doc: Json): Promise<unknown> => {
    const stored = await orders().findOne({ _id: doc['_id'] as Types.ObjectId });
    return stored?.['paymentStatus'];
  };

  it('is registered, so the release step runs it', () => {
    expect(MIGRATIONS).toContain(deliveredCashOrdersPaid);
  });

  describe('a delivered order not paid online, still pending, becomes paid', () => {
    it.each<[string, Json]>([
      ['cash at the door', {}],
      ['a method that is not stored', { paymentDetails: {} }],
      ['no payment details at all', { paymentDetails: undefined }],
      ['a provider that is not Konnect', { paymentProvider: 'stub' }],
      ['a stored short collection is still paid', { shortfall: 4 }],
    ])('%s', async (_label, over) => {
      const doc = order(over);
      await orders().insertOne(doc as never);

      await run();

      expect(await paymentStatusOf(doc)).toBe('paid');
    });
  });

  describe('everything else is left exactly as it is', () => {
    it.each<[string, Json]>([
      ['paid through Konnect', { paymentProvider: 'konnect', paymentDetails: { method: 'card' } }],
      ['an online order with no provider stored', { paymentDetails: { method: 'online' } }],
      ['already paid', { paymentStatus: 'paid' }],
      ['refunded', { paymentStatus: 'refunded' }],
      ['refund pending', { paymentStatus: 'refund_pending' }],
      ['failed', { paymentStatus: 'failed' }],
      ['still out for delivery', { status: 'out_for_delivery' }],
      ['a cash pickup not collected', { status: 'ready_for_pickup', deliveryMode: 'pickup' }],
      ['cancelled', { status: 'cancelled' }],
    ])('%s', async (_label, over) => {
      const doc = order(over);
      await orders().insertOne(doc as never);

      await run();

      const stored = await orders().findOne({ _id: doc['_id'] as Types.ObjectId });
      expect(stored).toEqual(doc);
    });
  });

  it('changes nothing but paymentStatus: updatedAt stays', async () => {
    const doc = order();
    await orders().insertOne(doc as never);

    await run();

    const stored = await orders().findOne({ _id: doc['_id'] as Types.ObjectId });
    expect(stored).toEqual({ ...doc, paymentStatus: 'paid' });
  });

  it('a rerun changes nothing and reports nothing', async () => {
    const doc = order();
    await orders().insertOne(doc as never);

    await run();
    const first = await orders().findOne({ _id: doc['_id'] as Types.ObjectId });
    await run();

    expect(await orders().findOne({ _id: doc['_id'] as Types.ObjectId })).toEqual(first);
    expect(logs).toEqual([
      'delivered cash orders paid: 1 order(s) set to paid',
      'delivered cash orders paid: 0 order(s) set to paid',
    ]);
  });

  it('works past one batch, and on an empty collection', async () => {
    await run();
    expect(logs).toEqual(['delivered cash orders paid: 0 order(s) set to paid']);

    await orders().insertMany(Array.from({ length: PAST_ONE_BATCH }, () => order()) as never[]);
    const online = order({ paymentDetails: { method: 'online' } });
    await orders().insertOne(online as never);

    await run();

    expect(await orders().countDocuments({ paymentStatus: 'paid' })).toBe(PAST_ONE_BATCH);
    expect(await paymentStatusOf(online)).toBe('pending');
    expect(logs[1]).toBe(`delivered cash orders paid: ${PAST_ONE_BATCH} order(s) set to paid`);
  });
});
