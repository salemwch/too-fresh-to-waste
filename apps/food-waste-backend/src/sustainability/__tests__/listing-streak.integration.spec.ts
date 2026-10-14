/**
 * The merchant listing streak, against a real MongoDB replica set.
 *
 * The nightly job used to be the only place freezes were spent, one per run,
 * and `@Cron` does not replay a tick missed while the instance sleeps. So a
 * gap of several nights cost one freeze, and a merchant who listed before the
 * next run lost the streak with freezes unspent. These tests drive the real
 * reads and conditional writes, with "today" fixed per test.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { UserDocument } from '../../users/schemas/user.schema';
import { StreakService } from '../services/streak.service';

const MONGO_URI = requireMongoTestUri();

describe('StreakService - against a real MongoDB replica set', () => {
  let connection: Connection;
  let users: Model<UserDocument>;
  let service: StreakService;
  let today: string;

  const merchant = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await users.collection.insertOne({
      _id: id,
      email: `${id.toHexString()}@example.com`,
      role: 'merchant',
      ...fields,
    } as never);
    return id;
  };

  const streakOf = async (id: Types.ObjectId) => {
    const doc = await users.collection.findOne(
      { _id: id },
      {
        projection: {
          _id: 0,
          listingStreak: 1,
          longestStreak: 1,
          lastListedDate: 1,
          streakFreezeCount: 1,
        },
      },
    );
    return doc;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `listing_streak_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    // A bare model: the service only reads and writes the streak fields.
    users = connection.model(
      'User',
      new mongoose.Schema({}, { strict: false, collection: 'users' }),
    ) as unknown as Model<UserDocument>;
  }, 60_000);

  beforeEach(async () => {
    await users.deleteMany({});
    const cronLock = {
      runExclusive: async (_name: string, _ttl: number, fn: () => Promise<void>) => {
        const result = await fn();
        return result;
      },
    } as unknown as CronLockService;
    service = new StreakService(users, cronLock);
    today = '2026-10-14';
    Object.assign(service, { getTodayTunis: () => today });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('a listing', () => {
    it('starts a streak for a merchant stored before the streak fields existed', async () => {
      const id = await merchant({});

      await service.recordListing(id.toHexString());

      expect(await streakOf(id)).toEqual({
        listingStreak: 1,
        longestStreak: 1,
        lastListedDate: '2026-10-14',
        streakFreezeCount: 0,
      });
    });

    it('extends a streak listed yesterday', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-13',
        streakFreezeCount: 0,
      });

      await service.recordListing(id.toHexString());

      expect(await streakOf(id)).toMatchObject({ listingStreak: 5, longestStreak: 5 });
    });

    it('spends freezes on nights the job never settled, and keeps the streak', async () => {
      // Listed on the 11th; the instance slept through the nightly runs.
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-11',
        streakFreezeCount: 2,
      });

      await service.recordListing(id.toHexString());

      expect(await streakOf(id)).toEqual({
        listingStreak: 5,
        longestStreak: 5,
        lastListedDate: '2026-10-14',
        streakFreezeCount: 0,
      });
    });

    it('restarts when the freezes do not cover the gap', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 8,
        lastListedDate: '2026-10-10',
        streakFreezeCount: 2,
      });

      await service.recordListing(id.toHexString());

      expect(await streakOf(id)).toEqual({
        listingStreak: 1,
        longestStreak: 8,
        lastListedDate: '2026-10-14',
        streakFreezeCount: 0,
      });
    });

    it('counts a day once, however many offers are published at the same moment', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-11',
        streakFreezeCount: 3,
      });

      await Promise.all(
        Array.from({ length: 6 }, async () => {
          await service.recordListing(id.toHexString());
        }),
      );

      // Two freezes for the 12th and 13th, spent once; one day added once.
      expect(await streakOf(id)).toMatchObject({ listingStreak: 5, streakFreezeCount: 1 });
    });

    it('does nothing for a merchant that does not exist', async () => {
      await expect(service.recordListing(new Types.ObjectId().toHexString())).resolves.toBe(
        undefined,
      );
      expect(await users.countDocuments()).toBe(0);
    });
  });

  describe('the nightly job', () => {
    it('spends one freeze per missed night, even after nights it did not run', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-10',
        streakFreezeCount: 3,
      });

      await service.processNightlyBreaks();

      // The 11th, 12th and 13th were missed: three freezes, covered through the 13th.
      expect(await streakOf(id)).toMatchObject({
        listingStreak: 4,
        lastListedDate: '2026-10-13',
        streakFreezeCount: 0,
      });
    });

    it('breaks the streak when the freezes run out', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-10',
        streakFreezeCount: 1,
      });

      await service.processNightlyBreaks();

      expect(await streakOf(id)).toMatchObject({ listingStreak: 0, streakFreezeCount: 0 });
    });

    it('leaves a merchant who listed yesterday alone', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-13',
        streakFreezeCount: 2,
      });

      await service.processNightlyBreaks();

      expect(await streakOf(id)).toMatchObject({ listingStreak: 4, streakFreezeCount: 2 });
    });

    it('settles the same days once when it runs twice', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-11',
        streakFreezeCount: 3,
      });

      await service.processNightlyBreaks();
      await service.processNightlyBreaks();

      expect(await streakOf(id)).toMatchObject({ streakFreezeCount: 1, listingStreak: 4 });
    });

    it('and a listing the same day settle the missed days once between them', async () => {
      const id = await merchant({
        listingStreak: 4,
        longestStreak: 4,
        lastListedDate: '2026-10-11',
        streakFreezeCount: 3,
      });

      await Promise.all([service.processNightlyBreaks(), service.recordListing(id.toHexString())]);

      expect(await streakOf(id)).toMatchObject({
        listingStreak: 5,
        lastListedDate: '2026-10-14',
        streakFreezeCount: 1,
      });
    });

    it('settles every merchant at risk in one run', async () => {
      const covered = await merchant({
        listingStreak: 3,
        lastListedDate: '2026-10-12',
        streakFreezeCount: 1,
      });
      const broken = await merchant({
        listingStreak: 3,
        lastListedDate: '2026-10-12',
        streakFreezeCount: 0,
      });

      await service.processNightlyBreaks();

      expect(await streakOf(covered)).toMatchObject({ listingStreak: 3, streakFreezeCount: 0 });
      expect(await streakOf(broken)).toMatchObject({ listingStreak: 0 });
    });
  });

  it('reports the streak as it stands today before the job has caught up', async () => {
    const id = await merchant({
      listingStreak: 6,
      longestStreak: 6,
      lastListedDate: '2026-10-10',
      streakFreezeCount: 1,
    });

    const data = await service.getStreakData(id.toHexString());

    expect(data).toMatchObject({ currentStreak: 0, freezesAvailable: 0, longestStreak: 6 });
    // Reading never writes.
    expect(await streakOf(id)).toMatchObject({ listingStreak: 6, streakFreezeCount: 1 });
  });
});
