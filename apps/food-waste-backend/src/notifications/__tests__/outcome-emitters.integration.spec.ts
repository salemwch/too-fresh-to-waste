/**
 * The opt-out events (plan 1C, Task 3), each emitted on a transition only:
 * consent granted to revoked, the master push switch true to false, a
 * device's OS permission granted to denied. Real: NotificationConsentService,
 * NotificationPreferencesService and their collection on a replica set.
 * Stand-ins: the event bus (a recorder) and the feature flag.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/outcome-emitters
 */
import { UserRole } from '@foodwaste/shared';
import type { ConfigService } from '@nestjs/config';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import {
  CONSENT_REVOKED_EVENT,
  OS_DENIED_EVENT,
  PUSH_DISABLED_EVENT,
} from '../outcomes/outcome-events';
import {
  NotificationPreference,
  type NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationConsentService } from '../services/notification-consent.service';
import { NotificationPreferencesService } from '../services/notification-preferences.service';

const NOW = new Date('2026-10-30T10:00:00.000Z');

describe('opt-out events, on a transition only (real MongoDB)', () => {
  let connection: Connection;
  let model: Model<NotificationPreferenceDocument>;
  let preferences: NotificationPreferencesService;
  let consents: NotificationConsentService;
  const emitted: Array<[string, Record<string, unknown>]> = [];
  const bus = {
    emit: jest.fn(async (name: string, payload: Record<string, unknown>) => {
      await Promise.resolve();
      emitted.push([name, payload]);
    }),
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `outcome_emitters_${Date.now()}`,
    });
    await connection.asPromise();
    model = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreferenceDocument>;
    await model.init();
    preferences = new NotificationPreferencesService(model, bus as unknown as EventBusService);
    Object.assign(preferences, {
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    consents = new NotificationConsentService(
      model,
      preferences,
      { get: (_key: string, fallback?: unknown) => fallback } as unknown as ConfigService,
      bus as unknown as EventBusService,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    emitted.length = 0;
    await model.collection.deleteMany({});
  });

  const user = () => new Types.ObjectId().toHexString();
  const decide = async (userId: string, decision: 'granted' | 'revoked' | 'not_now') => {
    await consents.decideFavoriteBack(
      userId,
      UserRole.CONSUMER,
      { decision, source: 'settings', textVersion: 'settings-v1' },
      NOW,
    );
  };

  describe('consent', () => {
    it('granted then revoked: one notification.consent.revoked, with the person and the time', async () => {
      const userId = user();
      await decide(userId, 'granted');

      await decide(userId, 'revoked');

      expect(emitted).toEqual([[CONSENT_REVOKED_EVENT, { userId, at: NOW }]]);
    });

    it.each([
      ['never answered', [] as const],
      ['already revoked', ['granted', 'revoked'] as const],
      ['"not now"', ['not_now'] as const],
    ])('%s, then revoked: nothing more is emitted', async (_label, before) => {
      const userId = user();
      for (const decision of before) {
        await decide(userId, decision);
      }
      emitted.length = 0;

      await decide(userId, 'revoked');

      expect(emitted).toEqual([]);
    });

    it('granted again, or "not now" after a yes: nothing', async () => {
      const userId = user();
      await decide(userId, 'granted');

      await decide(userId, 'granted');
      await decide(userId, 'not_now');

      expect(emitted).toEqual([]);
    });
  });

  describe('the master push switch', () => {
    it('true to false: one notification.push.disabled', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);

      await preferences.updatePreferences(userId, { globalPushEnabled: false });

      expect(emitted).toEqual([
        [PUSH_DISABLED_EVENT, { userId, at: expect.any(Date) as unknown as Date }],
      ]);
    });

    it('false to false, true to true and an update without it: nothing', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);
      await preferences.updatePreferences(userId, { globalPushEnabled: true });
      await preferences.updatePreferences(userId, { language: 'fr' });
      await preferences.updatePreferences(userId, { globalPushEnabled: false });
      emitted.length = 0;

      await preferences.updatePreferences(userId, { globalPushEnabled: false });

      expect(emitted).toEqual([]);
    });
  });

  describe("a device's OS permission", () => {
    it('granted to denied: one notification.device.os_denied', async () => {
      const userId = user();
      await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'granted' });

      await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'denied' });

      expect(emitted).toEqual([
        [OS_DENIED_EVENT, { userId, at: expect.any(Date) as unknown as Date }],
      ]);
    });

    it.each([
      ['a new device that reports denied', [] as const],
      ['unknown before', [undefined] as const],
      ['already denied', ['granted', 'denied'] as const],
    ])('%s: nothing', async (_label, before) => {
      const userId = user();
      for (const osPermission of before) {
        await preferences.addDeviceToken(
          userId,
          'tok-a',
          osPermission === undefined ? {} : { osPermission },
        );
      }
      emitted.length = 0;

      await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'denied' });

      expect(emitted).toEqual([]);
    });

    it("another device's grant does not make this one's denial a transition", async () => {
      const userId = user();
      await preferences.addDeviceToken(userId, 'tok-b', { osPermission: 'granted' });

      await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'denied' });

      expect(emitted).toEqual([]);
    });

    it('a report that keeps granted, or says nothing: nothing', async () => {
      const userId = user();
      await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'granted' });

      await preferences.addDeviceToken(userId, 'tok-a', { osPermission: 'granted' });
      await preferences.addDeviceToken(userId, 'tok-a');

      expect(emitted).toEqual([]);
    });
  });
});
