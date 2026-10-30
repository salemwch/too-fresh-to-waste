/**
 * Each device's reported notification permission, kept by token hash beside
 * the tokens, so the engine skips a phone whose notifications are off. Real:
 * NotificationPreferencesService and its collection on a replica set.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/device-state
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { NOTIFICATION_DEVICE_TOKENS_MAX } from '../../common/constants/document-limits.constant';
import {
  NotificationPreference,
  type NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { hashToken } from '../utils/push-device-result.util';

const MONGO_URI = requireMongoTestUri();
const quietLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });
type Json = Record<string, unknown>;

describe('device state, reported at registration', () => {
  let connection: Connection;
  let model: Model<NotificationPreferenceDocument>;
  let preferences: NotificationPreferencesService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `device_state_${Date.now()}`,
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
    await model.collection.deleteMany({});
  });

  const user = () => new Types.ObjectId().toHexString();
  const doc = async (userId: string) =>
    (await model.collection.findOne({ userId: new Types.ObjectId(userId) })) as Json | null;
  const states = async (userId: string) => ((await doc(userId))?.['deviceState'] ?? []) as Json[];

  it('records the permission by token hash, and never the token', async () => {
    const userId = user();

    await preferences.addDeviceToken(userId, 'tok-a', {
      platform: 'android',
      osPermission: 'denied',
    });

    expect(await states(userId)).toEqual([
      {
        tokenHash: hashToken('tok-a'),
        osPermission: 'denied',
        platform: 'android',
        updatedAt: expect.any(Date),
      },
    ]);
    expect(JSON.stringify(await states(userId))).not.toContain('tok-a');
  });

  it('reads an old app that reports nothing as "unknown", and stores no platform', async () => {
    const userId = user();

    await preferences.addDeviceToken(userId, 'tok-a');

    expect(await states(userId)).toEqual([
      { tokenHash: hashToken('tok-a'), osPermission: 'unknown', updatedAt: expect.any(Date) },
    ]);
  });

  it('does not store a platform it does not know', async () => {
    const userId = user();

    await preferences.addDeviceToken(userId, 'tok-a', {
      platform: 'symbian',
      osPermission: 'granted',
    });

    expect((await states(userId))[0]).not.toHaveProperty('platform');
  });

  it("replaces a device's earlier report and moves it to the end", async () => {
    const userId = user();
    await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'denied' });
    await preferences.addDeviceToken(userId, 'tok-b', { osPermission: 'granted' });

    await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'granted' });

    expect((await states(userId)).map(s => [s['tokenHash'], s['osPermission']])).toEqual([
      [hashToken('tok-b'), 'granted'],
      [hashToken('tok-a'), 'granted'],
    ]);
  });

  it(`keeps the ${NOTIFICATION_DEVICE_TOKENS_MAX} most recent devices, in step with the tokens`, async () => {
    const userId = user();
    for (let i = 0; i <= NOTIFICATION_DEVICE_TOKENS_MAX; i++) {
      await preferences.addDeviceToken(userId, `tok-${i}`, { osPermission: 'granted' });
    }

    const stored = await doc(userId);
    const tokens = stored?.['deviceTokens'] as string[];
    expect(tokens).toHaveLength(NOTIFICATION_DEVICE_TOKENS_MAX);
    expect((stored?.['deviceState'] as Json[]).map(s => s['tokenHash'])).toEqual(
      tokens.map(hashToken),
    );
  });

  it("drops the device's state on sign-out", async () => {
    const userId = user();
    await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'granted' });
    await preferences.addDeviceToken(userId, 'tok-b', { osPermission: 'granted' });

    await preferences.removeDeviceToken(userId, 'tok-a');

    expect((await states(userId)).map(s => s['tokenHash'])).toEqual([hashToken('tok-b')]);
  });

  it('a re-registration that reports nothing keeps what the device reported before', async () => {
    const userId = user();
    await preferences.addDeviceToken(userId, 'tok-a', {
      platform: 'android',
      osPermission: 'denied',
    });
    await preferences.addDeviceToken(userId, 'tok-b', { osPermission: 'granted' });

    // Today's app sends only the token (and sometimes the platform) on every start.
    await preferences.addDeviceToken(userId, 'tok-a');
    await preferences.addDeviceToken(userId, 'tok-b', { platform: 'ios' });

    expect(await states(userId)).toEqual([
      {
        tokenHash: hashToken('tok-a'),
        osPermission: 'denied',
        platform: 'android',
        updatedAt: expect.any(Date),
      },
      {
        tokenHash: hashToken('tok-b'),
        osPermission: 'granted',
        platform: 'ios',
        updatedAt: expect.any(Date),
      },
    ]);
  });

  it("keeps the re-registered device's own report, not another device's", async () => {
    const userId = user();
    await preferences.addDeviceToken(userId, 'tok-a', {
      platform: 'android',
      osPermission: 'denied',
    });
    await preferences.addDeviceToken(userId, 'tok-b', { platform: 'ios', osPermission: 'granted' });

    await preferences.addDeviceToken(userId, 'tok-b');

    expect(
      (await states(userId)).map(s => [s['tokenHash'], s['osPermission'], s['platform']]),
    ).toEqual([
      [hashToken('tok-a'), 'denied', 'android'],
      [hashToken('tok-b'), 'granted', 'ios'],
    ]);
  });

  it('a re-registration replaces only what it reports', async () => {
    const userId = user();
    await preferences.addDeviceToken(userId, 'tok-a', {
      platform: 'android',
      osPermission: 'denied',
    });

    await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'granted' });

    expect((await states(userId))[0]).toMatchObject({
      osPermission: 'granted',
      platform: 'android',
    });
  });

  it('a token that moves from another account starts "unknown", not with that account\'s report', async () => {
    const first = user();
    const second = user();
    await preferences.addDeviceToken(first, 'shared', { platform: 'ios', osPermission: 'denied' });

    await preferences.addDeviceToken(second, 'shared');

    expect(await states(second)).toEqual([
      { tokenHash: hashToken('shared'), osPermission: 'unknown', updatedAt: expect.any(Date) },
    ]);
  });

  it('the invalid-token clean-up drops the state with each token', async () => {
    const first = user();
    const second = user();
    await preferences.addDeviceToken(first, 'dead-1', { osPermission: 'denied' });
    await preferences.addDeviceToken(first, 'live', { osPermission: 'granted' });
    await preferences.addDeviceToken(second, 'dead-2', { osPermission: 'granted' });

    await preferences.cleanupInvalidTokens(['dead-1', 'dead-2']);

    expect((await doc(first))?.['deviceTokens']).toEqual(['live']);
    expect((await states(first)).map(s => s['tokenHash'])).toEqual([hashToken('live')]);
    expect(await states(second)).toEqual([]);
  });

  it('moves the state with the token when another account registers it', async () => {
    const first = user();
    const second = user();
    await preferences.addDeviceToken(first, 'shared', { osPermission: 'granted' });

    await preferences.addDeviceToken(second, 'shared', { osPermission: 'denied' });

    expect(await states(first)).toEqual([]);
    expect((await states(second)).map(s => s['osPermission'])).toEqual(['denied']);
  });
});
