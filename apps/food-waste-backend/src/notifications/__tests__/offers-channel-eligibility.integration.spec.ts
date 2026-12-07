/**
 * The Android Offers channel decides who a favourite-back wave may tell
 * (CHANNEL-AWARENESS.md, open question 34). The app reports the channel over
 * POST /notifications/device-token; then the real wave planner plans and the
 * real engine dispatches, through `PushNotificationService` to a stubbed FCM.
 * A device whose Offers channel was reported `disabled` within
 * OFFERS_CHANNEL_STATE_MAX_AGE_MS is not sent to; a person with no other
 * device takes no place in the wave, and a send planned for them anyway ends
 * `skipped: channel_off` (never `os_denied`, whose meaning stays "every
 * device refused by its OS"). Order pushes never read the channel.
 *
 * Time: the report's check time is the database server's clock, so the
 * engine runs at the next Tunis noon after the real time (outside quiet
 * hours, and after the check, as in production).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/offers-channel-eligibility
 */
import { UserRole } from '@foodwaste/shared';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import { type Connection, Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  fcmError,
  oid,
} from '../../../test/helpers/notification-engine-harness';
import { assertFetchContract, assertResponseContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';
import { NotificationsController } from '../controllers/notifications.controller';
import { OFFERS_CHANNEL_STATE_MAX_AGE_MS } from '../engine/messages/favorite-back/favorite-back-recipient.check';
import { DEFAULT_ENGINE_SETTINGS } from '../engine/settings/engine-settings';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { NotificationService } from '../services/notification.service';

import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);
/** 12:00 in Tunis, the first one after the real time: every report of this run is before it. */
const nextTunisNoon = (): Date => {
  const local = DateTime.now().setZone(BUSINESS_TIMEZONE);
  const noon = local.set({ hour: 12, minute: 0, second: 0, millisecond: 0 });
  return (noon > local ? noon : noon.plus({ days: 1 })).toJSDate();
};

type Json = Record<string, unknown>;
/** One phone as the app reports it; android and granted unless said otherwise. */
type Device = {
  token: string;
  platform?: string;
  osPermission?: string;
  offersChannel?: string;
  /** Later reports of the same phone, in order (a re-enable, a report without a channel). */
  then?: Json[];
  /** Ages the stored check time to this many ms before the engine's now. */
  checkedAgo?: number;
};
type Expected =
  { status: 'sent'; to: string[] } | { status: 'skipped' | 'failed'; reason: string; to: [] };

const sentTo = (...to: string[]): Expected => ({ status: 'sent', to });
const skipped = (reason: string): Expected => ({ status: 'skipped', reason, to: [] });

describe('Android Offers channel and favourite-back eligibility (HTTP, real MongoDB)', () => {
  let h: EngineHarness;
  let app: INestApplication;
  let base: string;
  let routeConnection: Connection;
  let caller: Types.ObjectId;
  let NOW: Date;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: caller.toHexString(), email: 'caller@test.tn', role: UserRole.CONSUMER };
      return true;
    },
  };

  beforeAll(async () => {
    const dbName = `offers_channel_${Date.now()}`;
    h = await engineHarness(dbName);
    // The device-token route on the same database as the engine.
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), { dbName }),
        MongooseModule.forFeature([
          { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
        ]),
      ],
      controllers: [NotificationsController],
      providers: [
        NotificationPreferencesService,
        { provide: NotificationService, useValue: {} },
        { provide: EventBusService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    routeConnection = moduleRef.get<Connection>(getConnectionToken());
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await routeConnection.close();
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(async message => {
      await Promise.resolve();
      return `msg-${message.token}`;
    });
    NOW = nextTunisNoon();
  });

  const register = async (userId: string, body: Json): Promise<number> => {
    caller = oid(userId);
    const res = await fetch(`${base}/notifications/device-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assertResponseContract({
      method: 'POST',
      path: '/notifications/device-token',
      status: res.status,
      body: await res.json(),
    });
    return res.status;
  };

  /** A consumer who saved the offer (consent granted, no device yet), then reports `devices` over HTTP. */
  const person = async (offerId: string, devices: Device[], saver: Json = {}): Promise<string> => {
    const userId = await h.saver(offerId, NOW, { tokens: [], ...saver });
    for (const device of devices) {
      const first: Json = {
        deviceToken: device.token,
        platform: device.platform ?? 'android',
        osPermission: device.osPermission ?? 'granted',
        ...(device.offersChannel !== undefined ? { offersChannel: device.offersChannel } : {}),
      };
      for (const report of [first, ...(device.then ?? [])]) {
        const status = await register(userId, { deviceToken: device.token, ...report });
        expect(status).toBe(201);
      }
      if (device.checkedAgo !== undefined) {
        await h
          .col('notification_preferences')
          .updateOne(
            { userId: oid(userId) },
            { $set: { 'deviceState.$[d].offersChannelCheckedAt': plus(NOW, -device.checkedAgo) } },
            { arrayFilters: [{ 'd.offersChannel': { $exists: true } }] },
          );
      }
    }
    return userId;
  };

  /** An orderable offer with `bags` left, saved by nobody yet. */
  const offer = async (bags = 1) => {
    const s = await h.sendable(NOW, {
      offer: { totalQuantity: 5, soldQuantity: 5 - bags },
      favourite: null,
      preference: null,
    });
    return s.offerId;
  };
  const episode = async (offerId: string): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await h.col('offer_comebacks').insertOne({
      _id,
      offerId: oid(offerId),
      seq: 1,
      reason: 'stock',
      comebackAt: plus(NOW, -2 * MINUTE),
      status: 'open',
      wave: 0,
      nextWaveAt: NOW,
    });
    return _id;
  };
  const plannedUsers = async (episodeId: Types.ObjectId): Promise<string[]> => {
    const rows = await h.col('notification_sends').find({ episodeId }).sort({ _id: 1 }).toArray();
    return rows.map(row => (row['userId'] as Types.ObjectId).toHexString());
  };
  const tokensSent = (): string[] =>
    mockFcmSend.mock.calls.map(([message]) => message.token).sort();

  describe('one person: planned exactly when the dispatch would send, and only to eligible devices', () => {
    it.each<[string, Device[], Expected]>([
      [
        'Offers channel disabled',
        [{ token: 'tok-a', offersChannel: 'disabled' }],
        skipped('channel_off'),
      ],
      [
        'Offers channel enabled (Low and Min importance are reported enabled by the app)',
        [{ token: 'tok-a', offersChannel: 'enabled' }],
        sentTo('tok-a'),
      ],
      ['channel state unknown', [{ token: 'tok-a', offersChannel: 'unknown' }], sentTo('tok-a')],
      [
        'channels unsupported (Android below 8)',
        [{ token: 'tok-a', offersChannel: 'unsupported' }],
        sentTo('tok-a'),
      ],
      ['no channel state ever reported', [{ token: 'tok-a' }], sentTo('tok-a')],
      [
        'disabled, checked 31 days ago (stale: maybe re-enabled since)',
        [{ token: 'tok-a', offersChannel: 'disabled', checkedAgo: 31 * DAY }],
        sentTo('tok-a'),
      ],
      [
        'disabled, checked 29 days ago',
        [{ token: 'tok-a', offersChannel: 'disabled', checkedAgo: 29 * DAY }],
        skipped('channel_off'),
      ],
      [
        'disabled, checked exactly OFFERS_CHANNEL_STATE_MAX_AGE_MS ago',
        [
          {
            token: 'tok-a',
            offersChannel: 'disabled',
            checkedAgo: OFFERS_CHANNEL_STATE_MAX_AGE_MS,
          },
        ],
        skipped('channel_off'),
      ],
      [
        'disabled, checked one ms past OFFERS_CHANNEL_STATE_MAX_AGE_MS',
        [
          {
            token: 'tok-a',
            offersChannel: 'disabled',
            checkedAgo: OFFERS_CHANNEL_STATE_MAX_AGE_MS + 1,
          },
        ],
        sentTo('tok-a'),
      ],
      [
        'one phone disabled, one enabled',
        [
          { token: 'tok-a', offersChannel: 'disabled' },
          { token: 'tok-b', offersChannel: 'enabled' },
        ],
        sentTo('tok-b'),
      ],
      [
        'every phone disabled',
        [
          { token: 'tok-a', offersChannel: 'disabled' },
          { token: 'tok-b', offersChannel: 'disabled' },
        ],
        skipped('channel_off'),
      ],
      [
        'one phone refused by its OS, the other with Offers disabled',
        [
          { token: 'tok-a', osPermission: 'denied' },
          { token: 'tok-b', offersChannel: 'disabled' },
        ],
        skipped('channel_off'),
      ],
      [
        'every phone refused by its OS',
        [
          { token: 'tok-a', osPermission: 'denied' },
          { token: 'tok-b', osPermission: 'denied' },
        ],
        skipped('os_denied'),
      ],
      [
        'every phone refused by its OS, one of them with Offers disabled as well',
        [
          { token: 'tok-a', osPermission: 'denied', offersChannel: 'disabled' },
          { token: 'tok-b', osPermission: 'denied' },
        ],
        skipped('os_denied'),
      ],
      [
        'one phone refused by its OS, one with Offers enabled',
        [
          { token: 'tok-a', osPermission: 'denied' },
          { token: 'tok-b', offersChannel: 'enabled' },
        ],
        sentTo('tok-b'),
      ],
      [
        're-enabled: reported disabled, then enabled',
        [
          {
            token: 'tok-a',
            offersChannel: 'disabled',
            then: [{ platform: 'android', offersChannel: 'enabled' }],
          },
        ],
        sentTo('tok-a'),
      ],
      [
        'a later report without a channel state keeps disabled',
        [
          {
            token: 'tok-a',
            offersChannel: 'disabled',
            then: [{ platform: 'android', osPermission: 'granted' }],
          },
        ],
        skipped('channel_off'),
      ],
      [
        'an iPhone report carrying disabled (not stored)',
        [{ token: 'tok-a', platform: 'ios', offersChannel: 'disabled' }],
        sentTo('tok-a'),
      ],
    ])('%s', async (_label, devices, expected) => {
      const offerId = await offer();
      const userId = await person(offerId, devices);
      const episodeId = await episode(offerId);

      await h.waves.runDue(NOW);

      expect(await plannedUsers(episodeId)).toEqual(expected.status === 'sent' ? [userId] : []);
      const row = await h.col('notification_sends').findOne({ episodeId, userId: oid(userId) });
      let sendId = row?._id.toHexString();
      if (sendId === undefined) {
        // Planned anyway (a send planned before the report): what dispatch decides.
        const plan = await h.engine.plan(
          { type: 'favorite_back', userId, offerId, dueAt: NOW },
          NOW,
        );
        if (!plan.planned) {
          throw new Error(`The send key refused a plan: ${plan.reason}`);
        }
        sendId = plan.sendId;
      }
      const { to, ...outcome } = expected;
      await expect(h.engine.process(sendId, NOW)).resolves.toEqual(outcome);
      expect(tokensSent()).toEqual(to);
    });
  });

  describe('a retry: judged on the phones it would go to', () => {
    /** A full report of an allowed Android phone added between the attempts. */
    const added = { platform: 'android', osPermission: 'granted', offersChannel: 'enabled' };

    it.each<[string, string[], Record<string, Json | 'signed_out'>, Expected]>([
      [
        'the retried phone turned Offers off; a phone added since is allowed',
        ['tok-a'],
        { 'tok-a': { platform: 'android', offersChannel: 'disabled' }, 'tok-c': added },
        skipped('channel_off'),
      ],
      [
        'the retried phone is refused by its OS; a phone added since is allowed',
        ['tok-a'],
        { 'tok-a': { platform: 'android', osPermission: 'denied' }, 'tok-c': added },
        skipped('os_denied'),
      ],
      [
        'two retried phones, one refused by its OS, one with Offers off',
        ['tok-a', 'tok-b'],
        {
          'tok-a': { platform: 'android', osPermission: 'denied' },
          'tok-b': { platform: 'android', offersChannel: 'disabled' },
          'tok-c': added,
        },
        skipped('channel_off'),
      ],
      [
        'two retried phones, one with Offers off, the other still allowed',
        ['tok-a', 'tok-b'],
        { 'tok-a': { platform: 'android', offersChannel: 'disabled' }, 'tok-c': added },
        sentTo('tok-b'),
      ],
      [
        'the retried phone signed out; a phone added since is allowed',
        ['tok-a'],
        { 'tok-a': 'signed_out', 'tok-c': added },
        { status: 'failed', reason: 'no_device', to: [] },
      ],
    ])('%s', async (_label, phones, between, expected) => {
      const offerId = await offer();
      const userId = await person(
        offerId,
        phones.map(token => ({ token, offersChannel: 'enabled' })),
      );
      // Every phone answers "not now", so the send waits for a retry to them.
      mockFcmSend.mockImplementation(
        fcmAnswers(
          Object.fromEntries(
            phones.map(token => [token, fcmError('messaging/server-unavailable')]),
          ),
        ),
      );
      const plan = await h.engine.plan({ type: 'favorite_back', userId, offerId, dueAt: NOW }, NOW);
      if (!plan.planned) {
        throw new Error(`The send key refused a plan: ${plan.reason}`);
      }
      const retryAt = plus(NOW, MINUTE);
      await expect(h.engine.process(plan.sendId, NOW)).resolves.toEqual({
        status: 'retry_wait',
        at: retryAt,
      });

      for (const [token, report] of Object.entries(between)) {
        caller = oid(userId);
        const res = await fetch(`${base}/notifications/device-token`, {
          method: report === 'signed_out' ? 'DELETE' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ deviceToken: token, ...(report === 'signed_out' ? {} : report) }),
        });
        await assertFetchContract(
          report === 'signed_out' ? 'DELETE' : 'POST',
          '/notifications/device-token',
          res,
        );
        expect(res.ok).toBe(true);
      }
      mockFcmSend.mockClear();
      mockFcmSend.mockImplementation(fcmAnswers({}));

      const { to, ...outcome } = expected;
      await expect(h.engine.process(plan.sendId, retryAt)).resolves.toEqual(outcome);
      expect(tokensSent()).toEqual(to);
    });
  });

  describe('fairness', () => {
    it('people with Offers off take no place, and nobody holds two places in one episode', async () => {
      const offerId = await offer(1); // ceil(1 bag x peoplePerBag 3) = 3 places a wave
      const savedOn = (i: number) => ({ favourite: { addedAt: plus(NOW, (i - 30) * DAY) } });
      // The three earliest savers, first in fairness order, all have Offers off.
      const off: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        off.push(
          await person(offerId, [{ token: `off-${i}`, offersChannel: 'disabled' }], savedOn(i)),
        );
      }
      const on: string[] = [];
      for (let i = 3; i < 7; i += 1) {
        on.push(
          await person(offerId, [{ token: `on-${i}`, offersChannel: 'enabled' }], savedOn(i)),
        );
      }
      const episodeId = await episode(offerId);

      await expect(h.waves.runDue(NOW)).resolves.toMatchObject({ planned: 3 });
      const wave1 = await plannedUsers(episodeId);
      expect(wave1).toEqual(on.slice(0, 3));

      // The first person turns Offers back on before wave 2.
      const [first] = off;
      if (first === undefined) {
        throw new Error('no saver');
      }
      expect(
        await register(first, {
          deviceToken: 'off-0',
          platform: 'android',
          offersChannel: 'enabled',
        }),
      ).toBe(201);
      const wave2At = plus(NOW, DEFAULT_ENGINE_SETTINGS.waveIntervalMinutes * MINUTE);
      await expect(h.waves.runDue(wave2At)).resolves.toMatchObject({ planned: 2 });

      const all = await plannedUsers(episodeId);
      expect(all.slice(3).sort()).toEqual([first, on[3]].sort());
      expect(new Set(all).size).toBe(all.length);
      expect(all).not.toContain(off[1]);
      expect(all).not.toContain(off[2]);
    });
  });

  describe('order notifications', () => {
    it('a person with Offers off on every phone still gets an order push on that phone', async () => {
      const offerId = await offer();
      const userId = await person(offerId, [{ token: 'tok-a', offersChannel: 'disabled' }]);

      const result = await h.push.send(
        { title: 'Your order is ready', body: 'Pick it up' },
        {
          userId,
        },
      );

      expect(result).toMatchObject({ success: true });
      expect(tokensSent()).toEqual(['tok-a']);
    });
  });
});
