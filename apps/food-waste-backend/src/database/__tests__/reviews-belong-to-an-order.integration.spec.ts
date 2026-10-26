/**
 * Migration 20261026-01 against a real MongoDB replica set.
 *
 * Every review names the order it reviews (owner, 2026-10-26): `create`
 * refuses one without, and any stored without one is deleted outright, the
 * platform not having launched. The one-live-review-per-order rule then has
 * to reach every live review, which it did not: the partial unique index and
 * migration 20261025-02 cover only an `orderId` stored as an ObjectId and an
 * `isDeleted` of exactly `false`, while every reader counts a review live when
 * `isDeleted` is anything but `true`. Each case is a promise the migration
 * makes: what it deletes, what it rewrites, what it leaves alone, that the
 * shop's figures follow, that a rerun changes nothing, that it works past one
 * batch, and that the index then reaches every live review.
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ONE_LIVE_REVIEW_PER_ORDER_INDEX } from '../../reviews/schemas/review.schema';
import { reviewsBelongToAnOrder } from '../migrations/20261026-01-reviews-belong-to-an-order';
import { registerAllModels } from '../schema-registry';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST = new Date('2026-09-01T09:00:00.000Z');
const later = (days: number): Date => new Date(FIRST.getTime() + days * DAY_MS);

type Json = Record<string, unknown>;

describe('Migration 20261026-01 reviews belong to an order (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_review_order_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
    // What the release step does before running migrations (database/migrate.ts).
    registerAllModels(connection);
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const collection = (name: string) => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection(name);
  };
  const reviews = () => collection('reviews');
  const shops = () => collection('establishments');

  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await reviewsBelongToAnOrder.up({ db: connection.db, connection, log: m => logs.push(m) });
  };

  /** A shop whose stored figures are stale, so a recompute shows. */
  const shop = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await shops().insertOne({ _id: id, averageRating: 3, totalReviews: 2 });
    return id;
  };
  const figures = async (id: Types.ObjectId): Promise<Json> => {
    const doc = (await shops().findOne({ _id: id })) as Json;
    return { averageRating: doc['averageRating'], totalReviews: doc['totalReviews'] };
  };

  const review = (over: Json = {}): Json => ({
    _id: new Types.ObjectId(),
    reviewerId: new Types.ObjectId(),
    establishmentId: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    overallRating: 5,
    status: 'approved',
    isDeleted: false,
    createdAt: FIRST,
    updatedAt: FIRST,
    ...over,
  });
  const without = (doc: Json, field: string): Json => {
    const copy = { ...doc };
    delete copy[field];
    return copy;
  };

  const read = async (id: unknown): Promise<Json | null> => {
    const doc = await reviews().findOne({ _id: id as Types.ObjectId });
    return doc as Json | null;
  };
  const all = async (): Promise<unknown[]> => {
    const docs = await reviews().find({}).sort({ _id: 1 }).toArray();
    return docs;
  };

  const buildIndex = async (): Promise<void> => {
    await reviews().createIndex(
      ONE_LIVE_REVIEW_PER_ORDER_INDEX.fields,
      ONE_LIVE_REVIEW_PER_ORDER_INDEX.options,
    );
  };

  describe('a review without an order is deleted outright', () => {
    it('no orderId, a null one, or one that is not an id: live or deleted, all gone', async () => {
      const gone = [
        without(review(), 'orderId'),
        review({ orderId: null }),
        review({ orderId: 'not-an-order' }),
        review({ orderId: 42 }),
        without(review({ isDeleted: true, deletedAt: FIRST }), 'orderId'),
      ];
      const kept = review();
      await reviews().insertMany([...gone, kept]);

      await run();

      for (const doc of gone) {
        expect(await read(doc['_id'])).toBeNull();
      }
      expect(await read(kept['_id'])).not.toBeNull();
      expect(logs.join('\n')).toContain('5 review(s) without an order deleted');
    });

    it('the shop of a removed review is recomputed from what is left', async () => {
      const establishmentId = await shop();
      await reviews().insertMany([
        without(review({ establishmentId, overallRating: 1 }), 'orderId'),
        review({ establishmentId, overallRating: 5 }),
      ]);

      await run();

      expect(await figures(establishmentId)).toEqual({ averageRating: 5, totalReviews: 1 });
    });

    it('nothing to remove: no shop is touched, and nothing else is written', async () => {
      const establishmentId = await shop();
      await reviews().insertMany([review({ establishmentId }), review({ establishmentId })]);
      const before = await all();

      await run();

      // Stale on purpose: a recompute would have written 5 / 2.
      expect(await figures(establishmentId)).toEqual({ averageRating: 3, totalReviews: 2 });
      expect(await all()).toEqual(before);
      expect(logs.join('\n')).toContain('0 review(s) without an order deleted');
    });
  });

  describe('every live review comes inside the one-live-review-per-order index', () => {
    it('an orderId stored as a string becomes the ObjectId, live or deleted', async () => {
      const orderId = new Types.ObjectId();
      const deletedOrderId = new Types.ObjectId();
      const live = review({ orderId: orderId.toHexString() });
      const deleted = review({ orderId: deletedOrderId.toHexString(), isDeleted: true });
      await reviews().insertMany([live, deleted]);

      await run();

      const liveAfter = await read(live['_id']);
      const deletedAfter = await read(deleted['_id']);
      expect(liveAfter?.['orderId']).toBeInstanceOf(Types.ObjectId);
      expect(String(liveAfter?.['orderId'])).toBe(orderId.toHexString());
      expect(deletedAfter?.['orderId']).toBeInstanceOf(Types.ObjectId);
      expect(String(deletedAfter?.['orderId'])).toBe(deletedOrderId.toHexString());
    });

    it('isDeleted null, missing or not a boolean reads as live: it becomes false; true stays', async () => {
      const asNull = review({ isDeleted: null });
      const missing = without(review(), 'isDeleted');
      const odd = review({ isDeleted: 'no' });
      const deleted = review({ isDeleted: true });
      await reviews().insertMany([asNull, missing, odd, deleted]);

      await run();

      for (const doc of [asNull, missing, odd]) {
        expect((await read(doc['_id']))?.['isDeleted']).toBe(false);
      }
      expect((await read(deleted['_id']))?.['isDeleted']).toBe(true);
    });

    it.each([
      ['an orderId stored as a string', { orderId: 'string' }],
      ['isDeleted null', { isDeleted: null }],
    ])(
      'a second live review of an order, %s, is resolved as 20261025-02 does: the first stays',
      async (_label, shape) => {
        const establishmentId = await shop();
        const orderId = new Types.ObjectId();
        const first = review({ establishmentId, orderId, overallRating: 5, createdAt: FIRST });
        const second = review({
          establishmentId,
          overallRating: 1,
          createdAt: later(1),
          orderId: 'orderId' in shape ? orderId.toHexString() : orderId,
          ...('isDeleted' in shape ? { isDeleted: shape.isDeleted } : {}),
        });
        await reviews().insertMany([second, first]);

        await run();

        expect((await read(first['_id']))?.['isDeleted']).toBe(false);
        const removed = await read(second['_id']);
        expect({
          isDeleted: removed?.['isDeleted'],
          deletionReason: removed?.['deletionReason'],
        }).toEqual({ isDeleted: true, deletionReason: 'Duplicate review of the same order' });
        expect(await figures(establishmentId)).toEqual({ averageRating: 5, totalReviews: 1 });
      },
    );

    it('the index then builds, every live review is inside it, and it refuses a second one', async () => {
      const orderId = new Types.ObjectId();
      await reviews().insertMany([
        review({ orderId: orderId.toHexString() }),
        review({ isDeleted: null }),
        without(review(), 'isDeleted'),
        without(review(), 'orderId'),
        review({ isDeleted: true }),
      ]);

      await run();
      await buildIndex();

      const live = await reviews().countDocuments({ isDeleted: { $ne: true } });
      const reached = await reviews().countDocuments(
        ONE_LIVE_REVIEW_PER_ORDER_INDEX.options.partialFilterExpression,
      );
      expect({ live, reached }).toEqual({ live: 3, reached: 3 });
      await expect(reviews().insertOne(review({ orderId }))).rejects.toMatchObject({
        code: 11000,
      });
    });
  });

  it('a rerun changes nothing', async () => {
    const establishmentId = await shop();
    const orderId = new Types.ObjectId();
    await reviews().insertMany([
      without(review({ establishmentId }), 'orderId'),
      review({ establishmentId, orderId }),
      review({ establishmentId, orderId: orderId.toHexString(), createdAt: later(1) }),
      review({ establishmentId, isDeleted: null }),
    ]);
    await run();
    const once = { reviews: await all(), shop: await figures(establishmentId) };

    await run();

    expect({ reviews: await all(), shop: await figures(establishmentId) }).toEqual(once);
  });

  it('works past one batch', async () => {
    const count = 1_205;
    await reviews().insertMany([
      ...Array.from({ length: count }, () => without(review(), 'orderId')),
      ...Array.from({ length: count }, () =>
        review({ orderId: new Types.ObjectId().toHexString(), isDeleted: null }),
      ),
    ]);

    await run();

    expect(await reviews().countDocuments({})).toBe(count);
    expect(
      await reviews().countDocuments({ orderId: { $type: 'objectId' }, isDeleted: false }),
    ).toBe(count);
    expect(logs.join('\n')).toContain(`${count} review(s) without an order deleted`);
  });
});
