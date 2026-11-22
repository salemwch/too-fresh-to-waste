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
import { NotificationChannel } from '../types/notification.types';

const NOW = new Date('2026-10-30T10:00:00.000Z');
const oid = (id: string) => new Types.ObjectId(id);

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
  /**
   * Holds every read of the document until `calls` updates have read it: two
   * updates at once both see the switch on before either writes.
   */
  const bothReadFirst = (calls: number) => {
    const read = preferences.ensurePreferences.bind(preferences);
    let waiting = 0;
    let release: () => void = () => undefined;
    const allRead = new Promise<void>(resolve => {
      release = resolve;
    });
    return jest.spyOn(preferences, 'ensurePreferences').mockImplementation(async id => {
      const doc = await read(id);
      waiting += 1;
      if (waiting === calls) {
        release();
      }
      await allRead;
      return doc;
    });
  };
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

    it('two updates turning it off at once: one notification.push.disabled', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);
      const spy = bothReadFirst(2);

      try {
        await Promise.all([
          preferences.updatePreferences(userId, { globalPushEnabled: false }),
          preferences.updatePreferences(userId, { globalPushEnabled: false }),
        ]);
      } finally {
        spy.mockRestore();
      }

      expect(emitted.map(([name]) => name)).toEqual([PUSH_DISABLED_EVENT]);
    });

    it('an update that fails to write changes nothing and announces nothing', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);

      await expect(
        preferences.updatePreferences(userId, {
          globalPushEnabled: false,
          channels: { offers: { push: 'not-a-switch', email: false, sms: false } },
        } as never),
      ).rejects.toThrow();

      expect(emitted).toEqual([]);
      expect((await model.findOne({ userId: oid(userId) }).lean())?.globalPushEnabled).toBe(true);
    });
  });

  // Owner ruling 2026-10-31 (b): the offers channel's push going off is an
  // opt-out, like the master switch (counted as optOutPushDisabled).
  describe('the offers channel', () => {
    const OFFERS_OFF = { offers: { push: false, email: false, sms: false } };
    const offersPush = async (userId: string): Promise<unknown> => {
      const doc = await model.findOne({ userId: oid(userId) }).lean();
      return (doc?.channels as unknown as Record<string, { push?: unknown }>)['offers']?.push;
    };

    it('on to off through the preferences update: one notification.push.disabled', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);

      await preferences.updatePreferences(userId, { channels: OFFERS_OFF });

      expect(await offersPush(userId)).toBe(false);
      expect(emitted).toEqual([
        [PUSH_DISABLED_EVENT, { userId, at: expect.any(Date) as unknown as Date }],
      ]);
    });

    it('off over a stored entry that is not an object (replaced whole): one notification.push.disabled', async () => {
      const userId = user();
      await model.collection.insertOne({ userId: oid(userId), channels: { offers: null } });

      await preferences.updatePreferences(userId, { channels: { offers: { push: false } } });

      expect(await offersPush(userId)).toBe(false);
      expect(emitted).toHaveLength(1);
    });

    it('on to off through disableChannel: one notification.push.disabled', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);

      await preferences.disableChannel(userId, NotificationChannel.OFFERS, { push: true });

      expect(await offersPush(userId)).toBe(false);
      expect(emitted.map(([name]) => name)).toEqual([PUSH_DISABLED_EVENT]);
    });

    it('the master switch and the offers channel off in one update: one event', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);

      await preferences.updatePreferences(userId, {
        globalPushEnabled: false,
        channels: OFFERS_OFF,
      });

      expect(emitted.map(([name]) => name)).toEqual([PUSH_DISABLED_EVENT]);
    });

    it('already off, another channel off, the email of offers off, or offers on: nothing', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);
      await preferences.updatePreferences(userId, { channels: OFFERS_OFF });
      emitted.length = 0;

      await preferences.updatePreferences(userId, { channels: OFFERS_OFF });
      await preferences.disableChannel(userId, NotificationChannel.OFFERS, { push: true });
      await preferences.updatePreferences(userId, {
        channels: { marketing: { push: false, email: false, sms: false } },
      });
      await preferences.updatePreferences(userId, {
        channels: { offers: { push: true, email: true, sms: false } },
      });
      await preferences.disableChannel(userId, NotificationChannel.OFFERS, { email: true });

      expect(emitted).toEqual([]);
    });

    it('two turning it off at once: one event', async () => {
      const userId = user();
      await preferences.ensurePreferences(userId);
      const spy = bothReadFirst(2);

      try {
        await Promise.all([
          preferences.updatePreferences(userId, { channels: OFFERS_OFF }),
          preferences.disableChannel(userId, NotificationChannel.OFFERS, { push: true }),
        ]);
      } finally {
        spy.mockRestore();
      }

      expect(emitted.map(([name]) => name)).toEqual([PUSH_DISABLED_EVENT]);
    });

    it('a consent revoke turns the offers push off as a consent revoke only', async () => {
      const userId = user();
      await decide(userId, 'granted');

      await decide(userId, 'revoked');

      expect(emitted.map(([name]) => name)).toEqual([CONSENT_REVOKED_EVENT]);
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
