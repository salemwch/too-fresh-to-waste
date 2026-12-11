/**
 * Migration 20261211-01: the five donation goals open together, on a real
 * replica set. The single-pool index goes, every goal gets its ACTIVE pool,
 * the snapshots follow each goal's round, and the gifts already allocated are
 * left as they are.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/donation-goals-open
 */
import { DonationGoalCategory } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { GOAL_SEQUENCE } from '../../donations/constants/goal-sequence.constant';
import {
  ACTIVE_POOL_PER_GOAL_INDEX,
  DonationPoolSchema,
  DonationPoolStatus,
} from '../../donations/schemas/donation-pool.schema';
import { MIGRATIONS } from '../migrations';
import {
  SINGLE_ACTIVE_POOL_INDEX,
  donationGoalsOpenTogether,
} from '../migrations/20261211-01-donation-goals-open-together';

const { TSHIRTS, PANTS, SHOES, CHILDREN_STUDIES, MEDICINE } = DonationGoalCategory;

describe('Migration 20261211-01 donation goals open together (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_donation_goals_${process.pid}_${Date.now()}`,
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
  const snapshots = () => db().collection('donationpoolsnapshots');
  const run = async (): Promise<void> => {
    await donationGoalsOpenTogether.up({ db: db(), connection, log: m => logs.push(m) });
  };

  /** The single-pool era as production holds it: the old index and one ACTIVE pool. */
  const singlePoolEra = async () => {
    await pools().createIndex(
      { status: 1 },
      {
        name: SINGLE_ACTIVE_POOL_INDEX,
        unique: true,
        partialFilterExpression: { status: DonationPoolStatus.ACTIVE, isArchived: false },
      },
    );
    await pools().insertOne({
      activeGoalCategory: TSHIRTS,
      season: 1,
      goalIndex: 0,
      status: DonationPoolStatus.ACTIVE,
      isArchived: false,
      currentAmount: 1.16,
      targetAmount: 3000,
      contributorCount: 0,
      cause: 'Community Food Relief',
      startDate: new Date(),
    });
    await snapshots().insertOne({
      category: TSHIRTS,
      itemPrice: 10,
      targetCount: 300,
      totalAmount: 1.5,
      totalItems: 0,
    });
  };

  const activeByGoal = async () => {
    const active = await pools()
      .find({ status: DonationPoolStatus.ACTIVE, isArchived: false })
      .toArray();
    return new Map(active.map(pool => [pool['activeGoalCategory'] as string, pool]));
  };

  it('is registered under its dated id, so the release step runs it once', () => {
    expect(MIGRATIONS).toContain(donationGoalsOpenTogether);
    expect(donationGoalsOpenTogether.id).toBe('20261211-01-donation-goals-open-together');
  });

  it('drops the single-pool index and opens every other goal at round 1', async () => {
    await singlePoolEra();

    await run();

    const names = (await pools().indexes()).map(index => index.name);
    expect(names).not.toContain(SINGLE_ACTIVE_POOL_INDEX);
    expect(logs[0]).toBe(`donationpools: ${SINGLE_ACTIVE_POOL_INDEX} dropped`);
    expect(logs[1]).toBe(
      'donationpools: opened PANTS, SHOES, CHILDREN_STUDIES, MEDICINE; ' +
        'left closed (no usable price) none; ' +
        "donationpoolsnapshots: 1 total(s) aligned to their goal's ACTIVE pool",
    );
    const active = await activeByGoal();
    expect([...active.keys()].sort()).toEqual([...GOAL_SEQUENCE].sort());
    // The pool that held the money is the one TSHIRTS keeps.
    expect(active.get(TSHIRTS)).toMatchObject({ currentAmount: 1.16, season: 1 });
    for (const category of [PANTS, SHOES, CHILDREN_STUDIES, MEDICINE]) {
      expect(active.get(category)).toMatchObject({
        season: 1,
        currentAmount: 0,
        contributorCount: 0,
        mealCount: 0,
        goalIndex: GOAL_SEQUENCE.indexOf(category),
        cause: 'Community Food Relief',
        completedGoals: [],
        distributionHistory: [],
      });
    }
  });

  it("each new goal's target is its snapshot price x count, the default where none is stored", async () => {
    await singlePoolEra();
    await snapshots().insertOne({ category: SHOES, itemPrice: 2, targetCount: 5, totalAmount: 0 });

    await run();

    const active = await activeByGoal();
    expect(active.get(SHOES)?.['targetAmount']).toBe(10);
    expect(active.get(PANTS)?.['targetAmount']).toBe(15 * 300);
  });

  it('creates every missing snapshot and sets each total to its goal’s ACTIVE pool', async () => {
    await singlePoolEra();

    await run();

    const stored = await snapshots().find().toArray();
    expect(stored.map(s => s['category']).sort()).toEqual([...GOAL_SEQUENCE].sort());
    const byCategory = new Map(stored.map(s => [s['category'] as string, s]));
    // 1.5 counted under the old rotation becomes what TSHIRTS' pool holds.
    expect(byCategory.get(TSHIRTS)).toMatchObject({
      totalAmount: 1.16,
      totalItems: 0,
      itemPrice: 10,
    });
    expect(byCategory.get(MEDICINE)).toMatchObject({
      totalAmount: 0,
      itemPrice: 5,
      targetCount: 500,
      targetAmount: 2500,
    });
  });

  it('a goal that already finished a round opens the round after it', async () => {
    await singlePoolEra();
    // Stored oldest first, so only a sort finds round 3 as the newest.
    const funded = {
      activeGoalCategory: MEDICINE,
      status: DonationPoolStatus.FUNDED,
      isArchived: false,
      currentAmount: 2500,
      targetAmount: 2500,
    };
    await pools().insertMany([
      { ...funded, season: 2 },
      { ...funded, season: 3 },
    ]);

    await run();

    expect((await activeByGoal()).get(MEDICINE)).toMatchObject({ season: 4, currentAmount: 0 });
  });

  it('a goal whose stored price gives no target is left closed and logged', async () => {
    await singlePoolEra();
    await snapshots().insertOne({ category: PANTS, itemPrice: 0, targetCount: 10, totalAmount: 0 });

    await run();

    expect((await activeByGoal()).has(PANTS)).toBe(false);
    expect(logs.join('\n')).toContain(`left closed (no usable price) ${PANTS};`);
  });

  it('a goal already open is not reported closed, whatever its stored price', async () => {
    await singlePoolEra();
    await snapshots().updateOne({ category: TSHIRTS }, { $set: { itemPrice: 0 } });

    await run();

    expect((await activeByGoal()).get(TSHIRTS)).toMatchObject({ currentAmount: 1.16 });
    expect(logs.join('\n')).toContain('left closed (no usable price) none;');
  });

  it('the goals opened carry the cause of the newest pool of any goal', async () => {
    const pool = { status: DonationPoolStatus.FUNDED, isArchived: false, currentAmount: 0 };
    // Stored oldest first, so only a sort finds the newest.
    await pools().insertMany([
      { ...pool, activeGoalCategory: SHOES, season: 1, cause: 'An old cause' },
      { ...pool, activeGoalCategory: TSHIRTS, season: 2, cause: 'Winter Clothes' },
    ]);

    await run();

    expect((await activeByGoal()).get(PANTS)?.['cause']).toBe('Winter Clothes');
  });

  it('leaves the gifts already allocated as they are', async () => {
    await singlePoolEra();
    const gift = {
      _id: new Types.ObjectId(),
      userId: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      donationPoolId: new Types.ObjectId(),
      goalCategoryAtContribution: TSHIRTS,
      amount: 0.1,
    };
    await db().collection('userdonations').insertOne(gift);

    await run();

    expect(await db().collection('userdonations').findOne({ _id: gift._id })).toEqual(gift);
  });

  it('is idempotent: a second run opens nothing and changes nothing', async () => {
    await singlePoolEra();
    await run();
    const poolsAfterFirst = await pools().find().sort({ _id: 1 }).toArray();
    const snapshotsAfterFirst = await snapshots().find().sort({ _id: 1 }).toArray();

    await run();

    expect(await pools().find().sort({ _id: 1 }).toArray()).toEqual(poolsAfterFirst);
    expect(await snapshots().find().sort({ _id: 1 }).toArray()).toEqual(snapshotsAfterFirst);
    expect(logs[logs.length - 1]).toContain('opened none');
  });

  it('an empty database: every goal opens at round 1', async () => {
    await run();

    const active = await activeByGoal();
    expect(active.size).toBe(GOAL_SEQUENCE.length);
    expect([...active.values()].map(p => p['season'])).toEqual(GOAL_SEQUENCE.map(() => 1));
    expect([...active.values()].map(p => p['cause'])).toEqual(
      GOAL_SEQUENCE.map(() => 'Community Food Relief'),
    );
  });

  it("leaves a database the schema's per-goal unique index builds on", async () => {
    await singlePoolEra();
    await run();

    const model = connection.model('DonationPool', DonationPoolSchema);
    await model.createIndexes();

    const names = (await pools().indexes()).map(index => index.name);
    expect(names).toContain(ACTIVE_POOL_PER_GOAL_INDEX);
  });
});
