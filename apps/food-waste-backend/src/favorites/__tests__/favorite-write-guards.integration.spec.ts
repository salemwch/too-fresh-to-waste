/**
 * What a favourite write refuses, over real HTTP against a real MongoDB
 * replica set, through the production exception filter and validation pipe.
 *
 * - `PUT /favorites/:id` with a null field. `@IsOptional` lets null through as
 *   well as an absent field, so `{"isActive": null}` counted as a state change
 *   (`null !== false`), stored `isActive: null` and took the offer's count down
 *   for a favourite it had never counted. A null `tags` broke the trends
 *   aggregation, a null `preferences` wiped them. Null is refused like any
 *   other wrong type.
 * - `PUT /favorites/:id` with some preferences. It set the whole object, and
 *   Mongoose filled every one left out with its default, so muting an offer
 *   (`{ pushNotifications: false }`) reset its email alerts, days and distance.
 *   Only the preferences sent change now.
 * - Adding an item no consumer could ever have seen: an offer still in draft,
 *   an establishment never approved (pending, rejected). Refused with the same
 *   404 an unknown id gets, so nothing is leaked; an offer counted nothing for
 *   it. An item that was public once (sold out, expired, cancelled, suspended,
 *   switched off) can still be added, and removing is never refused.
 * - Writing someone else's favourite: every route looks it up by its owner too,
 *   so the answer is the 404 of a favourite that does not exist.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertResponseContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { FavoritesController } from '../favorites.controller';
import { FavoritesService } from '../favorites.service';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema, FavoriteType } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;
type Method = 'POST' | 'PUT' | 'DELETE';

describe('Favourite writes - what they refuse (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let offerModel: Model<never>;
  let establishmentModel: Model<never>;
  let app: INestApplication;
  let base: string;
  /** The signed-in user of the next request; a new one per test. */
  let userId: Types.ObjectId;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: userId.toHexString(), email: 'u@test.tn', role: 'consumer' };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_write_guards_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<never>;
    const listModel = connection.model('FavoriteList', FavoriteListSchema);
    // Before any transaction: an index build takes a lock a transaction waits on.
    for (const m of [favoriteModel, offerModel, establishmentModel, listModel] as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    const service = new FavoritesService(
      favoriteModel as never,
      listModel as never,
      offerModel as never,
      establishmentModel as never,
      { emit: jest.fn().mockResolvedValue(undefined) } as never,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [FavoritesController],
      providers: [{ provide: FavoritesService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    userId = new Types.ObjectId();
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function send(
    method: Method,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json }> {
    const res = await fetch(`${base}/favorites${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    const parsed: unknown = text ? JSON.parse(text) : undefined;
    assertResponseContract({ method, path: `/favorites${path}`, status: res.status, body: parsed });
    const json = (parsed ?? {}) as Json;
    return { status: res.status, json };
  }

  async function offer(fields: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier surprise',
      status: 'active',
      isActive: true,
      favoriteCount: 0,
      isDeleted: false,
      ...fields,
    });
    return _id;
  }

  async function establishment(fields: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      name: 'Boulangerie',
      status: 'active',
      isActive: true,
      isDeleted: false,
      ...fields,
    });
    return _id;
  }

  /** A favourite as the API leaves it: an active offer favourite is counted. */
  async function favourite(
    owner: Types.ObjectId,
    itemId: Types.ObjectId,
    fields: Json = {},
    type: FavoriteType = FavoriteType.OFFER,
  ): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const doc = {
      _id,
      userId: owner,
      type,
      itemId,
      isActive: true,
      addedAt: new Date('2026-10-01T10:00:00Z'),
      tags: ['pain'],
      notes: 'Le samedi',
      preferences: {
        notifications: true,
        emailAlerts: true,
        pushNotifications: true,
        preferredTimes: [],
        preferredDays: [],
        maxDistance: 5,
      },
      ...fields,
    };
    await favoriteModel.collection.insertOne(doc);
    if (type === FavoriteType.OFFER && doc.isActive === true) {
      await offerModel.collection.updateOne({ _id: itemId }, { $inc: { favoriteCount: 1 } });
    }
    return _id;
  }

  async function count(offerId: Types.ObjectId): Promise<unknown> {
    const doc = await offerModel.collection.findOne({ _id: offerId });
    return doc?.['favoriteCount'];
  }

  async function row(id: Types.ObjectId): Promise<Json | null> {
    const doc = await favoriteModel.collection.findOne({ _id: id });
    return doc;
  }

  async function activeOf(owner: Types.ObjectId): Promise<number> {
    const n = await favoriteModel.collection.countDocuments({ userId: owner, isActive: true });
    return n;
  }

  // ── PUT /favorites/:id - a null field ───────────────────────────────────

  describe('PUT /favorites/:id refuses null and every other wrong type', () => {
    it.each<[string, Json, string, string, boolean]>([
      ['isActive null, favourite off', { isActive: null }, 'isActive', 'VALIDATION_BOOLEAN', false],
      ['isActive null, favourite on', { isActive: null }, 'isActive', 'VALIDATION_BOOLEAN', true],
      ['isActive as a string', { isActive: 'true' }, 'isActive', 'VALIDATION_BOOLEAN', false],
      ['isActive as a number', { isActive: 1 }, 'isActive', 'VALIDATION_BOOLEAN', false],
      ['tags null', { tags: null }, 'tags', 'VALIDATION_LIST', true],
      ['notes null', { notes: null }, 'notes', 'VALIDATION_TEXT', true],
      ['preferences null', { preferences: null }, 'preferences', 'VALIDATION_INVALID', true],
      [
        'a null preference',
        { preferences: { notifications: null } },
        'preferences.notifications',
        'VALIDATION_BOOLEAN',
        true,
      ],
      [
        'null preferred days',
        { preferences: { preferredDays: null } },
        'preferences.preferredDays',
        'VALIDATION_LIST',
        true,
      ],
      [
        'a null distance',
        { preferences: { maxDistance: null } },
        'preferences.maxDistance',
        'VALIDATION_NUMBER',
        true,
      ],
    ])('%s: 400, the favourite and the count unchanged', async (_c, body, field, code, on) => {
      const item = await offer();
      await favourite(new Types.ObjectId(), item); // someone else's, counted
      const id = await favourite(userId, item, { isActive: on });
      const before = await row(id);
      const countBefore = await count(item);

      const { status, json } = await send('PUT', `/${id.toHexString()}`, body);

      expect(status).toBe(400);
      expect(json['code']).toBe('VALIDATION_FAILED');
      expect(json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code })]),
      );
      expect(await row(id)).toEqual(before);
      expect(await count(item)).toBe(countBefore);
    });

    it('still takes the settings the shared schema allows', async () => {
      const item = await offer();
      const id = await favourite(userId, item);

      const { status } = await send('PUT', `/${id.toHexString()}`, {
        notes: 'Pour dimanche',
        tags: ['viennoiserie'],
        preferences: { notifications: false, maxDistance: 3 },
      });

      expect(status).toBe(200);
      expect(await row(id)).toMatchObject({
        isActive: true,
        notes: 'Pour dimanche',
        tags: ['viennoiserie'],
        preferences: { notifications: false, maxDistance: 3 },
      });
      expect(await count(item)).toBe(1);
    });

    it('turns a favourite off and on again with a real boolean, counting each once', async () => {
      const item = await offer();
      const id = await favourite(userId, item);

      expect((await send('PUT', `/${id.toHexString()}`, { isActive: false })).status).toBe(200);
      expect(await count(item)).toBe(0);
      expect((await send('PUT', `/${id.toHexString()}`, { isActive: true })).status).toBe(200);
      expect(await count(item)).toBe(1);
      expect(await row(id)).toMatchObject({ isActive: true });
    });
  });

  // ── PUT /favorites/:id - only the preferences it is sent ────────────────

  describe('PUT /favorites/:id changes only the preferences it is sent', () => {
    /** Every preference away from its default, so a reset to one shows. */
    const chosen = {
      notifications: false,
      emailAlerts: false,
      pushNotifications: true,
      preferredTimes: ['evening'],
      preferredDays: [6],
      maxDistance: 12,
    };

    it('mutes one offer: push off, every other preference and setting kept', async () => {
      const item = await offer();
      const id = await favourite(userId, item, { preferences: chosen });

      const { status, json } = await send('PUT', `/${id.toHexString()}`, {
        preferences: { pushNotifications: false },
      });

      expect(status).toBe(200);
      const stored = await row(id);
      expect(stored?.['preferences']).toEqual({ ...chosen, pushNotifications: false });
      expect(stored).toMatchObject({ isActive: true, tags: ['pain'], notes: 'Le samedi' });
      expect((json['data'] as Json)['preferences']).toEqual({
        ...chosen,
        pushNotifications: false,
      });
      expect(await count(item)).toBe(1);
    });

    it('unmutes it again, the others still kept', async () => {
      const item = await offer();
      const id = await favourite(userId, item, {
        preferences: { ...chosen, pushNotifications: false },
      });

      await send('PUT', `/${id.toHexString()}`, { preferences: { pushNotifications: true } });

      expect((await row(id))?.['preferences']).toEqual(chosen);
    });

    it('replaces a list preference as a whole, never merging its items', async () => {
      const item = await offer();
      const id = await favourite(userId, item, { preferences: chosen });

      await send('PUT', `/${id.toHexString()}`, { preferences: { preferredDays: [1, 2] } });

      expect((await row(id))?.['preferences']).toEqual({ ...chosen, preferredDays: [1, 2] });
    });

    it('an empty preferences object changes none of them', async () => {
      const item = await offer();
      const id = await favourite(userId, item, { preferences: chosen });

      const { status } = await send('PUT', `/${id.toHexString()}`, { preferences: {} });

      expect(status).toBe(200);
      expect((await row(id))?.['preferences']).toEqual(chosen);
    });

    it('a stored row with no preferences gets the one sent, the rest read as defaults', async () => {
      const item = await offer();
      const id = await favourite(userId, item);
      await favoriteModel.collection.updateOne({ _id: id }, { $unset: { preferences: '' } });

      const { status, json } = await send('PUT', `/${id.toHexString()}`, {
        preferences: { pushNotifications: false },
      });

      expect(status).toBe(200);
      expect((await row(id))?.['preferences']).toEqual({ pushNotifications: false });
      expect((json['data'] as Json)['preferences']).toEqual({
        notifications: true,
        emailAlerts: true,
        pushNotifications: false,
        preferredTimes: [],
        preferredDays: [],
        maxDistance: 5,
      });
    });

    it('refuses a preference the DTO does not declare, writing nothing', async () => {
      const item = await offer();
      const id = await favourite(userId, item, { preferences: chosen });
      const before = await row(id);

      const { status } = await send('PUT', `/${id.toHexString()}`, {
        preferences: { $where: 'sleep(1)', 'a.b': 1 },
      });

      expect(status).toBe(400);
      expect(await row(id)).toEqual(before);
    });
  });

  // ── Adding an item no consumer could ever have seen ─────────────────────

  describe('adding an item that was never public', () => {
    /** The three ways a favourite is turned on. */
    const adds: ReadonlyArray<
      [
        string,
        (type: FavoriteType, item: Types.ObjectId) => Promise<{ status: number; json: Json }>,
      ]
    > = [
      [
        'POST /favorites',
        async (type, item) => {
          const res = await send('POST', '', { type, itemId: item.toHexString() });
          return res;
        },
      ],
      [
        'POST /favorites/toggle',
        async (type, item) => {
          const res = await send('POST', '/toggle', { type, itemId: item.toHexString() });
          return res;
        },
      ],
      [
        'PUT /favorites/:id reactivation',
        async (type, item) => {
          const id = await favourite(userId, item, { isActive: false }, type);
          const res = await send('PUT', `/${id.toHexString()}`, { isActive: true });
          return res;
        },
      ],
    ];

    const neverPublic: ReadonlyArray<[string, FavoriteType, Json, string]> = [
      ['a draft offer', FavoriteType.OFFER, { status: 'draft' }, 'OFFER_NOT_FOUND'],
      [
        'a pending establishment',
        FavoriteType.ESTABLISHMENT,
        { status: 'pending' },
        'ESTABLISHMENT_NOT_FOUND',
      ],
      [
        'a rejected establishment',
        FavoriteType.ESTABLISHMENT,
        { status: 'rejected' },
        'ESTABLISHMENT_NOT_FOUND',
      ],
    ];

    describe.each(adds)('%s', (_route, add) => {
      it.each(neverPublic)(
        'refuses %s with the 404 of an unknown id, and counts nothing',
        async (_c, type, fields, code) => {
          const item =
            type === FavoriteType.OFFER ? await offer(fields) : await establishment(fields);

          const { status, json } = await add(type, item);

          expect(status).toBe(404);
          expect(json['code']).toBe(code);
          // Byte for byte the answer for an id that does not exist.
          const unknown = await send('POST', '', {
            type,
            itemId: new Types.ObjectId().toHexString(),
          });
          expect(json['message']).toBe(unknown.json['message']);
          expect(await activeOf(userId)).toBe(0);
          if (type === FavoriteType.OFFER) {
            expect(await count(item)).toBe(0);
          }
        },
      );

      it.each<[string, FavoriteType, Json]>([
        ['an active offer', FavoriteType.OFFER, {}],
        ['a sold-out offer', FavoriteType.OFFER, { status: 'sold_out' }],
        ['an expired offer', FavoriteType.OFFER, { status: 'expired' }],
        ['a cancelled offer', FavoriteType.OFFER, { status: 'cancelled' }],
        ['a suspended offer', FavoriteType.OFFER, { status: 'suspended' }],
        ['an offer its merchant switched off', FavoriteType.OFFER, { isActive: false }],
        ['an active establishment', FavoriteType.ESTABLISHMENT, {}],
        ['a suspended establishment', FavoriteType.ESTABLISHMENT, { status: 'suspended' }],
        ['an inactive establishment', FavoriteType.ESTABLISHMENT, { status: 'inactive' }],
      ])('adds %s, which was public once, and counts it', async (_c, type, fields) => {
        const item =
          type === FavoriteType.OFFER ? await offer(fields) : await establishment(fields);

        const { status } = await add(type, item);

        expect([200, 201]).toContain(status);
        expect(await activeOf(userId)).toBe(1);
        if (type === FavoriteType.OFFER) {
          expect(await count(item)).toBe(1);
        }
      });
    });

    describe.each<[string, FavoriteType, Json]>([
      ['a draft offer', FavoriteType.OFFER, { status: 'draft' }],
      ['a pending establishment', FavoriteType.ESTABLISHMENT, { status: 'pending' }],
      ['a rejected establishment', FavoriteType.ESTABLISHMENT, { status: 'rejected' }],
    ])('a favourite of %s already held', (_c, type, fields) => {
      it.each<[string, (id: Types.ObjectId, item: Types.ObjectId) => Promise<number>]>([
        [
          'DELETE /favorites/:id',
          async id => (await send('DELETE', `/${id.toHexString()}`)).status,
        ],
        [
          'DELETE /favorites/item/:type/:itemId',
          async (_id, item) => (await send('DELETE', `/item/${type}/${item.toHexString()}`)).status,
        ],
        [
          'POST /favorites/toggle',
          async (_id, item) =>
            (await send('POST', '/toggle', { type, itemId: item.toHexString() })).status,
        ],
        [
          'PUT /favorites/:id',
          async id => (await send('PUT', `/${id.toHexString()}`, { isActive: false })).status,
        ],
      ])('is still removed by %s', async (_route, remove) => {
        const item =
          type === FavoriteType.OFFER ? await offer(fields) : await establishment(fields);
        const id = await favourite(userId, item, {}, type);

        expect([200, 204]).toContain(await remove(id, item));

        expect(await row(id)).toMatchObject({ isActive: false });
        if (type === FavoriteType.OFFER) {
          expect(await count(item)).toBe(0);
        }
      });
    });
  });

  // ── Someone else's favourite ────────────────────────────────────────────

  describe("someone else's favourite", () => {
    /** A's favourite of an offer; the signed-in user is someone else. */
    async function theirs(fields: Json = {}): Promise<{
      id: Types.ObjectId;
      item: Types.ObjectId;
      before: Json | null;
    }> {
      const item = await offer();
      const id = await favourite(new Types.ObjectId(), item, fields);
      return { id, item, before: await row(id) };
    }

    // Every row has four entries: a test function with more parameters than its row
    // is handed Jest's `done` callback as the extra one, and never ends.
    it.each<
      [string, Method, (id: Types.ObjectId, item: Types.ObjectId) => string, Json | undefined]
    >([
      ['DELETE /favorites/:id', 'DELETE', id => `/${id.toHexString()}`, undefined],
      [
        'PUT /favorites/:id turning it off',
        'PUT',
        id => `/${id.toHexString()}`,
        { isActive: false },
      ],
      [
        'PUT /favorites/:id changing a setting',
        'PUT',
        id => `/${id.toHexString()}`,
        { notes: 'x' },
      ],
      [
        'DELETE /favorites/item/:type/:itemId',
        'DELETE',
        (_id, item) => `/item/offer/${item.toHexString()}`,
        undefined,
      ],
    ])('%s answers FAVORITE_NOT_FOUND and changes nothing', async (_c, method, path, body) => {
      const { id, item, before } = await theirs();

      const { status, json } = await send(method, path(id, item), body);

      expect(status).toBe(404);
      expect(json['code']).toBe('FAVORITE_NOT_FOUND');
      expect(await row(id)).toEqual(before);
      expect(await count(item)).toBe(1);
    });

    it('PUT /favorites/:id cannot turn their switched-off favourite on', async () => {
      const { id, item, before } = await theirs({ isActive: false });

      const { status, json } = await send('PUT', `/${id.toHexString()}`, { isActive: true });

      expect(status).toBe(404);
      expect(json['code']).toBe('FAVORITE_NOT_FOUND');
      expect(await row(id)).toEqual(before);
      expect(await count(item)).toBe(0);
    });

    it('POST /favorites/toggle on their item adds a favourite of my own, leaving theirs', async () => {
      const { id, item, before } = await theirs();

      const { status, json } = await send('POST', '/toggle', {
        type: 'offer',
        itemId: item.toHexString(),
      });

      expect(status).toBe(200);
      expect(json['data']).toMatchObject({ isFavorite: true });
      expect(await row(id)).toEqual(before);
      expect(await activeOf(userId)).toBe(1);
      expect(await count(item)).toBe(2);
    });

    it.each<[string, Method, (unknown: string) => string, Json | undefined]>([
      ['DELETE /favorites/:id', 'DELETE', u => `/${u}`, undefined],
      ['PUT /favorites/:id', 'PUT', u => `/${u}`, { notes: 'x' }],
      ['DELETE /favorites/item/:type/:itemId', 'DELETE', u => `/item/offer/${u}`, undefined],
    ])('%s answers FAVORITE_NOT_FOUND for an id no favourite has', async (_c, method, path, b) => {
      const { status, json } = await send(method, path(new Types.ObjectId().toHexString()), b);

      expect(status).toBe(404);
      expect(json['code']).toBe('FAVORITE_NOT_FOUND');
    });
  });
});
