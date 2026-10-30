/**
 * The daily promotional cap on a real replica set: concurrent reservations
 * never pass it, a new Tunis day starts over, a release gives back only that
 * day's place.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/promotional-cap
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PromotionalCapService } from '../engine/promotional-cap.service';
import {
  NotificationPreference,
  type NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';

const MONGO_URI = requireMongoTestUri();
const DAY = '2026-10-29';

describe('the daily promotional cap (real MongoDB)', () => {
  let connection: Connection;
  let model: Model<NotificationPreferenceDocument>;
  let cap: PromotionalCapService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `promotional_cap_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    model = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreferenceDocument>;
    await model.init();
    cap = new PromotionalCapService(model);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await model.collection.deleteMany({});
  });

  const person = async (extra: Record<string, unknown> = {}) => {
    const userId = new Types.ObjectId();
    await model.collection.insertOne({ userId, deviceTokens: [], ...extra });
    return userId;
  };
  const counter = async (userId: Types.ObjectId) => {
    const doc = await model.collection.findOne({ userId });
    return { day: doc?.['promotionalDay'] as unknown, count: doc?.['promotionalCount'] as unknown };
  };

  it('five at once with room for three: exactly three places', async () => {
    const userId = await person();

    const taken = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const took = await cap.reserve(userId, DAY, 3);
        return took;
      }),
    );

    expect(taken.filter(Boolean)).toHaveLength(3);
    expect(await counter(userId)).toEqual({ day: DAY, count: 3 });
  });

  it('a new Tunis day starts over at one', async () => {
    const userId = await person({ promotionalDay: '2026-10-28', promotionalCount: 3 });

    await expect(cap.reserve(userId, DAY, 3)).resolves.toBe(true);
    expect(await counter(userId)).toEqual({ day: DAY, count: 1 });
  });

  it('a full day refuses and changes nothing', async () => {
    const userId = await person({ promotionalDay: DAY, promotionalCount: 3 });

    await expect(cap.reserve(userId, DAY, 3)).resolves.toBe(false);
    expect(await counter(userId)).toEqual({ day: DAY, count: 3 });
  });

  it('no preference document: no place, nothing created', async () => {
    await expect(cap.reserve(new Types.ObjectId(), DAY, 3)).resolves.toBe(false);
    expect(await model.collection.countDocuments({})).toBe(0);
  });

  it('a release gives back one place of that day only, never below zero', async () => {
    const userId = await person({ promotionalDay: DAY, promotionalCount: 1 });

    await cap.release(userId, '2026-10-28');
    expect(await counter(userId)).toEqual({ day: DAY, count: 1 });
    await cap.release(userId, DAY);
    await cap.release(userId, DAY);
    expect(await counter(userId)).toEqual({ day: DAY, count: 0 });
  });
});
