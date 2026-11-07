/**
 * The favourite-back consent over HTTP, on a real replica set: what the app
 * reads before showing the first-save sheet, and what each answer stores.
 *
 * Real: NotificationConsentController, NotificationConsentService,
 * NotificationPreferencesService, the validation pipe, the exception filter
 * and the response envelope. Stand-ins: the sign-in (a fixed caller) and the
 * feature flag (ConfigService).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/consent-routes
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, Types } from 'mongoose';

import { assertResponseContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CONSENT_HISTORY_MAX } from '../../common/constants/document-limits.constant';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { CONSENT_SNOOZE_MS } from '../consent/favorite-back-consent';
import { NotificationConsentController } from '../controllers/notification-consent.controller';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationConsentService } from '../services/notification-consent.service';
import { NotificationPreferencesService } from '../services/notification-preferences.service';

const MONGO_URI = requireMongoTestUri();
type Json = Record<string, unknown>;

describe('favourite-back consent routes (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let caller: Types.ObjectId;
  let flag: string | undefined;
  let role: UserRole;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: caller.toHexString(), email: 'caller@test.tn', role };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(MONGO_URI, { dbName: `consent_routes_${Date.now()}` }),
        MongooseModule.forFeature([
          { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
        ]),
      ],
      controllers: [NotificationConsentController],
      providers: [
        NotificationConsentService,
        NotificationPreferencesService,
        { provide: EventBusService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, fallback?: unknown) =>
              key === 'FEATURE_FAVORITE_BACK' ? (flag ?? fallback) : fallback,
          },
        },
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
    connection = moduleRef.get<Connection>(getConnectionToken());
    // The unique userId index decides the first-answer race below.
    await connection.model(NotificationPreference.name).init();
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  const prefs = () => connection.collection('notification_preferences');

  beforeEach(async () => {
    caller = new Types.ObjectId();
    flag = 'true';
    role = UserRole.CONSUMER;
    await prefs().deleteMany({});
  });

  const call = async (method: 'GET' | 'PUT', path: string, body?: unknown, lang = 'en') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'accept-language': lang },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as Json;
    assertResponseContract({ method, path, status: res.status, body: json });
    return { status: res.status, json };
  };
  const decide = async (body: Json) => {
    const reply = await call('PUT', '/notifications/consents/favorite-back', body);
    return reply;
  };
  const view = async () => (await call('GET', '/notifications/consents')).json['data'];
  const stored = async () => {
    const doc = await prefs().findOne({ userId: caller });
    return doc;
  };
  const storedConsent = async () =>
    ((await stored())?.['consents'] as Json | undefined)?.['favoriteBack'] as Json | undefined;

  describe('GET /notifications/consents', () => {
    it('answers "unknown, may ask" for a user with no document, and creates none', async () => {
      const reply = await call('GET', '/notifications/consents');

      expect(reply.status).toBe(200);
      expect(reply.json['data']).toEqual({
        favoriteBack: { status: 'unknown', promptEligible: true },
      });
      expect(await prefs().countDocuments({})).toBe(0);
    });

    it.each([undefined, 'false', 'TRUE', '1'])(
      'never invites while FEATURE_FAVORITE_BACK is %j',
      async value => {
        flag = value;

        expect(await view()).toEqual({
          favoriteBack: { status: 'unknown', promptEligible: false },
        });
      },
    );

    it.each([UserRole.MERCHANT, UserRole.ADMIN, UserRole.MODERATOR])(
      'never invites the %s role: only customers are sent these',
      async who => {
        role = who;

        expect(await view()).toEqual({
          favoriteBack: { status: 'unknown', promptEligible: false },
        });
      },
    );

    it('reads the old offers switch, turned off, as a refusal', async () => {
      await prefs().insertOne({ userId: caller, channels: { offers: { push: false } } });

      expect(await view()).toEqual({ favoriteBack: { status: 'revoked', promptEligible: false } });
    });

    // One rule with the engine (masterPushOn): it sends nothing unless the
    // master push switch is stored on, so a "yes" otherwise would promise a
    // push that never comes. Only no document at all may be asked: the first
    // write (ensurePreferences) creates it with push on. A stored document with
    // no switch keeps none, as that write leaves an existing document alone.
    it.each<[string, Json, boolean]>([
      ['off: never invites', { globalPushEnabled: false }, false],
      ['on: invites', { globalPushEnabled: true }, true],
      ['missing on a stored document: never invites', {}, false],
      ['null on a stored document: never invites', { globalPushEnabled: null }, false],
    ])('master push switch %s', async (_case, master, eligible) => {
      await prefs().insertOne({ userId: caller, channels: { offers: { push: true } }, ...master });

      expect(await view()).toEqual({
        favoriteBack: { status: 'unknown', promptEligible: eligible },
      });
    });
  });

  describe('PUT /notifications/consents/favorite-back', () => {
    it('"yes" on the sheet grants, turns the offers category on and keeps the evidence', async () => {
      const reply = await decide({
        decision: 'granted',
        source: 'first_save_sheet',
        textVersion: 'sheet-v1',
      });

      expect(reply.status).toBe(200);
      expect(reply.json['data']).toEqual({
        favoriteBack: { status: 'granted', promptEligible: false },
      });
      const doc = await stored();
      expect(doc?.['consents']).toEqual({
        favoriteBack: {
          status: 'granted',
          source: 'first_save_sheet',
          textVersion: 'sheet-v1',
          updatedAt: expect.any(Date),
        },
      });
      expect(doc?.['channels']).toMatchObject({ offers: { push: true } });
      expect(doc?.['consentHistory']).toEqual([
        {
          consent: 'favoriteBack',
          decision: 'granted',
          source: 'first_save_sheet',
          textVersion: 'sheet-v1',
          at: expect.any(Date),
        },
      ]);
    });

    it('the Settings switch off revokes and turns the offers category off, in one write', async () => {
      await decide({ decision: 'granted', source: 'settings', textVersion: 'settings-v1' });

      const reply = await decide({
        decision: 'revoked',
        source: 'settings',
        textVersion: 'settings-v1',
      });

      expect(reply.json['data']).toEqual({
        favoriteBack: { status: 'revoked', promptEligible: false },
      });
      const doc = await stored();
      expect(await storedConsent()).toMatchObject({ status: 'revoked', source: 'settings' });
      expect(doc?.['channels']).toMatchObject({ offers: { push: false } });
      expect((doc?.['consentHistory'] as unknown[]).length).toBe(2);
    });

    it('"not now" keeps the answer open and holds the sheet back for 30 days', async () => {
      const before = Date.now();

      const reply = await decide({
        decision: 'not_now',
        source: 'first_save_sheet',
        textVersion: 'sheet-v1',
      });

      expect(reply.json['data']).toEqual({
        favoriteBack: { status: 'unknown', promptEligible: false },
      });
      const consent = await storedConsent();
      expect(consent?.['status']).toBe('unknown');
      const until = (consent?.['snoozedUntil'] as Date).getTime();
      expect(until).toBeGreaterThanOrEqual(before + CONSENT_SNOOZE_MS);
      expect(until).toBeLessThanOrEqual(Date.now() + CONSENT_SNOOZE_MS);
    });

    it('a second "not now", once the first snooze is over, holds the sheet back again', async () => {
      const ended = new Date(Date.now() - 1000);
      await prefs().insertOne({
        userId: caller,
        globalPushEnabled: true,
        channels: { offers: { push: true } },
        consents: { favoriteBack: { status: 'unknown', snoozedUntil: ended } },
        consentHistory: [],
      });
      expect(await view()).toEqual({ favoriteBack: { status: 'unknown', promptEligible: true } });
      const before = Date.now();

      await decide({ decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-v2' });

      expect(await view()).toEqual({ favoriteBack: { status: 'unknown', promptEligible: false } });
      const consent = await storedConsent();
      expect((consent?.['snoozedUntil'] as Date).getTime()).toBeGreaterThanOrEqual(
        before + CONSENT_SNOOZE_MS,
      );
      expect(consent?.['textVersion']).toBe('sheet-v2');
      expect(((await stored())?.['consentHistory'] as unknown[]).length).toBe(1);
    });

    it.each([
      ['null', null],
      ['a status it does not know', { status: 'maybe', snoozedUntil: new Date(0) }],
      ['not an object', 'granted'],
    ])(
      '"not now" on a stored consent that is %s (read as unknown) holds the sheet back',
      async (_label, favoriteBack) => {
        await prefs().insertOne({
          userId: caller,
          globalPushEnabled: true,
          channels: { offers: { push: true } },
          consents: { favoriteBack },
        });
        expect(await view()).toEqual({ favoriteBack: { status: 'unknown', promptEligible: true } });

        await decide({ decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-v1' });

        expect(await view()).toEqual({
          favoriteBack: { status: 'unknown', promptEligible: false },
        });
        expect(await storedConsent()).toMatchObject({ status: 'unknown' });
      },
    );

    it('"not now" on a stored consent that is null, with the old switch off, leaves the refusal standing', async () => {
      await prefs().insertOne({
        userId: caller,
        channels: { offers: { push: false } },
        consents: { favoriteBack: null },
      });

      await decide({ decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-v1' });

      expect(await view()).toEqual({ favoriteBack: { status: 'revoked', promptEligible: false } });
      expect(await storedConsent()).toBeNull();
    });

    it.each([UserRole.MERCHANT, UserRole.ADMIN, UserRole.MODERATOR])(
      'refuses an answer from the %s role, translated, and stores nothing',
      async who => {
        role = who;

        const reply = await call(
          'PUT',
          '/notifications/consents/favorite-back',
          { decision: 'granted', source: 'settings', textVersion: 'settings-v1' },
          'fr',
        );

        expect(reply.status).toBe(403);
        expect(reply.json['code']).toBe('NOTIFICATION_CONSENT_CONSUMERS_ONLY');
        expect(reply.json['message']).toBe(
          'Seuls les comptes clients reçoivent ces notifications.',
        );
        expect(await prefs().countDocuments({})).toBe(0);
      },
    );

    it('"not now" never undoes an answer already given', async () => {
      await decide({ decision: 'granted', source: 'first_save_sheet', textVersion: 'sheet-v1' });

      await decide({ decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-v1' });

      const doc = await stored();
      expect(await storedConsent()).toEqual({
        status: 'granted',
        source: 'first_save_sheet',
        textVersion: 'sheet-v1',
        updatedAt: expect.any(Date),
      });
      expect((doc?.['consentHistory'] as unknown[]).length).toBe(1);
    });

    it('"not now" leaves the old switch\'s refusal standing', async () => {
      await prefs().insertOne({ userId: caller, channels: { offers: { push: false } } });

      await decide({ decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-v1' });

      expect(await view()).toEqual({ favoriteBack: { status: 'revoked', promptEligible: false } });
      expect((await stored())?.['consents']).toBeUndefined();
    });

    it('a "yes" after the old switch was off grants and turns the category back on', async () => {
      await prefs().insertOne({ userId: caller, channels: { offers: { push: false } } });

      await decide({ decision: 'granted', source: 'settings', textVersion: 'settings-v1' });

      expect(await view()).toEqual({ favoriteBack: { status: 'granted', promptEligible: false } });
      expect((await stored())?.['channels']).toMatchObject({ offers: { push: true } });
    });

    it('two first answers at once leave one document holding both decisions', async () => {
      const replies = await Promise.all([
        decide({ decision: 'granted', source: 'first_save_sheet', textVersion: 'sheet-v1' }),
        decide({ decision: 'revoked', source: 'settings', textVersion: 'settings-v1' }),
      ]);

      expect(replies.map(reply => reply.status)).toEqual([200, 200]);
      expect(await prefs().countDocuments({})).toBe(1);
      expect(((await stored())?.['consentHistory'] as unknown[]).length).toBe(2);
    });

    it(`keeps only the ${CONSENT_HISTORY_MAX} most recent decisions`, async () => {
      for (let i = 0; i < CONSENT_HISTORY_MAX + 5; i++) {
        await decide({
          decision: i % 2 === 0 ? 'granted' : 'revoked',
          source: 'settings',
          textVersion: `settings-v${i}`,
        });
      }

      const history = (await stored())?.['consentHistory'] as Json[];
      expect(history).toHaveLength(CONSENT_HISTORY_MAX);
      expect(history[history.length - 1]?.['textVersion']).toBe(
        `settings-v${CONSENT_HISTORY_MAX + 4}`,
      );
    });

    it.each([
      [{ decision: 'maybe', source: 'settings', textVersion: 'v1' }, 'decision', 'VALIDATION_ENUM'],
      [
        { decision: 'granted', source: 'legacy_off', textVersion: 'v1' },
        'source',
        'VALIDATION_ENUM',
      ],
      [
        { decision: 'granted', source: 'settings', textVersion: '<b>v1</b>' },
        'textVersion',
        'VALIDATION_FORMAT',
      ],
      [
        { decision: 'granted', source: 'settings', textVersion: 'v1', status: 'granted' },
        'status',
        'VALIDATION_NOT_ALLOWED',
      ],
    ])('refuses %j (%s: %s) and stores nothing', async (body, field, code) => {
      const reply = await decide(body);

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VALIDATION_FAILED');
      expect(reply.json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code })]),
      );
      expect(await prefs().countDocuments({})).toBe(0);
    });
  });
});
