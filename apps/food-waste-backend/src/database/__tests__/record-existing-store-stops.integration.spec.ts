/**
 * Migration 20261121-02: a stop recorded on every store stopped before
 * `tradingStop` existed, on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/record-existing-store-stops
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { MIGRATIONS } from '../migrations';
import { recordExistingStoreStops } from '../migrations/20261121-02-record-existing-store-stops';

const DAY = 24 * 3_600_000;

describe('Migration 20261121-02 record existing store stops (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_store_stops_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const establishments = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('establishments');
  };
  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await recordExistingStoreStops.up({ db: connection.db, connection, log: m => logs.push(m) });
  };
  const store = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await establishments().insertOne({ _id, name: 'Shop', ...fields });
    return _id;
  };
  const stopOf = async (id: Types.ObjectId) => {
    const doc = await establishments().findOne({ _id: id });
    return doc?.['tradingStop'] as Record<string, unknown> | undefined;
  };

  it('is registered, last', () => {
    expect(MIGRATIONS.at(-1)).toBe(recordExistingStoreStops);
  });

  it('records an admin stop and both kinds of lapse, cancelling their open orders', async () => {
    const suspended = await store({
      status: 'suspended',
      subscriptionStatus: 'trial',
      trialEndsAt: new Date(Date.now() + 10 * DAY),
    });
    // Suspended by an admin after the trial lapsed: the admin's stop wins.
    const both = await store({ status: 'suspended', subscriptionStatus: 'suspended' });
    const trialOver = await store({
      status: 'active',
      subscriptionStatus: 'suspended',
      trialEndsAt: new Date(Date.now() - 10 * DAY),
    });
    const paidOver = await store({
      status: 'active',
      subscriptionStatus: 'suspended',
      subscriptionExpiresAt: new Date(Date.now() - 10 * DAY),
    });
    // An admin closed or rejected a trading store: a stop too (since 2026-11-21).
    const inactive = await store({ status: 'inactive', subscriptionStatus: 'trial' });
    const rejected = await store({ status: 'rejected', subscriptionStatus: 'trial' });
    const before = Date.now();

    await run();

    for (const [id, code] of [
      [suspended, 'STORE_SUSPENDED'],
      [both, 'STORE_SUSPENDED'],
      [trialOver, 'TRIAL_EXPIRED'],
      [paidOver, 'SUBSCRIPTION_EXPIRED'],
      [inactive, 'STORE_SUSPENDED'],
      [rejected, 'STORE_SUSPENDED'],
    ] as const) {
      const stop = await stopOf(id);
      expect(stop).toEqual({ code, at: expect.any(Date), cancelOpenOrders: true });
      expect((stop?.['at'] as Date).getTime()).toBeGreaterThanOrEqual(before - 1000);
    }
    expect(logs).toEqual([
      'establishments: stops recorded, open orders to cancel: 4 STORE_SUSPENDED, 1 TRIAL_EXPIRED, 1 SUBSCRIPTION_EXPIRED',
    ]);
  });

  it('leaves trading stores, and a store with a stop already, as they are', async () => {
    const trading = await store({
      status: 'active',
      subscriptionStatus: 'trial',
      trialEndsAt: new Date(Date.now() + DAY),
    });
    const paid = await store({
      status: 'active',
      subscriptionStatus: 'paid',
      subscriptionExpiresAt: new Date(Date.now() + DAY),
    });
    const pending = await store({ status: 'pending', subscriptionStatus: 'trial' });
    const existing = {
      code: 'STORE_SUSPENDED',
      at: new Date('2026-11-20T10:00:00Z'),
      kind: 'safety',
      cancelOpenOrders: true,
      settledAt: new Date('2026-11-20T10:00:01Z'),
    };
    const recorded = await store({ status: 'suspended', tradingStop: existing });

    await run();

    expect(await stopOf(trading)).toBeUndefined();
    expect(await stopOf(paid)).toBeUndefined();
    expect(await stopOf(pending)).toBeUndefined();
    expect(await stopOf(recorded)).toEqual(existing);
    expect(logs).toEqual([
      'establishments: stops recorded, open orders to cancel: 0 STORE_SUSPENDED, 0 TRIAL_EXPIRED, 0 SUBSCRIPTION_EXPIRED',
    ]);
  });

  it('writes nothing on a rerun', async () => {
    const id = await store({ status: 'suspended' });
    await run();
    const first = await stopOf(id);
    logs.length = 0;

    await run();

    expect(await stopOf(id)).toEqual(first);
    expect(logs).toEqual([
      'establishments: stops recorded, open orders to cancel: 0 STORE_SUSPENDED, 0 TRIAL_EXPIRED, 0 SUBSCRIPTION_EXPIRED',
    ]);
  });

  it('never replaces a stop the running version recorded after the store was read', async () => {
    const id = await store({ status: 'suspended' });
    const newer = {
      code: 'STORE_SUSPENDED',
      at: new Date('2026-11-21T09:00:00Z'),
      kind: 'safety',
      cancelOpenOrders: true,
    };
    const real = establishments();
    // An admin suspends the store again between the read and the write.
    const racing = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'bulkWrite') {
          return async (...args: Parameters<typeof real.bulkWrite>) => {
            await real.updateOne({ _id: id }, { $set: { tradingStop: newer } });
            const result = await real.bulkWrite(...args);
            return result;
          };
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    if (!connection.db) {
      throw new Error('no db');
    }
    const db = new Proxy(connection.db, {
      get(target, prop, receiver) {
        if (prop === 'collection') {
          return () => racing;
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });

    await recordExistingStoreStops.up({ db, connection, log: m => logs.push(m) });

    expect(await stopOf(id)).toEqual(newer);
  });
});
