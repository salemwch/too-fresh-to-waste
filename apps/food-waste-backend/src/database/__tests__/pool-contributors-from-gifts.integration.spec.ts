/**
 * Migration 20261212-01: every gift already allocated counts its giver among
 * the contributors of each pool it reached, and each pool's
 * `contributorCount` is its contributor rows, on a real replica set.
 *
 * Why: the contributors of all time are now read from the contributor rows
 * alone (an index scan per distinct customer), so a gift allocated before the
 * rows were written in its own transaction (the badge job that wrote them
 * could fail, production showed 0 contributors with money in the pool) must
 * have its row; and a pool's count must say what its rows say.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/pool-contributors-from-gifts
 */
import { DonationGoalCategory } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { DonationAllocation } from '../../donations/schemas/user-donation.schema';
import { MIGRATIONS } from '../migrations';
import { poolContributorsFromGifts } from '../migrations/20261212-01-pool-contributors-from-gifts';

const { TSHIRTS, PANTS } = DonationGoalCategory;

describe('Migration 20261212-01 pool contributors from gifts (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_pool_contributors_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const db = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };
  const pools = () => db().collection('donationpools');
  const gifts = () => db().collection('userdonations');
  const rows = () => db().collection('poolcontributors');
  const run = async (): Promise<void> => {
    await poolContributorsFromGifts.up({ db: db(), connection, log: m => logs.push(m) });
  };

  const pool = async (contributorCount: number): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await pools().insertOne({
      _id,
      activeGoalCategory: TSHIRTS,
      status: 'active',
      isArchived: false,
      currentAmount: 1,
      targetAmount: 100,
      contributorCount,
    });
    return _id;
  };
  const gift = (userId: Types.ObjectId, over: Record<string, unknown>) => ({
    userId,
    orderId: new Types.ObjectId(),
    merchantId: new Types.ObjectId(),
    amount: 0.5,
    currency: 'TND',
    contributedAt: new Date(),
    isDeleted: false,
    reversedAt: null,
    ...over,
  });
  const rowsOf = async (poolId: Types.ObjectId) => {
    const found = await rows().find({ poolId }).project({ _id: 0, userId: 1 }).toArray();
    return found.map(row => String(row['userId'])).sort();
  };
  const countOf = async (poolId: Types.ObjectId) =>
    (await pools().findOne({ _id: poolId }))?.['contributorCount'] as number;

  it('is registered after the goals opened together', () => {
    // The id is what `schema_migrations` records: a change would run it again.
    expect(poolContributorsFromGifts.id).toBe('20261212-01-pool-contributors-from-gifts');
    const ids = MIGRATIONS.map(m => m.id);
    expect(ids).toContain(poolContributorsFromGifts.id);
    expect(ids.indexOf(poolContributorsFromGifts.id)).toBeGreaterThan(
      ids.indexOf('20261211-01-donation-goals-open-together'),
    );
  });

  it('a gift allocated before the choice existed: its giver counted in its one pool', async () => {
    const legacy = await pool(0);
    const giver = new Types.ObjectId();
    await gifts().insertOne(gift(giver, { donationPoolId: legacy }));

    await run();

    expect(await rowsOf(legacy)).toEqual([String(giver)]);
    // Production's 0 with money in the pool becomes what the rows say.
    expect(await countOf(legacy)).toBe(1);
  });

  it('a gift over two rounds: its giver counted in both (the second named only in its parts)', async () => {
    const first = await pool(0);
    const second = await pool(0);
    const giver = new Types.ObjectId();
    await gifts().insertOne(
      gift(giver, {
        allocation: DonationAllocation.CHOSEN,
        donationPoolId: first,
        allocations: [
          { poolId: first, category: PANTS, amount: 0.2 },
          { poolId: second, category: PANTS, amount: 0.3 },
        ],
      }),
    );

    await run();

    expect(await rowsOf(first)).toEqual([String(giver)]);
    expect(await rowsOf(second)).toEqual([String(giver)]);
    expect([await countOf(first), await countOf(second)]).toEqual([1, 1]);
  });

  it('two gifts of one customer in one pool: one row', async () => {
    const target = await pool(0);
    const giver = new Types.ObjectId();
    await gifts().insertMany([
      gift(giver, { allocation: DonationAllocation.AUTO, donationPoolId: target }),
      gift(giver, { allocation: DonationAllocation.CHOSEN, donationPoolId: target }),
    ]);

    await run();

    expect(await rowsOf(target)).toEqual([String(giver)]);
    expect(await countOf(target)).toBe(1);
  });

  it('no gift at all: nothing written, each count set to its rows (none)', async () => {
    const counted = await pool(4);

    await run();

    expect(await rows().countDocuments()).toBe(0);
    expect(await countOf(counted)).toBe(0);
  });

  it('a refunded gift and a gift still waiting count nowhere; a closed account’s gift still counts', async () => {
    const target = await pool(0);
    const refunded = new Types.ObjectId();
    const waiting = new Types.ObjectId();
    const closed = new Types.ObjectId();
    await gifts().insertMany([
      gift(refunded, { donationPoolId: target, reversedAt: new Date() }),
      gift(waiting, { allocation: DonationAllocation.PENDING, choiceDeadline: new Date() }),
      gift(closed, { donationPoolId: target, isDeleted: true }),
    ]);

    await run();

    expect(await rowsOf(target)).toEqual([String(closed)]);
    expect(await countOf(target)).toBe(1);
  });

  it('keeps the rows already there (points gifts have no gift row) and sets each count to its rows', async () => {
    const counted = await pool(5);
    const empty = await pool(3);
    const pointsGiver = new Types.ObjectId();
    const giver = new Types.ObjectId();
    await rows().insertOne({ poolId: counted, userId: pointsGiver });
    await gifts().insertOne(gift(giver, { donationPoolId: counted }));

    await run();

    expect(await rowsOf(counted)).toEqual([String(pointsGiver), String(giver)].sort());
    expect(await countOf(counted)).toBe(2);
    expect(await countOf(empty)).toBe(0);
  });

  it('is idempotent: a second run changes nothing', async () => {
    const target = await pool(0);
    await gifts().insertMany([
      gift(new Types.ObjectId(), { donationPoolId: target }),
      gift(new Types.ObjectId(), { donationPoolId: target }),
    ]);

    await run();
    await run();

    expect(await rows().countDocuments()).toBe(2);
    expect(await countOf(target)).toBe(2);
  });

  it('works through more gifts, and more pools, than one batch', async () => {
    const target = await pool(0);
    const count = 1203;
    await gifts().insertMany(
      Array.from({ length: count }, () => gift(new Types.ObjectId(), { donationPoolId: target })),
    );
    // Pools counted 1 with no row behind them: each set to 0.
    const stale = Array.from({ length: 1005 }, () => ({
      _id: new Types.ObjectId(),
      activeGoalCategory: PANTS,
      status: 'funded',
      contributorCount: 1,
    }));
    await pools().insertMany(stale);

    await run();

    expect(await rows().countDocuments({ poolId: target })).toBe(count);
    expect(await countOf(target)).toBe(count);
    expect(await pools().countDocuments({ contributorCount: 1 })).toBe(0);
    expect(logs.join(' ')).toContain(`${count} contributor row(s) written; 1006 pool count(s)`);
  });
});
