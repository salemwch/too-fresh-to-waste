/**
 * Migration 20261025-01 against a real MongoDB replica set.
 *
 * `POST /reviews/:id/share` appended every share to `metadata.shares` with an
 * unchecked platform string and no cap; nothing read the list, and every
 * review read sent it to clients. The migration removes the stored lists.
 * Each case is a promise it makes: the list goes, the count and the rest of
 * `metadata` stay, a review without a list is not written at all, a rerun
 * changes nothing, and it works past one batch.
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { unsetReviewMetadataShares } from '../migrations/20261025-01-unset-review-metadata-shares';

const MONGO_URI = requireMongoTestUri();
const LONG_AGO = new Date('2026-01-10T09:00:00.000Z');

type Json = Record<string, unknown>;

describe('Migration 20261025-01 unset review metadata.shares (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_review_shares_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const reviews = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('reviews');
  };

  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await unsetReviewMetadataShares.up({
      db: connection.db,
      connection,
      log: m => logs.push(m),
    });
  };

  const shares = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      platform: i % 2 === 0 ? 'whatsapp' : 'x'.repeat(2_000),
      sharedAt: LONG_AGO,
    }));

  const review = (over: Json = {}): Json => ({
    _id: new Types.ObjectId(),
    reviewerId: new Types.ObjectId(),
    overallRating: 5,
    status: 'approved',
    metrics: { shareCount: 0, helpfulCount: 0 },
    createdAt: LONG_AGO,
    updatedAt: LONG_AGO,
    ...over,
  });

  const read = async (id: unknown): Promise<Json> => {
    const doc = await reviews().findOne({ _id: id as Types.ObjectId });
    if (!doc) {
      throw new Error('review gone');
    }
    return doc as unknown as Json;
  };

  it('removes the list, keeping the count, the other metadata and the timestamps', async () => {
    const withOthers = review({
      metrics: { shareCount: 3, helpfulCount: 1 },
      metadata: { shares: shares(3), source: 'mobile', wordCount: 12 },
    });
    await reviews().insertOne(withOthers);

    await run();

    const { metadata: _m, ...rest } = withOthers;
    expect(await read(withOthers['_id'])).toEqual({
      ...rest,
      metadata: { source: 'mobile', wordCount: 12 },
    });
    expect(logs).toEqual(['review metadata.shares: removed from 1 review(s)']);
  });

  it('removes a metadata the list was the only field of, rather than leaving it empty', async () => {
    const onlyShares = review({
      metrics: { shareCount: 2, helpfulCount: 0 },
      metadata: { shares: shares(2) },
    });
    await reviews().insertOne(onlyShares);

    await run();

    const { metadata: _m, ...rest } = onlyShares;
    expect(await read(onlyShares['_id'])).toEqual(rest);
  });

  it('never writes a review without a list, an empty metadata of its own included', async () => {
    const untouched = [
      review(),
      review({ metadata: { source: 'web' } }),
      review({ metadata: {} }),
      review({ isDeleted: true }),
    ];
    await reviews().insertMany(untouched);

    await run();

    for (const doc of untouched) {
      expect(await read(doc['_id'])).toEqual(doc);
    }
    expect(logs).toEqual(['review metadata.shares: removed from 0 review(s)']);
  });

  it('is idempotent: a second run changes nothing', async () => {
    const docs = [
      review({ metadata: { shares: shares(1), source: 'mobile' } }),
      review({ metadata: { shares: shares(4) } }),
      review(),
    ];
    await reviews().insertMany(docs);

    await run();
    const afterFirst = await reviews().find({}).sort({ _id: 1 }).toArray();
    await run();

    expect(await reviews().find({}).sort({ _id: 1 }).toArray()).toEqual(afterFirst);
    expect(logs).toEqual([
      'review metadata.shares: removed from 2 review(s)',
      'review metadata.shares: removed from 0 review(s)',
    ]);
  });

  it('clears every review across several batches (500 per batch)', async () => {
    const docs = Array.from({ length: 1_101 }, (_, i) =>
      review(i % 3 === 0 ? {} : { metadata: { shares: shares(1) } }),
    );
    await reviews().insertMany(docs);
    const holding = docs.filter(d => d['metadata'] !== undefined).length;

    await run();

    expect(await reviews().countDocuments({ 'metadata.shares': { $exists: true } })).toBe(0);
    expect(await reviews().countDocuments({ metadata: { $exists: true } })).toBe(0);
    expect(await reviews().countDocuments({})).toBe(1_101);
    expect(logs).toEqual([`review metadata.shares: removed from ${holding} review(s)`]);
  });
});
