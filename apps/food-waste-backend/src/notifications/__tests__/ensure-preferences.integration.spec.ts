/**
 * A user's preference document is created on first change by one upsert,
 * whoever writes first: a channel switch, the settings form or a device
 * registration. A read (the settings screen, a send check) answers today's
 * defaults without writing (owner, 2026-11-14: a GET never creates a record). Real: NotificationPreferencesService and its collection on a
 * replica set (the unique userId index decides every race).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/ensure-preferences
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import {
  NotificationPreference,
  type NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import {
  CHANNEL_DEFAULTS,
  channelSwitchesOf,
  sendPreferenceBlockOf,
  SETTABLE_CHANNELS,
  STORED_MASTER_DEFAULTS,
} from '../preferences/send-preference';
import { NotificationChannel, NotificationTrigger } from '../types/notification.types';

const MONGO_URI = requireMongoTestUri();
const quietLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
const duplicateKey = () => Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });

describe('the preference document, created on first change', () => {
  let connection: Connection;
  let model: Model<NotificationPreferenceDocument>;
  let preferences: NotificationPreferencesService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `ensure_preferences_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    model = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreferenceDocument>;
    await model.init();
    preferences = new NotificationPreferencesService(model, {
      emit: jest.fn().mockResolvedValue(undefined),
    } as unknown as EventBusService);
    Object.assign(preferences, { logger: quietLogger() });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await model.collection.deleteMany({});
  });

  const stored = async (userId: string) => {
    const row = await model.collection.findOne({ userId: new Types.ObjectId(userId) } as never);
    return row;
  };

  it("a read with no document answers today's defaults and writes nothing", async () => {
    const userId = new Types.ObjectId().toHexString();

    const first = await preferences.getPreferences(userId);
    await preferences.getPreferences(userId);

    expect(await model.countDocuments({})).toBe(0);
    // Never saved, so no timestamps: the route answers them as null.
    expect(first.createdAt).toBeUndefined();
    expect(first.updatedAt).toBeUndefined();
    expect(String(first.userId)).toBe(userId);
    expect(first.globalPushEnabled).toBe(true);
    expect(first.globalEmailEnabled).toBe(true);
    expect(first.globalSmsEnabled).toBe(false);
    expect(first.channels.get(NotificationChannel.OFFERS)).toMatchObject({
      push: true,
      email: false,
      sms: false,
    });
    expect(first.quietHours).toEqual({
      enabled: false,
      startTime: '22:00',
      endTime: '08:00',
      timezone: 'UTC',
    });
    expect(first.deviceTokens).toEqual([]);
  });

  // The send check's own no-row read is in send-preference-gate.integration.spec.ts.
  it('the quiet-hours check reads the defaults and writes nothing', async () => {
    const userId = new Types.ObjectId().toHexString();

    await expect(preferences.isInQuietHours(userId)).resolves.toBe(false);
    expect(await model.countDocuments({})).toBe(0);
  });

  it('a read answers the stored document, not the defaults', async () => {
    const userId = new Types.ObjectId();
    const written = new Date('2026-01-15T09:00:00.000Z');
    await model.collection.insertOne({
      userId,
      globalPushEnabled: false,
      deviceTokens: ['kept'],
      createdAt: written,
      updatedAt: written,
    } as never);

    const read = await preferences.getPreferences(userId.toHexString());

    expect(read.globalPushEnabled).toBe(false);
    expect(read.deviceTokens).toEqual(['kept']);
    expect(read.createdAt).toEqual(written);
    expect(await model.countDocuments({})).toBe(1);
  });

  it('the first change creates the defaults, once', async () => {
    const userId = new Types.ObjectId().toHexString();

    const first = await preferences.ensurePreferences(userId);
    const second = await preferences.ensurePreferences(userId);

    expect(String(second._id)).toBe(String(first._id));
    expect(await model.countDocuments({})).toBe(1);
    expect(first.createdAt).toBeInstanceOf(Date);
    // The second call wrote nothing: an upsert with timestamps on would $set updatedAt every time.
    expect(second.updatedAt?.getTime()).toBe(first.updatedAt?.getTime());
  });

  it('stores the defaults of every channel and the location, as written in MongoDB', async () => {
    const userId = new Types.ObjectId();

    await preferences.ensurePreferences(userId.toHexString());

    const stored = await model.collection.findOne({ userId } as never);
    // Each channel is a subdocument (Mongoose adds its _id); the switches are what matter.
    const channels = stored?.['channels'] as Record<string, Record<string, unknown>>;
    const switches = Object.fromEntries(
      Object.entries(channels).map(([name, { push, email, sms }]) => [name, { push, email, sms }]),
    );
    expect(switches).toEqual({
      [NotificationChannel.ORDER_UPDATES]: { push: true, email: true, sms: false },
      [NotificationChannel.PICKUP_REMINDERS]: { push: true, email: true, sms: true },
      [NotificationChannel.OFFERS]: { push: true, email: false, sms: false },
      [NotificationChannel.MARKETING]: { push: false, email: true, sms: false },
      [NotificationChannel.ADMIN]: { push: true, email: true, sms: false },
      [NotificationChannel.LEADERBOARD]: { push: true, email: true, sms: false },
      [NotificationChannel.DRIVER_JOBS]: { push: true, email: false, sms: false },
    });
    expect(stored?.['locationPreferences']).toEqual({
      radius: 5,
      enableNearbyOffers: true,
      savedLocations: [],
    });
  });

  it('turning off one switch of a category the row never stored writes only it; the rest reads as the defaults', async () => {
    const userId = new Types.ObjectId();
    // A row written before driver_jobs existed.
    await model.collection.insertOne({
      userId,
      globalPushEnabled: true,
      channels: { offers: { push: true, email: false, sms: false } },
    });

    await preferences.disableChannel(userId.toHexString(), NotificationChannel.DRIVER_JOBS, {
      push: true,
    });

    const stored = await model.collection.findOne({ userId } as never);
    const channels = stored?.['channels'] as Record<string, Record<string, unknown>>;
    expect(channels[NotificationChannel.DRIVER_JOBS]).toMatchObject({ push: false });
    expect(channels[NotificationChannel.DRIVER_JOBS]).not.toHaveProperty('email');
    expect(channels[NotificationChannel.OFFERS]).toEqual({ push: true, email: false, sms: false });
    expect(channelSwitchesOf(channels, NotificationChannel.DRIVER_JOBS)).toEqual({
      push: false,
      email: false,
      sms: false,
    });
  });

  it('a stored row missing its switches reads as the send check reads it', async () => {
    const userId = new Types.ObjectId();
    // An old row: no master switches, no channels.
    await model.collection.insertOne({ userId, deviceTokens: [] });

    const read = await preferences.getPreferences(userId.toHexString());
    const lean = await model.findOne({ userId }).lean().exec();

    expect({
      push: read.globalPushEnabled,
      email: read.globalEmailEnabled,
      sms: read.globalSmsEnabled,
    }).toEqual(STORED_MASTER_DEFAULTS);
    expect(
      Object.fromEntries(
        SETTABLE_CHANNELS.map(channel => {
          const entry = read.channels.get(channel);
          return [channel, { push: entry?.push, email: entry?.email, sms: entry?.sms }];
        }),
      ),
    ).toEqual(CHANNEL_DEFAULTS);
    // The check reads the row lean, where nothing was filled in.
    expect(sendPreferenceBlockOf(lean, NotificationTrigger.ORDER_CONFIRMED, 'push')).toBe(
      'master_off',
    );
    expect(sendPreferenceBlockOf(lean, NotificationTrigger.ORDER_CONFIRMED, 'email')).toBeNull();
  });

  it('never writes a document that exists, not even its updatedAt', async () => {
    const userId = new Types.ObjectId();
    const written = new Date('2026-01-15T09:00:00.000Z');
    await model.collection.insertOne({
      userId,
      globalPushEnabled: false,
      channels: { offers: { push: false, email: false, sms: false } },
      deviceTokens: ['kept'],
      createdAt: written,
      updatedAt: written,
    } as never);

    await preferences.ensurePreferences(userId.toHexString());
    await preferences.ensurePreferences(userId.toHexString());

    const doc = await stored(userId.toHexString());
    expect(doc).toMatchObject({
      globalPushEnabled: false,
      channels: { offers: { push: false } },
      deviceTokens: ['kept'],
    });
    // toMatchObject above cannot see an added $set; the timestamps can.
    expect(doc?.['updatedAt']).toEqual(written);
    expect(doc?.['createdAt']).toEqual(written);
  });

  it('a write whose row went after the read (account erased) answers USER_NOT_FOUND and writes nothing', async () => {
    const userId = new Types.ObjectId();
    // The read found a row; erasure removed it before the write.
    jest.spyOn(preferences, 'ensurePreferences').mockResolvedValueOnce({} as never);

    await expect(
      preferences.updatePreferences(userId.toHexString(), { globalPushEnabled: false }),
    ).rejects.toMatchObject({ status: 404 });

    expect(await model.countDocuments({ userId })).toBe(0);
  });

  it('enableChannel sets the kinds given to the values given and keeps the others', async () => {
    const userId = new Types.ObjectId();
    await model.collection.insertOne({
      userId,
      channels: { marketing: { push: false, email: true, sms: true } },
    });

    await preferences.enableChannel(userId.toHexString(), NotificationChannel.MARKETING, {
      push: true,
      sms: false,
    });

    const stored = await model.collection.findOne({ userId } as never);
    expect((stored?.['channels'] as Record<string, unknown>)['marketing']).toEqual({
      push: true,
      email: true,
      sms: false,
    });
  });

  it('leaves one document per user when first writers race beside a read, and none of them fails', async () => {
    const userIds = Array.from({ length: 10 }, () => new Types.ObjectId().toHexString());

    const answers = await Promise.allSettled(
      userIds.flatMap((userId, i) => [
        preferences.getPreferences(userId),
        preferences.enableChannel(userId, NotificationChannel.OFFERS, { push: true }),
        preferences.addDeviceToken(userId, `phone-${i}`),
      ]),
    );

    expect(answers.filter(answer => answer.status === 'rejected')).toEqual([]);
    expect(await model.countDocuments({})).toBe(userIds.length);
    for (const [i, userId] of userIds.entries()) {
      expect((await stored(userId))?.['deviceTokens']).toEqual([`phone-${i}`]);
    }
  });

  it('re-reads the row a lost race left behind', async () => {
    const userId = new Types.ObjectId();
    const winner = new Types.ObjectId();
    jest.spyOn(model, 'findOneAndUpdate').mockReturnValueOnce({
      orFail: () => ({
        exec: async () => {
          await model.collection.insertOne({ _id: winner, userId, deviceTokens: [] } as never);
          throw duplicateKey();
        },
      }),
    } as never);

    const preferencesDoc = await preferences.ensurePreferences(userId.toHexString());

    expect(String(preferencesDoc._id)).toBe(String(winner));
    expect(await model.countDocuments({})).toBe(1);
  });

  it('raises a failure that is not a duplicate, even when the row exists', async () => {
    const userId = new Types.ObjectId();
    await model.collection.insertOne({ userId, deviceTokens: [] } as never);
    jest.spyOn(model, 'findOneAndUpdate').mockReturnValueOnce({
      orFail: () => ({
        exec: async () => {
          await Promise.resolve();
          throw new Error('connection lost');
        },
      }),
    } as never);

    await expect(preferences.ensurePreferences(userId.toHexString())).rejects.toThrow(
      'connection lost',
    );
  });
});
