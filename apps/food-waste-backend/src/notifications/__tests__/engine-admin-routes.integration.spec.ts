/**
 * The engine's admin routes over HTTP on a real replica set: versions,
 * conflicts, clamps, rollback, the wording with its translated refusals, and
 * the previews. Real: the controller, EngineSettingsService, the facts loader,
 * AdminOnlyGuard, the pipe, the filter and the envelope. Stand-ins: the
 * sign-in (a fixed caller whose role each case sets), the feature flag
 * (ConfigService) and Sentry.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/engine-admin-routes
 */
import { EstablishmentStatus, OfferStatus, UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection, Types } from 'mongoose';

import { assertResponseContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SentryService } from '../../common/services/sentry.service';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { Offer, OfferSchema } from '../../offers/schemas/offer.schema';
import { NotificationEngineAdminController } from '../controllers/notification-engine-admin.controller';
import { FavoriteBackFactsLoader } from '../engine/messages/favorite-back/favorite-back-facts.loader';
import { DEFAULT_ENGINE_SETTINGS } from '../engine/settings/engine-settings';
import { EngineSettingsService } from '../engine/settings/engine-settings.service';
import { NotificationStatsService } from '../outcomes/notification-stats.service';
import {
  NotificationEngineSettings,
  NotificationEngineSettingsSchema,
} from '../schemas/notification-engine-settings.schema';
import { NotificationStat, NotificationStatSchema } from '../schemas/notification-stat.schema';

const MONGO_URI = requireMongoTestUri();
type Json = Record<string, unknown>;
const BASE = '/admin/notifications/engine';

describe('engine admin routes (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let role: UserRole;
  let service: EngineSettingsService;
  let flag: string | undefined;
  const adminId = new Types.ObjectId();
  const sentry = { captureMessage: jest.fn(), captureException: jest.fn() };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: adminId.toHexString(), email: 'admin@test.tn', role };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(MONGO_URI, { dbName: `engine_admin_${Date.now()}` }),
        MongooseModule.forFeature([
          { name: NotificationEngineSettings.name, schema: NotificationEngineSettingsSchema },
          { name: Offer.name, schema: OfferSchema },
          { name: Establishment.name, schema: EstablishmentSchema },
          { name: NotificationStat.name, schema: NotificationStatSchema },
        ]),
      ],
      controllers: [NotificationEngineAdminController],
      providers: [
        EngineSettingsService,
        FavoriteBackFactsLoader,
        NotificationStatsService,
        { provide: SentryService, useValue: sentry },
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
    service = moduleRef.get(EngineSettingsService);
    // The unique version index decides the save race below.
    await connection.model(NotificationEngineSettings.name).init();
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  const rows = () => connection.collection('notification_engine_settings');

  beforeEach(async () => {
    role = UserRole.ADMIN;
    flag = 'true';
    sentry.captureMessage.mockClear();
    sentry.captureException.mockClear();
    await rows().deleteMany({});
  });

  const call = async (
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: unknown,
    lang = 'en',
  ) => {
    const res = await fetch(`${base}${BASE}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'accept-language': lang },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as Json;
    assertResponseContract({ method, path: `${BASE}${path}`, status: res.status, body: json });
    return { status: res.status, json };
  };
  const data = (reply: { json: Json }) => reply.json['data'] as Json;
  const saveSettings = async (baseVersion: number, settings: Json = {}, reason = 'test') => {
    const reply = await call('PUT', '/settings', {
      baseVersion,
      reason,
      settings: { ...DEFAULT_ENGINE_SETTINGS, ...settings },
    });
    return reply;
  };
  const everyLocale = (local: Json) => ({ en: local, fr: local, ar: local });

  describe('who may call', () => {
    it.each([UserRole.MODERATOR, UserRole.MERCHANT, UserRole.CONSUMER])(
      'refuses a %s',
      async who => {
        role = who;

        const reply = await call('GET', '/settings');
        const stats = await call('GET', '/stats?from=2026-10-01&to=2026-10-02');

        expect(reply.status).toBe(403);
        expect(reply.json['code']).toBe('ADMIN_REQUIRED');
        expect(stats.status).toBe(403);
        expect(stats.json['code']).toBe('ADMIN_REQUIRED');
      },
    );
  });

  describe('settings', () => {
    it('answers the code defaults as version 0 before any save', async () => {
      const reply = await call('GET', '/settings');

      expect(reply.status).toBe(200);
      expect(data(reply)).toMatchObject({ version: 0, settings: DEFAULT_ENGINE_SETTINGS });
    });

    it('each save is a new version, with who saved it and why', async () => {
      const first = await saveSettings(0, { maxWaves: 2 });
      const second = await saveSettings(1, { maxWaves: 3 });

      expect(first.status).toBe(200);
      expect(data(first)).toMatchObject({
        version: 1,
        createdBy: adminId.toHexString(),
        reason: 'test',
      });
      expect(data(second)).toMatchObject({ version: 2, settings: { maxWaves: 3 } });
      expect(await rows().countDocuments({})).toBe(2);
    });

    it('saves the price-reduced switch, and keeps it when an older page leaves it out', async () => {
      const off = await saveSettings(0, {
        types: { favorite_back: { enabled: true }, price_reduced: { enabled: false } },
      });
      const older = await saveSettings(1, { types: { favorite_back: { enabled: false } } });
      const on = await saveSettings(2, {
        types: { favorite_back: { enabled: false }, price_reduced: { enabled: true } },
      });

      expect(data(off)).toMatchObject({
        settings: {
          types: { favorite_back: { enabled: true }, price_reduced: { enabled: false } },
        },
      });
      expect(data(older)).toMatchObject({
        settings: {
          types: { favorite_back: { enabled: false }, price_reduced: { enabled: false } },
        },
      });
      expect(data(on)).toMatchObject({
        settings: {
          types: { favorite_back: { enabled: false }, price_reduced: { enabled: true } },
        },
      });
    });

    it.each([
      ['not an object', true],
      ['an enabled flag that is not a boolean', { enabled: 'no' }],
    ])('refuses a price-reduced switch that is %s, and writes nothing', async (_label, entry) => {
      const reply = await saveSettings(0, {
        types: { favorite_back: { enabled: true }, price_reduced: entry },
      });

      expect(reply.status).toBe(400);
      expect(await rows().countDocuments({})).toBe(0);
    });

    it('a save on a stale version is a conflict and writes nothing', async () => {
      await saveSettings(0);

      const reply = await saveSettings(0, { maxWaves: 1 });

      expect(reply.status).toBe(409);
      expect(reply.json['code']).toBe('CONFLICT');
      expect(await rows().countDocuments({})).toBe(1);
    });

    it('two saves on the same version at once: one row, the other is told to refresh', async () => {
      // The loser meets the baseVersion check or the unique index, whichever the
      // timing gives; the next case pins the index path on its own.
      const replies = await Promise.all([
        saveSettings(0, { maxWaves: 1 }),
        saveSettings(0, { maxWaves: 2 }),
      ]);

      expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
      expect(await rows().countDocuments({})).toBe(1);
    });

    it('a save that read the latest version before another landed meets the unique index: 409, not 500', async () => {
      await saveSettings(0, { maxWaves: 1 });
      // This save reads "nothing saved yet", as it would have just before the
      // first save's insert, so it passes the baseVersion check and its insert
      // of version 1 is the duplicate key.
      const stale = jest
        .spyOn(service as unknown as { latest(): Promise<unknown> }, 'latest')
        .mockResolvedValueOnce(null);

      const reply = await saveSettings(0, { maxWaves: 2 });

      expect(stale).toHaveBeenCalledTimes(1);
      expect(reply.status).toBe(409);
      expect(reply.json['code']).toBe('CONFLICT');
      expect(await rows().countDocuments({})).toBe(1);
      stale.mockRestore();
    });

    it.each([
      [{ maxWaves: 6 }, 'settings.maxWaves', 'VALIDATION_MAX'],
      [{ scarcityMaxLeft: 0 }, 'settings.scarcityMaxLeft', 'VALIDATION_MIN'],
      [{ peoplePerBag: 2.5 }, 'settings.peoplePerBag', 'VALIDATION_INTEGER'],
      [
        { quietHours: { start: '19:00', end: '08:00' } },
        'settings.quietHours',
        'NOTIFICATION_QUIET_HOURS_INVALID',
      ],
      [
        { quietHours: { start: '23:30', end: '06:00' } },
        'settings.quietHours',
        'NOTIFICATION_QUIET_HOURS_TOO_SHORT',
      ],
      [{ consentRequired: false }, 'settings.consentRequired', 'VALIDATION_NOT_ALLOWED'],
      // The A/B settings are not in 1B: a client that still sends them is refused.
      [{ holdoutPercent: 10 }, 'settings.holdoutPercent', 'VALIDATION_NOT_ALLOWED'],
      [
        { quietHours: { start: '22:00', end: '08:00', extra: 1 } },
        'settings.quietHours.extra',
        'VALIDATION_NOT_ALLOWED',
      ],
    ])('refuses %j (%s: %s) and writes nothing', async (settings, field, code) => {
      const reply = await saveSettings(0, settings);

      expect(reply.status).toBe(400);
      expect(reply.json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code })]),
      );
      expect(await rows().countDocuments({})).toBe(0);
    });

    it.each([
      ['settings', (body: Json) => ({ ...body, settings: undefined }), 'settings'],
      [
        'settings.types',
        (body: Json) => ({
          ...body,
          settings: { ...(body['settings'] as Json), types: undefined },
        }),
        'settings.types',
      ],
      [
        'settings.quietHours',
        (body: Json) => ({
          ...body,
          settings: { ...(body['settings'] as Json), quietHours: undefined },
        }),
        'settings.quietHours',
      ],
      [
        'settings.types.favorite_back',
        (body: Json) => ({ ...body, settings: { ...(body['settings'] as Json), types: {} } }),
        'settings.types.favorite_back',
      ],
    ])('a body without %s is a 400 field error, not a 500', async (_missing, strip, field) => {
      const body = strip({ baseVersion: 0, reason: 'x', settings: { ...DEFAULT_ENGINE_SETTINGS } });

      const reply = await call('PUT', '/settings', body);

      expect(reply.status).toBe(400);
      expect(reply.json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code: 'VALIDATION_REQUIRED' })]),
      );
      expect(await rows().countDocuments({})).toBe(0);
    });

    it('a store that cannot be read is an error in the caller\'s language, not "version 0, defaults"', async () => {
      const down = jest
        .spyOn(service as unknown as { latest(): Promise<unknown> }, 'latest')
        .mockRejectedValue(new Error('store down'));

      const settings = await call('GET', '/settings', undefined, 'fr');
      const copy = await call('GET', '/copy/favorite-back');

      down.mockRestore();
      expect(settings.status).toBe(503);
      expect(settings.json['code']).toBe('NOTIFICATION_SETTINGS_UNAVAILABLE');
      expect(settings.json['message']).toBe(
        'Les réglages des notifications sont momentanément illisibles. Réessayez dans un instant.',
      );
      expect(copy.status).toBe(503);
      expect(copy.json['code']).toBe('NOTIFICATION_SETTINGS_UNAVAILABLE');
    });

    it.each([
      [
        'PUT /settings',
        'PUT' as const,
        '/settings',
        { baseVersion: 0, reason: 'x', settings: { ...DEFAULT_ENGINE_SETTINGS } },
      ],
      [
        'PUT /copy/favorite-back',
        'PUT' as const,
        '/copy/favorite-back',
        { baseVersion: 0, reason: 'x', copy: {} },
      ],
      ['POST /rollback/1', 'POST' as const, '/rollback/1', { baseVersion: 0, reason: 'x' }],
      ['POST /rollback/0', 'POST' as const, '/rollback/0', { baseVersion: 0, reason: 'x' }],
      ['GET /history', 'GET' as const, '/history', undefined],
    ])(
      '%s on a store that cannot be read: the same translated 503, nothing written',
      async (_route, method, path, body) => {
        // Every read of the store fails; a write would still reach the collection.
        const down = jest
          .spyOn(mongoose.Query.prototype, 'exec')
          .mockRejectedValue(new Error('store down'));

        const reply = await call(method, path, body, 'fr');

        down.mockRestore();
        expect(reply.status).toBe(503);
        expect(reply.json['code']).toBe('NOTIFICATION_SETTINGS_UNAVAILABLE');
        expect(reply.json['message']).toBe(
          'Les réglages des notifications sont momentanément illisibles. Réessayez dans un instant.',
        );
        expect(await rows().countDocuments({})).toBe(0);
      },
    );

    it("says why in the caller's language", async () => {
      const reply = await call(
        'PUT',
        '/settings',
        {
          baseVersion: 0,
          reason: 'x',
          settings: { ...DEFAULT_ENGINE_SETTINGS, quietHours: { start: '23:30', end: '06:00' } },
        },
        'fr',
      );

      expect(reply.json['message']).toBe('Les heures calmes doivent durer au moins 8 heures.');
    });

    it('never applies a stored value outside the bounds, and reports it once', async () => {
      await rows().insertOne({
        version: 1,
        settings: { ...DEFAULT_ENGINE_SETTINGS, maxPromotionalPerDay: 50 },
        copy: {},
        createdBy: adminId,
        reason: 'edited by hand',
        createdAt: new Date(),
      });

      const reply = await call('GET', '/settings');
      await call('GET', '/settings');

      expect(data(reply)).toMatchObject({ version: 1, settings: { maxPromotionalPerDay: 5 } });
      expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
    });

    it('lists the history, newest first, within the limit', async () => {
      await saveSettings(0, { maxWaves: 1 });
      await saveSettings(1, { maxWaves: 2 });
      await saveSettings(2, { maxWaves: 3 });

      const reply = await call('GET', '/history?limit=2');

      expect((data(reply)['versions'] as Json[]).map(v => v['version'])).toEqual([3, 2]);
      expect((await call('GET', '/history?limit=51')).status).toBe(400);
    });
  });

  describe('rollback', () => {
    it('appends an older version as a new one', async () => {
      await saveSettings(0, { maxWaves: 1 });
      await saveSettings(1, { maxWaves: 4 });

      const reply = await call('POST', '/rollback/1', {
        baseVersion: 2,
        reason: 'back to one wave',
      });

      expect(reply.status).toBe(200);
      expect(data(reply)).toMatchObject({ version: 3, restoredFrom: 1, settings: { maxWaves: 1 } });
      expect(await rows().countDocuments({})).toBe(3);
    });

    it('rolls back to the code defaults (version 0)', async () => {
      await saveSettings(0, { maxWaves: 1 });

      const reply = await call('POST', '/rollback/0', { baseVersion: 1, reason: 'reset' });

      expect(data(reply)).toMatchObject({
        version: 2,
        restoredFrom: 0,
        settings: DEFAULT_ENGINE_SETTINGS,
      });
    });

    it("restores the version's wording, not only its settings", async () => {
      const first = everyLocale({ title: 'Back in stock {emoji}' });
      await call('PUT', '/copy/favorite-back', { baseVersion: 0, reason: 'x', copy: first });
      await call('PUT', '/copy/favorite-back', {
        baseVersion: 1,
        reason: 'y',
        copy: everyLocale({ title: 'Your bag is back {emoji}' }),
      });

      const reply = await call('POST', '/rollback/1', { baseVersion: 2, reason: 'first wording' });

      expect(reply.status).toBe(200);
      expect(data(await call('GET', '/copy/favorite-back'))['override']).toEqual(first);
    });

    it('refuses a version whose wording no longer passes the save check, with the same list as a save', async () => {
      // Saved before a guard rule existed: the row holds what a save would now refuse.
      await rows().insertOne({
        version: 1,
        settings: DEFAULT_ENGINE_SETTINGS,
        copy: { favorite_back: everyLocale({ title: 'Hurry {emoji}' }) },
        createdBy: adminId,
        reason: 'old',
        createdAt: new Date(),
      });
      await saveSettings(1, { maxWaves: 2 });

      const reply = await call('POST', '/rollback/1', { baseVersion: 2, reason: 'back' }, 'fr');

      expect(reply.status).toBe(400);
      expect(reply.json['errors']).toEqual(
        ['en', 'fr', 'ar'].map(locale =>
          expect.objectContaining({
            field: `copy.${locale}.title`,
            code: 'NOTIFICATION_COPY_URGENCY_WORD',
          }),
        ),
      );
      expect(await rows().countDocuments({})).toBe(2);
    });

    it('refuses a version whose stored wording is malformed, instead of dropping the bad slot', async () => {
      await rows().insertOne({
        version: 1,
        settings: DEFAULT_ENGINE_SETTINGS,
        copy: { favorite_back: { en: { title: 3 } } },
        createdBy: adminId,
        reason: 'edited by hand',
        createdAt: new Date(),
      });

      const reply = await call('POST', '/rollback/1', { baseVersion: 1, reason: 'back' });

      expect(reply.status).toBe(400);
      expect(reply.json['errors']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'copy.en.title', code: 'VALIDATION_TEXT' }),
        ]),
      );
      expect(await rows().countDocuments({})).toBe(1);
    });

    it('refuses a version that does not exist', async () => {
      const reply = await call('POST', '/rollback/9', { baseVersion: 0, reason: 'x' });

      expect(reply.status).toBe(404);
      expect(reply.json).toMatchObject({
        code: 'CONFIG_VERSION_NOT_FOUND',
        params: { version: 9 },
      });
    });
  });

  describe('wording', () => {
    it('reads the code wording, the empty override and what each slot may hold', async () => {
      const reply = await call('GET', '/copy/favorite-back');

      expect(data(reply)).toMatchObject({
        version: 0,
        override: {},
        limits: { title: 50, body: 120, lead: 60 },
      });
      expect((data(reply)['defaults'] as Json)['en']).toMatchObject({
        title: 'Your saved bag is back {emoji}',
      });
      expect(data(reply)['slots']).toContainEqual({
        slot: 'pickupTomorrow',
        allowed: ['from', 'until'],
        required: ['until'],
        urgency: false,
      });
    });

    it('saves an override written in every language, as a new version', async () => {
      const copy = everyLocale({ title: 'Back in stock {emoji}' });

      const reply = await call('PUT', '/copy/favorite-back', {
        baseVersion: 0,
        reason: 'shorter title',
        copy,
      });

      expect(reply.status).toBe(200);
      expect(data(reply)).toMatchObject({ version: 1, override: copy });
    });

    it('"reset to default" is an override without the slot', async () => {
      await call('PUT', '/copy/favorite-back', {
        baseVersion: 0,
        reason: 'x',
        copy: everyLocale({ title: 'Back in stock {emoji}' }),
      });

      const reply = await call('PUT', '/copy/favorite-back', {
        baseVersion: 1,
        reason: 'reset',
        copy: {},
      });

      expect(data(reply)).toMatchObject({ version: 2, override: {} });
    });

    it('refuses urgency outside the stock phrase, per language, translated', async () => {
      const reply = await call(
        'PUT',
        '/copy/favorite-back',
        { baseVersion: 0, reason: 'x', copy: everyLocale({ title: 'Hurry {emoji}' }) },
        'fr',
      );

      expect(reply.status).toBe(400);
      expect(reply.json['errors']).toEqual(
        ['en', 'fr', 'ar'].map(locale =>
          expect.objectContaining({
            field: `copy.${locale}.title`,
            code: 'NOTIFICATION_COPY_URGENCY_WORD',
            params: { slot: 'title', locale, word: 'hurry' },
          }),
        ),
      );
      expect((reply.json['errors'] as Json[])[1]?.['message']).toBe(
        'Le texte title en fr utilise « hurry ». Les mots d’urgence ne sont permis que dans le texte « peu de paniers restants ».',
      );
      expect(await rows().countDocuments({})).toBe(0);
    });

    it('refuses a slot written in one language only', async () => {
      const reply = await call('PUT', '/copy/favorite-back', {
        baseVersion: 0,
        reason: 'x',
        copy: { fr: { phrases: { stockPlenty: '{left} paniers' } } },
      });

      expect((reply.json['errors'] as Json[]).map(e => [e['field'], e['code']])).toEqual([
        ['copy.en.phrases.stockPlenty', 'NOTIFICATION_COPY_LOCALE_MISSING'],
        ['copy.ar.phrases.stockPlenty', 'NOTIFICATION_COPY_LOCALE_MISSING'],
      ]);
    });

    it('refuses admin text with bidi isolates', async () => {
      const reply = await call('PUT', '/copy/favorite-back', {
        baseVersion: 0,
        reason: 'x',
        copy: everyLocale({ title: 'Back \u2066in stock\u2069 {emoji}' }),
      });

      expect(reply.status).toBe(400);
      expect(reply.json['errors']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'copy.en.title',
            code: 'NOTIFICATION_COPY_HIDDEN_CHARACTERS',
          }),
        ]),
      );
      expect(await rows().countDocuments({})).toBe(0);
    });

    it('refuses an unknown slot and a text that is not text', async () => {
      const reply = await call('PUT', '/copy/favorite-back', {
        baseVersion: 0,
        reason: 'x',
        copy: { en: { phrases: { priceFree: 'x', priceOnly: 3 } } },
      });

      expect(reply.json['errors']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'copy.en.phrases.priceFree',
            code: 'VALIDATION_NOT_ALLOWED',
          }),
          expect.objectContaining({ field: 'copy.en.phrases.priceOnly', code: 'VALIDATION_TEXT' }),
        ]),
      );
    });

    it('a wording save keeps the settings, a settings save keeps the wording', async () => {
      const copy = everyLocale({ title: 'Back in stock {emoji}' });
      await saveSettings(0, { maxWaves: 2 });
      await call('PUT', '/copy/favorite-back', { baseVersion: 1, reason: 'x', copy });
      await saveSettings(2, { maxWaves: 4 });

      expect(data(await call('GET', '/copy/favorite-back'))['override']).toEqual(copy);
      expect(data(await call('GET', '/settings'))['settings']).toMatchObject({ maxWaves: 4 });
    });
  });

  describe('preview', () => {
    it('renders the 72 worst cases of the stored wording, all inside the limits', async () => {
      const reply = await call('POST', '/copy/favorite-back/preview', {});

      const forms = data(reply)['forms'] as Json[];
      expect(forms).toHaveLength(72);
      expect(forms.filter(f => (f['failures'] as unknown[]).length > 0)).toEqual([]);
      expect(data(reply)['violations']).toEqual([]);
    });

    it('renders a draft without saving it, with its refusals translated', async () => {
      const draft = everyLocale({ body: `{shop} {price} {pickup} ${'x'.repeat(90)}` });

      const reply = await call('POST', '/copy/favorite-back/preview', { copy: draft }, 'ar');

      expect(data(reply)['violations']).toContainEqual(
        expect.objectContaining({
          code: 'NOTIFICATION_COPY_TOO_LONG',
          field: 'copy.en.body',
          message: expect.stringContaining('body'),
        }),
      );
      expect(await rows().countDocuments({})).toBe(0);
    });

    it('renders a hidden offer in every language, and says it cannot be sent now', async () => {
      const shopId = new Types.ObjectId();
      const offerId = new Types.ObjectId();
      await connection.collection('establishments').insertOne({
        _id: shopId,
        name: 'Chez Ali',
        type: 'bakery',
        ownerId: new Types.ObjectId(),
        status: EstablishmentStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
      });
      await connection.collection('offers').insertOne({
        _id: offerId,
        establishmentId: shopId,
        merchantId: new Types.ObjectId(),
        status: OfferStatus.ACTIVE,
        isActive: false,
        isDeleted: false,
        totalQuantity: 3,
        reservedQuantity: 0,
        soldQuantity: 0,
        availableFrom: new Date(Date.now() - 3_600_000),
        availableUntil: new Date(Date.now() + 3_600_000),
        pickupTimeSlots: [{}],
        pricing: { originalPrice: 20, discountedPrice: 7, currency: 'TND' },
      });

      const reply = await call('POST', `/copy/favorite-back/preview/${offerId.toHexString()}`, {});

      expect(data(reply)['sendableNow']).toBe(false);
      expect(data(reply)['reason']).toBe('not_orderable');
      const forms = data(reply)['forms'] as Json[];
      expect(forms.map(f => f['locale'])).toEqual(['en', 'fr', 'ar']);
      expect(forms[0]?.['body']).toContain('Only 3 left at');
      expect(forms[0]?.['body']).toContain('7.00 TND instead of 20.00 TND');
    });

    it('renders the stored wording when no draft is sent', async () => {
      await call('PUT', '/copy/favorite-back', {
        baseVersion: 0,
        reason: 'x',
        copy: everyLocale({ title: 'Back in stock {emoji}' }),
      });

      const reply = await call('POST', '/copy/favorite-back/preview', {});

      const titles = (data(reply)['forms'] as Json[]).map(f => f['title'] as string);
      expect(titles.every(title => title.startsWith('Back in stock '))).toBe(true);
    });

    describe('"sendable now" says what the send check would', () => {
      const HOUR = 3_600_000;
      const orderableOffer = async (until: Date) => {
        const shopId = new Types.ObjectId();
        const offerId = new Types.ObjectId();
        await connection.collection('establishments').insertOne({
          _id: shopId,
          name: 'Chez Ali',
          type: 'bakery',
          ownerId: new Types.ObjectId(),
          status: EstablishmentStatus.ACTIVE,
          isActive: true,
          isDeleted: false,
        });
        await connection.collection('offers').insertOne({
          _id: offerId,
          establishmentId: shopId,
          merchantId: new Types.ObjectId(),
          status: OfferStatus.ACTIVE,
          isActive: true,
          isDeleted: false,
          totalQuantity: 3,
          reservedQuantity: 0,
          soldQuantity: 0,
          availableFrom: new Date(Date.now() - HOUR),
          availableUntil: until,
          pickupTimeSlots: [{}],
          pricing: { originalPrice: 20, discountedPrice: 7, currency: 'TND' },
        });
        return offerId.toHexString();
      };
      const sendable = async (offerId: string) => {
        const reply = await call('POST', `/copy/favorite-back/preview/${offerId}`, {});
        const { sendableNow, reason } = data(reply);
        return { sendableNow, reason };
      };

      it('an orderable offer, everything on: sendable', async () => {
        const offerId = await orderableOffer(new Date(Date.now() + 3 * HOUR));

        expect(await sendable(offerId)).toEqual({ sendableNow: true, reason: null });
      });

      it('pickup ends inside the cutoff: pickup_ending', async () => {
        const offerId = await orderableOffer(new Date(Date.now() + 20 * 60_000));

        expect(await sendable(offerId)).toEqual({ sendableNow: false, reason: 'pickup_ending' });
      });

      it('the cutoff the admin saved is the one applied', async () => {
        await saveSettings(0, { minMinutesBeforePickupEnds: 120 });
        const offerId = await orderableOffer(new Date(Date.now() + 90 * 60_000));

        expect(await sendable(offerId)).toEqual({ sendableNow: false, reason: 'pickup_ending' });
      });

      it('the feature flag off: type_disabled', async () => {
        flag = 'false';
        const offerId = await orderableOffer(new Date(Date.now() + 3 * HOUR));

        expect(await sendable(offerId)).toEqual({ sendableNow: false, reason: 'type_disabled' });
      });

      it('the admin switched the type off: type_disabled', async () => {
        await saveSettings(0, { types: { favorite_back: { enabled: false } } });
        const offerId = await orderableOffer(new Date(Date.now() + 3 * HOUR));

        expect(await sendable(offerId)).toEqual({ sendableNow: false, reason: 'type_disabled' });
      });
    });

    it.each([
      ['not-an-id', 400, 'INVALID_ID'],
      [new Types.ObjectId().toHexString(), 404, 'OFFER_NOT_FOUND'],
    ])('answers %s with %p %s', async (id, status, code) => {
      const reply = await call('POST', `/copy/favorite-back/preview/${id}`, {});

      expect(reply.status).toBe(status);
      expect(reply.json['code']).toBe(code);
    });
  });

  describe('outcome stats', () => {
    const stats = () => connection.collection('notification_stats');

    beforeEach(async () => {
      await stats().deleteMany({});
    });

    it('answers each day bucket with its counts and its rates over sent, and the totals', async () => {
      await stats().insertMany([
        {
          day: new Date('2026-10-01T00:00:00Z'),
          messageType: 'favorite_back',
          copyVersion: 0,
          locale: 'en',
          sent: 4,
          opened: 2,
          skipped: { cap_reached: 3 },
        },
        {
          day: new Date('2026-10-02T00:00:00Z'),
          messageType: 'favorite_back',
          copyVersion: 0,
          locale: 'ar',
          sent: 1,
          attributedAfterOpen: 1,
          attributedWithoutOpen: 1,
          purchasedAfterOpen: 1,
          purchasedWithoutOpen: 1,
          purchaseReversed: 1,
        },
      ]);

      const reply = await call('GET', '/stats?from=2026-10-01&to=2026-10-02');

      expect(reply.status).toBe(200);
      const body = data(reply);
      expect(body['rows']).toEqual([
        expect.objectContaining({
          day: '2026-10-01',
          locale: 'en',
          rates: expect.objectContaining({ open: 0.5 }),
        }),
        expect.objectContaining({
          day: '2026-10-02',
          locale: 'ar',
          rates: expect.objectContaining({ attributed: 2, purchase: 1 }),
        }),
      ]);
      expect(body['total']).toMatchObject({
        counts: {
          sent: 5,
          opened: 2,
          attributedAfterOpen: 1,
          attributedWithoutOpen: 1,
          purchasedAfterOpen: 1,
          purchasedWithoutOpen: 1,
          purchaseReversed: 1,
          skipped: { cap_reached: 3 },
        },
        rates: { open: 0.4, attributed: 0.4, purchase: 0.2 },
      });
    });

    it('92 days is the longest range: answered, with zeros when nothing was counted', async () => {
      const reply = await call('GET', '/stats?from=2026-01-01&to=2026-04-02');

      expect(reply.status).toBe(200);
      expect(data(reply)['rows']).toEqual([]);
      expect((data(reply)['total'] as Json)['rates']).toMatchObject({ open: 0, optOut: 0 });
    });

    it.each([
      ['93 days', 'from=2026-01-01&to=2026-04-03'],
      ['an end before the start', 'from=2026-10-02&to=2026-10-01'],
      ['a day no calendar has', 'from=2026-02-30&to=2026-03-01'],
    ])('%s: 400, translated', async (_label, range) => {
      const reply = await call('GET', `/stats?${range}`, undefined, 'fr');

      expect(reply.status).toBe(400);
      expect(reply.json).toMatchObject({
        code: 'NOTIFICATION_STATS_RANGE_INVALID',
        message:
          'Choisissez un jour de début au plus tard le jour de fin, sur 92 jours au maximum.',
      });
    });

    it.each([['from=2026-10-01'], ['from=1.10.2026&to=2026-10-02'], ['']])(
      'a missing or malformed day (%s): 400',
      async range => {
        const reply = await call('GET', `/stats?${range}`);

        expect(reply.status).toBe(400);
      },
    );
  });
});
