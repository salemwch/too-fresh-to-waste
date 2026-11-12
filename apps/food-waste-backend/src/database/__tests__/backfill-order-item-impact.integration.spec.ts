/**
 * Migration 20261108-01 against a real MongoDB replica set.
 *
 * Order lines placed before `items.impact` was captured get one, marked
 * `legacy_estimate` / `current_offer`: what the order kept from order time
 * (title, weight copy) wins, the live offer fills the rest
 * (`.claude/work/historical-sustainability-integrity.md`). Each case is a
 * promise the migration makes: which lines it fills, what it reads from where,
 * that a rerun changes nothing, that an interrupted run finished by a rerun
 * ends where one clean run does, and that `updatedAt` stays.
 */
import mongoose, { type Connection, type mongo, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  FOOD_IMPACT_COEFFICIENTS,
  OFFER_TYPE_MULTIPLIERS,
} from '../../analytics/constants/sustainability.constants';
import { itemImpactOf } from '../../analytics/utils/item-impact.util';
import { runMigrations, type RunResult } from '../migration-runner';
import { MIGRATIONS } from '../migrations';
import { backfillOrderItemImpact } from '../migrations/20261108-01-backfill-order-item-impact';
import { backfillOrderItemImpactAgain } from '../migrations/20261112-01-backfill-order-item-impact-again';
import type { Migration } from '../migrations/migration';

const MONGO_URI = requireMongoTestUri();
const LONG_AGO = new Date('2026-09-01T09:00:00.000Z');
/** One more than a batch. */
const PAST_ONE_BATCH = 501;

type Json = Record<string, unknown>;

/**
 * `db` with `hook(n)` awaited before the n-th `orders.bulkWrite` (from 1):
 * a write that fails, or a change made between the batch read and its write.
 */
function beforeEachBulkWrite(db: mongo.Db, hook: (call: number) => void | Promise<void>): mongo.Db {
  let calls = 0;
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key !== 'collection') {
        return Reflect.get(target, key, receiver) as unknown;
      }
      return (name: string) => {
        const collection = target.collection(name);
        if (name !== 'orders') {
          return collection;
        }
        return new Proxy(collection, {
          get(c, k, r) {
            if (k === 'bulkWrite') {
              return async (...args: Parameters<typeof collection.bulkWrite>) => {
                calls += 1;
                await hook(calls);
                const result = await c.bulkWrite(...args);
                return result;
              };
            }
            const value = Reflect.get(c, k, r) as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(c) : value;
          },
        });
      };
    },
  });
}

describe('Migration 20261108-01 backfill order item impact (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_item_impact_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const dbOf = (conn: Connection): mongo.Db => {
    if (!conn.db) {
      throw new Error('no db');
    }
    return conn.db;
  };

  const run = async (db: mongo.Db = dbOf(connection)): Promise<void> => {
    await backfillOrderItemImpact.up({ db, connection, log: m => logs.push(m) });
  };

  const offer = async (fields: Json = {}, db: mongo.Db = dbOf(connection)) => {
    const _id = new Types.ObjectId();
    await db.collection('offers').insertOne({
      _id,
      title: 'Panier du jour',
      description: 'Produits frais du jour.',
      type: 'surprise_bag',
      categories: [],
      ...fields,
    });
    return _id;
  };

  const line = (offerId: Types.ObjectId, over: Json = {}): Json => ({
    offerId,
    offerTitle: 'Panier du jour',
    quantity: 1,
    unitPrice: 5,
    totalPrice: 5,
    originalPrice: 10,
    discountAmount: 5,
    ...over,
  });

  const order = async (items: Json[], db: mongo.Db = dbOf(connection)) => {
    const _id = new Types.ObjectId();
    await db
      .collection('orders')
      .insertOne({ _id, status: 'picked_up', items, updatedAt: LONG_AGO });
    return _id;
  };

  const stored = async (id: Types.ObjectId, db: mongo.Db = dbOf(connection)) => {
    const doc = await db.collection('orders').findOne({ _id: id });
    return doc as unknown as { items: Json[]; updatedAt: Date };
  };

  it('is registered after the migrations before it, so the release step runs it', () => {
    // Registry order (by id) is migrations-registry.spec.ts; a later migration may follow it.
    expect(MIGRATIONS).toContain(backfillOrderItemImpact);
  });

  it('fills a line with no impact and keeps an order-time one untouched', async () => {
    const offerId = await offer({ estimatedWeight: '2 kg', categories: ['Meat'] });
    const orderTime = itemImpactOf({ estimatedWeight: '1 kg', type: 'meal_deal' });
    const id = await order([line(offerId, { impact: orderTime }), line(offerId)]);

    await run();

    const { items, updatedAt } = await stored(id);
    expect(items[0]?.['impact']).toEqual(orderTime);
    expect(items[1]?.['impact']).toEqual({
      ...itemImpactOf({ estimatedWeight: '2 kg', type: 'surprise_bag', categories: ['Meat'] }),
      weightSource: 'legacy_estimate',
      basis: 'current_offer',
    });
    expect(updatedAt).toEqual(LONG_AGO);
  });

  describe('what it reads from where', () => {
    it("the weight copied at order time wins over the offer's weight now", async () => {
      const offerId = await offer({ estimatedWeight: '9 kg' });
      const id = await order([line(offerId, { estimatedWeight: '1.5 kg' })]);

      await run();

      expect((await stored(id)).items[0]?.['impact']).toMatchObject({
        kgPerUnit: 1.5,
        multiplier: 1,
      });
    });

    it('an empty copy means the offer had no weight then: the live weight is not read', async () => {
      const offerId = await offer({ estimatedWeight: '9 kg' });
      const id = await order([line(offerId, { estimatedWeight: '' })]);

      await run();

      expect((await stored(id)).items[0]?.['impact']).toMatchObject({
        kgPerUnit: FOOD_IMPACT_COEFFICIENTS.default.avgWeight,
        multiplier: OFFER_TYPE_MULTIPLIERS.surprise_bag,
      });
    });

    it('a line placed before the weight copy reads the live weight', async () => {
      const offerId = await offer({ estimatedWeight: '9 kg' });
      const id = await order([line(offerId)]);

      await run();

      expect((await stored(id)).items[0]?.['impact']).toMatchObject({ kgPerUnit: 9 });
    });

    it("the order-time title wins over the offer's title now", async () => {
      const offerId = await offer({ title: 'Panier 10 kg' });
      const id = await order([line(offerId, { offerTitle: 'Panier 3 kg' })]);

      await run();

      expect((await stored(id)).items[0]?.['impact']).toMatchObject({ kgPerUnit: 3 });
    });

    it('type, description and category come from the offer now', async () => {
      const offerId = await offer({
        type: 'meal_deal',
        description: 'Plat du jour',
        categories: ['Fish'],
      });
      const id = await order([line(offerId)]);

      await run();

      expect((await stored(id)).items[0]?.['impact']).toMatchObject({
        offerType: 'meal_deal',
        category: 'Fish',
        multiplier: OFFER_TYPE_MULTIPLIERS.meal_deal,
        carbonPerKg: FOOD_IMPACT_COEFFICIENTS.fish.carbonFootprint,
      });
    });

    it('a deleted offer: the line alone (its title), one item, default footprint', async () => {
      const id = await order([line(new Types.ObjectId(), { offerTitle: 'Lot 2 kg' })]);

      await run();

      expect((await stored(id)).items[0]?.['impact']).toEqual({
        ...itemImpactOf({ title: 'Lot 2 kg' }),
        weightSource: 'legacy_estimate',
        basis: 'current_offer',
      });
      expect(logs.at(-1)).toContain('1 from the order alone');
    });
  });

  it('a line stored with impact: null is filled like a missing one', async () => {
    const offerId = await offer({ estimatedWeight: '2 kg' });
    const id = await order([line(offerId, { impact: null })]);

    await run();

    expect((await stored(id)).items[0]?.['impact']).toMatchObject({
      kgPerUnit: 2,
      weightSource: 'legacy_estimate',
    });
  });

  it('an offer id that is not an ObjectId is read as a gone offer, not a crash', async () => {
    const id = await order([
      line(new Types.ObjectId(), { offerId: 'not-an-id', offerTitle: 'Lot 2 kg' }),
    ]);

    await run();

    expect((await stored(id)).items[0]?.['impact']).toMatchObject({
      kgPerUnit: 2,
      offerType: '',
      weightSource: 'legacy_estimate',
    });
  });

  describe('a change between the batch read and its write', () => {
    it('an impact written meanwhile is kept, never replaced', async () => {
      const offerId = await offer({ estimatedWeight: '2 kg' });
      const id = await order([line(offerId)]);
      const meanwhile = itemImpactOf({ estimatedWeight: '1 kg' });
      const db = beforeEachBulkWrite(dbOf(connection), async () => {
        await dbOf(connection)
          .collection('orders')
          .updateOne({ _id: id }, { $set: { 'items.0.impact': meanwhile } });
      });

      await run(db);

      expect((await stored(id)).items[0]?.['impact']).toEqual(meanwhile);
    });

    it('lines that moved meanwhile are not given each other’s impact', async () => {
      const heavy = await offer({ estimatedWeight: '9 kg' });
      const light = await offer({ estimatedWeight: '1 kg' });
      const id = await order([line(heavy), line(light)]);
      const db = beforeEachBulkWrite(dbOf(connection), async () => {
        const { items } = await stored(id);
        await dbOf(connection)
          .collection('orders')
          .updateOne({ _id: id }, { $set: { items: [...items].reverse() } });
      });

      await run(db);

      const { items } = await stored(id);
      expect(items.map(item => item['impact'])).toEqual([undefined, undefined]);
    });
  });

  describe('registered again (20261112-01) for lines the old version wrote during the deploy', () => {
    const release = async (migrations: readonly Migration[]): Promise<RunResult> => {
      const result = await runMigrations({
        connection,
        models: [],
        migrations,
        releaseSteps: [],
        maxDocsToBuild: 100_000,
        allowLargeIndexBuilds: false,
        dryRun: false,
        log: m => logs.push(m),
        lockPollMs: 20,
      });
      return result;
    };

    it('runs after 20261108-01 in the registry', () => {
      const ids = MIGRATIONS.map(m => m.id);
      expect(ids.indexOf(backfillOrderItemImpactAgain.id)).toBeGreaterThan(
        ids.indexOf(backfillOrderItemImpact.id),
      );
    });

    it('the next release fills a line written after the first run was recorded, and only that line', async () => {
      const offerId = await offer({ estimatedWeight: '2 kg' });
      const before = await order([line(offerId)]);
      expect((await release([backfillOrderItemImpact])).migrations).toEqual([
        backfillOrderItemImpact.id,
      ]);
      const firstRun = await stored(before);
      // The version still serving during that deploy wrote no impact.
      const duringDeploy = await order([line(offerId)]);

      const next = await release([backfillOrderItemImpact, backfillOrderItemImpactAgain]);

      expect(next.ok).toBe(true);
      expect(next.migrations).toEqual([backfillOrderItemImpactAgain.id]);
      expect((await stored(duringDeploy)).items[0]?.['impact']).toEqual(
        firstRun.items[0]?.['impact'],
      );
      expect(await stored(before)).toEqual(firstRun);
    });
  });

  it('a second run writes nothing', async () => {
    const offerId = await offer({ estimatedWeight: '2 kg' });
    const id = await order([line(offerId), line(offerId)]);
    await run();
    const first = await stored(id);

    await run();

    expect(await stored(id)).toEqual(first);
    expect(logs.at(-1)).toContain('0 line(s) backfilled');
  });

  it('a run interrupted part way, then rerun, ends equal to one clean run', async () => {
    const clean = connection.useDb(`${dbOf(connection).databaseName}_clean`);
    const seed = async (db: mongo.Db) => {
      for (let i = 0; i < PAST_ONE_BATCH; i += 1) {
        const _id = new Types.ObjectId(i.toString(16).padStart(24, '0'));
        await db.collection('offers').insertOne({ _id, title: `Panier ${(i % 9) + 1} kg` });
        await db.collection('orders').insertOne({
          _id,
          items: [line(_id, { offerTitle: i % 2 === 0 ? undefined : 'Lot 1 kg' })],
          updatedAt: LONG_AGO,
        });
      }
    };
    await seed(dbOf(connection));
    await seed(dbOf(clean));

    // The second batch's write fails, as a lost connection would.
    const real = dbOf(connection);
    const failing = beforeEachBulkWrite(real, call => {
      if (call === 2) {
        throw new Error('connection lost');
      }
    });
    await expect(run(failing)).rejects.toThrow('connection lost');
    expect(
      await real.collection('orders').countDocuments({ 'items.impact': { $exists: false } }),
    ).toBe(1);

    await run(real);
    await run(dbOf(clean));

    const all = async (db: mongo.Db) => {
      const docs = await db.collection('orders').find().sort({ _id: 1 }).toArray();
      return docs;
    };
    const resumed = await all(real);
    expect(resumed).toEqual(await all(dbOf(clean)));
    expect(resumed.every(doc => (doc['items'] as Json[])[0]?.['impact'] !== undefined)).toBe(true);
    expect(resumed.every(doc => (doc['updatedAt'] as Date).getTime() === LONG_AGO.getTime())).toBe(
      true,
    );
    await clean.dropDatabase();
  });
});
