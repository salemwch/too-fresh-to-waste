/**
 * Migration 20261025-02 against a real MongoDB replica set.
 *
 * One live review per order was a rule of the code only: the create
 * transaction's read (`findExistingReview`), which also looked only at the
 * reviewer's own reviews. The schema now declares a partial unique index on
 * `orderId` (`ONE_LIVE_REVIEW_PER_ORDER_INDEX`), which the release step
 * builds after the data migrations; this migration removes the duplicates it
 * would refuse. Each case is a promise it makes: the first review written
 * stays, later ones are soft-deleted with a reason, the shop's figures stop
 * counting them, a review outside the index is not touched, a rerun changes
 * nothing, it works past one batch, and the index then builds and refuses a
 * new duplicate.
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ONE_LIVE_REVIEW_PER_ORDER_INDEX } from '../../reviews/schemas/review.schema';
import { oneLiveReviewPerOrder } from '../migrations/20261025-02-one-live-review-per-order';
import { registerAllModels } from '../schema-registry';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST = new Date('2026-09-01T09:00:00.000Z');
const later = (days: number): Date => new Date(FIRST.getTime() + days * DAY_MS);

type Json = Record<string, unknown>;

describe('Migration 20261025-02 one live review per order (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_review_per_order_${process.pid}_${Date.now()}`,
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
    await oneLiveReviewPerOrder.up({ db: connection.db, connection, log: m => logs.push(m) });
  };

  const shop = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    // Figures as the duplicates left them: both reviews counted.
    await shops().insertOne({ _id: id, averageRating: 3, totalReviews: 2 });
    return id;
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

  /** A shop review written before an order was required: no orderId at all. */
  const noOrderReview = (): Json => {
    const doc = review();
    delete doc['orderId'];
    return doc;
  };

  const read = async (id: unknown): Promise<Json> => {
    const doc = await reviews().findOne({ _id: id as Types.ObjectId });
    if (!doc) {
      throw new Error('review gone');
    }
    return doc as unknown as Json;
  };

  const liveIds = async (orderId: Types.ObjectId): Promise<string[]> => {
    const docs = await reviews()
      .find({ orderId, isDeleted: false }, { projection: { _id: 1 } })
      .toArray();
    return docs.map(d => String(d['_id']));
  };

  const buildIndex = async (): Promise<void> => {
    await reviews().createIndex(
      ONE_LIVE_REVIEW_PER_ORDER_INDEX.fields,
      ONE_LIVE_REVIEW_PER_ORDER_INDEX.options,
    );
  };

  it('keeps the first review of an order and soft-deletes the later ones, with a reason', async () => {
    const orderId = new Types.ObjectId();
    const reviewerId = new Types.ObjectId();
    const first = review({ orderId, reviewerId, createdAt: FIRST });
    const second = review({ orderId, reviewerId, createdAt: later(1), overallRating: 1 });
    const third = review({ orderId, reviewerId, createdAt: later(2), overallRating: 1 });
    await reviews().insertMany([third, first, second]);

    await run();

    expect(await liveIds(orderId)).toEqual([String(first['_id'])]);
    for (const removed of [second, third]) {
      const doc = await read(removed['_id']);
      expect({
        isDeleted: doc['isDeleted'],
        deletedAt: doc['deletedAt'] instanceof Date,
        deletionReason: doc['deletionReason'],
      }).toEqual({
        isDeleted: true,
        deletedAt: true,
        deletionReason: 'Duplicate review of the same order',
      });
    }
  });

  it('two reviews written the same instant: the lower id stays', async () => {
    const orderId = new Types.ObjectId();
    const [a, b] = [new Types.ObjectId(), new Types.ObjectId()].sort((x, y) =>
      String(x).localeCompare(String(y)),
    );
    await reviews().insertMany([review({ _id: b, orderId }), review({ _id: a, orderId })]);

    await run();

    expect(await liveIds(orderId)).toEqual([String(a)]);
  });

  it("the shop's figures stop counting a removed duplicate", async () => {
    const establishmentId = await shop();
    const orderId = new Types.ObjectId();
    await reviews().insertMany([
      review({ establishmentId, orderId, overallRating: 5, createdAt: FIRST }),
      review({ establishmentId, orderId, overallRating: 1, createdAt: later(1) }),
    ]);

    await run();

    const after = (await shops().findOne({ _id: establishmentId })) as Json;
    expect({ averageRating: after['averageRating'], totalReviews: after['totalReviews'] }).toEqual({
      averageRating: 5,
      totalReviews: 1,
    });
  });

  it('a removed duplicate is no longer owed its owner email', async () => {
    const orderId = new Types.ObjectId();
    const second = review({ orderId, createdAt: later(1), ownerNoticePending: true });
    await reviews().insertMany([review({ orderId }), second]);

    await run();

    expect((await read(second['_id']))['ownerNoticePending']).toBeUndefined();
  });

  it('leaves alone what the index does not cover', async () => {
    const orderId = new Types.ObjectId();
    const live = review({ orderId, createdAt: later(1) });
    const deleted = review({
      orderId,
      isDeleted: true,
      deletedAt: FIRST,
      deletionReason: 'User requested deletion',
    });
    // Shop reviews written before an order was required carry no orderId.
    const noOrder = [noOrderReview(), noOrderReview()];
    const otherOrder = review();
    await reviews().insertMany([live, deleted, ...noOrder, otherOrder]);
    const before = await reviews().find({}).sort({ _id: 1 }).toArray();

    await run();

    expect(await reviews().find({}).sort({ _id: 1 }).toArray()).toEqual(before);
  });

  it('a review with no isDeleted field counts as live, and gets the field', async () => {
    const orderId = new Types.ObjectId();
    const legacy = review({ orderId, createdAt: FIRST });
    delete legacy['isDeleted'];
    const duplicate = review({ orderId, createdAt: later(1) });
    await reviews().insertMany([legacy, duplicate]);

    await run();

    expect((await read(legacy['_id']))['isDeleted']).toBe(false);
    expect((await read(duplicate['_id']))['isDeleted']).toBe(true);
  });

  it('a rerun changes nothing', async () => {
    const orderId = new Types.ObjectId();
    await reviews().insertMany([review({ orderId }), review({ orderId, createdAt: later(1) })]);
    await run();
    const once = await reviews().find({}).sort({ _id: 1 }).toArray();

    await run();

    expect(await reviews().find({}).sort({ _id: 1 }).toArray()).toEqual(once);
  });

  it('works past one batch of orders', async () => {
    const orders = Array.from({ length: 1_205 }, () => new Types.ObjectId());
    await reviews().insertMany(
      orders.flatMap(orderId => [
        review({ orderId, createdAt: FIRST }),
        review({ orderId, createdAt: later(1) }),
      ]),
    );

    await run();

    expect(await reviews().countDocuments({ isDeleted: false })).toBe(orders.length);
    expect(await reviews().countDocuments({ isDeleted: true })).toBe(orders.length);
    expect(logs.join('\n')).toContain(`${orders.length} duplicate review(s)`);
  });

  it('the index then builds, and refuses a second live review of an order', async () => {
    const orderId = new Types.ObjectId();
    await reviews().insertMany([review({ orderId }), review({ orderId, createdAt: later(1) })]);
    await run();

    await buildIndex();

    await expect(reviews().insertOne(review({ orderId }))).rejects.toMatchObject({ code: 11000 });
    // A deleted review of the order, and reviews with no order, still go in.
    await reviews().insertOne(review({ orderId, isDeleted: true }));
    await reviews().insertMany([noOrderReview(), noOrderReview()]);
  });

  it('without the migration, the index refuses to build over duplicates', async () => {
    const orderId = new Types.ObjectId();
    await reviews().insertMany([review({ orderId }), review({ orderId, createdAt: later(1) })]);

    await expect(buildIndex()).rejects.toMatchObject({ code: 11000 });
  });
});
