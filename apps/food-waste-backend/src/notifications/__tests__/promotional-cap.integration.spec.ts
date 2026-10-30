/**
 * The daily promotional cap on a real replica set: concurrent reservations
 * never pass it, a place belongs to one send (asking again takes no second
 * place), a new Tunis day starts over, a release gives back only that send's
 * place.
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
    const sends = doc?.['promotionalSends'] as Types.ObjectId[] | undefined;
    return { day: doc?.['promotionalDay'] as unknown, sends: sends?.map(id => id.toHexString()) };
  };
  const ids = (n: number) => Array.from({ length: n }, () => new Types.ObjectId());
  const hex = (list: Types.ObjectId[]) => list.map(id => id.toHexString());

  it('five sends at once with room for three: exactly three places', async () => {
    const userId = await person();
    const sends = ids(5);

    const taken = await Promise.all(
      sends.map(async sendId => {
        const took = await cap.reserve(userId, sendId, DAY, 3);
        return took;
      }),
    );

    expect(taken.filter(Boolean)).toHaveLength(3);
    const { day, sends: held } = await counter(userId);
    expect(day).toBe(DAY);
    expect([...(held ?? [])].sort()).toEqual(hex(sends.filter((_, i) => taken[i])).sort());
  });

  it('the same send asking again, even at once, holds one place', async () => {
    const userId = await person();
    const [sendId = new Types.ObjectId()] = ids(1);

    const again = await Promise.all([
      cap.reserve(userId, sendId, DAY, 3),
      cap.reserve(userId, sendId, DAY, 3),
    ]);

    expect(again).toEqual([true, true]);
    expect(await counter(userId)).toEqual({ day: DAY, sends: hex([sendId]) });
  });

  it('a send that already holds a place keeps it on a full day', async () => {
    const full = ids(3);
    const userId = await person({ promotionalDay: DAY, promotionalSends: full });

    await expect(cap.reserve(userId, full[1] ?? new Types.ObjectId(), DAY, 3)).resolves.toBe(true);
    expect(await counter(userId)).toEqual({ day: DAY, sends: hex(full) });
  });

  it('a new Tunis day starts over with this send alone', async () => {
    const userId = await person({ promotionalDay: '2026-10-28', promotionalSends: ids(3) });
    const [sendId = new Types.ObjectId()] = ids(1);

    await expect(cap.reserve(userId, sendId, DAY, 3)).resolves.toBe(true);
    expect(await counter(userId)).toEqual({ day: DAY, sends: hex([sendId]) });
  });

  it('a full day refuses another send and changes nothing', async () => {
    const full = ids(3);
    const userId = await person({ promotionalDay: DAY, promotionalSends: full });

    await expect(cap.reserve(userId, new Types.ObjectId(), DAY, 3)).resolves.toBe(false);
    expect(await counter(userId)).toEqual({ day: DAY, sends: hex(full) });
  });

  it('a stored list that is not a list counts as none', async () => {
    const userId = await person({ promotionalDay: DAY, promotionalSends: 'broken' });
    const [sendId = new Types.ObjectId()] = ids(1);

    await expect(cap.reserve(userId, sendId, DAY, 3)).resolves.toBe(true);
    expect(await counter(userId)).toEqual({ day: DAY, sends: hex([sendId]) });
  });

  it('no preference document: no place, nothing created', async () => {
    await expect(cap.reserve(new Types.ObjectId(), new Types.ObjectId(), DAY, 3)).resolves.toBe(
      false,
    );
    expect(await model.collection.countDocuments({})).toBe(0);
  });

  it("a release gives back that send's place only, once, and never another's", async () => {
    const [mine = new Types.ObjectId(), other = new Types.ObjectId()] = ids(2);
    const userId = await person({ promotionalDay: DAY, promotionalSends: [mine, other] });

    await cap.release(userId, mine);
    await cap.release(userId, mine);
    await cap.release(userId, new Types.ObjectId());

    expect(await counter(userId)).toEqual({ day: DAY, sends: hex([other]) });
  });
});
