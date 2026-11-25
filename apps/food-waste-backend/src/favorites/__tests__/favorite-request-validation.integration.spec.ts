/**
 * The bodies of `POST /favorites/toggle` and `POST /favorites/bulk/add` are
 * validated at the boundary, over real HTTP against a real MongoDB replica
 * set, through the production exception filter and validation pipe.
 *
 * Neither body had a DTO the pipe could check: the toggle declared an inline
 * type, and the bulk route an array, which the global ValidationPipe skips.
 * So `type: 'banana'` was stored as a favourite (the toggle's upsert runs no
 * schema validators), a numeric itemId became an ObjectId, a body that was not
 * an array answered 500, and a bulk request had no size limit.
 *
 * What the apps send must keep working, field for field:
 * - mobile `favoritesService.toggleFavorite` (and the offline queue, through
 *   it): `{ type, itemId, itemName, itemImage }`, the last two often absent;
 * - web: does not call either route;
 * - nothing in the repo calls bulk/add; its body stays the array it was.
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
import { AR } from '../../common/errors/catalog/ar';
import { EN } from '../../common/errors/catalog/en';
import { FR } from '../../common/errors/catalog/fr';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { FavoritesController } from '../favorites.controller';
import { FavoritesService } from '../favorites.service';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

describe('Favourite request bodies - validated at the boundary (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let offerModel: Model<never>;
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
      dbName: `favorite_request_validation_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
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

  async function post(
    path: string,
    body: unknown,
    lang?: string,
  ): Promise<{ status: number; json: Json }> {
    const res = await fetch(`${base}/favorites/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(lang ? { 'Accept-Language': lang } : {}) },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as Json;
    assertResponseContract({
      method: 'POST',
      path: `/favorites/${path}`,
      status: res.status,
      body: json,
    });
    return { status: res.status, json };
  }

  async function offer(): Promise<string> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier surprise',
      status: 'active',
      favoriteCount: 0,
      isDeleted: false,
    });
    return _id.toHexString();
  }

  async function favoriteCount(offerId: string): Promise<unknown> {
    const doc = await offerModel.collection.findOne({ _id: new Types.ObjectId(offerId) });
    return doc?.['favoriteCount'];
  }

  async function favouritesOfUser(): Promise<Json[]> {
    const rows = await favoriteModel.collection.find({ userId }).toArray();
    return rows;
  }

  // ── POST /favorites/toggle ────────────────────────────────────────────

  describe('POST /favorites/toggle', () => {
    it('takes what the mobile app sends, and toggles back', async () => {
      const id = await offer();
      const body = {
        type: 'offer',
        itemId: id,
        itemName: 'Panier surprise',
        itemImage:
          'https://tftwtest.supabase.co/storage/v1/object/public/uploads/offers/panier.webp',
      };

      const on = await post('toggle', body);
      expect(on.status).toBe(200);
      expect(on.json['data']).toMatchObject({ isFavorite: true });
      expect(await favouritesOfUser()).toEqual([
        expect.objectContaining({
          type: 'offer',
          itemName: body.itemName,
          itemImage: body.itemImage,
          isActive: true,
        }),
      ]);
      expect(await favoriteCount(id)).toBe(1);

      const off = await post('toggle', body);
      expect(off.status).toBe(200);
      expect(off.json['data']).toMatchObject({ isFavorite: false });
      expect(await favoriteCount(id)).toBe(0);
    });

    it.each([
      ['without a name or an image (JSON drops undefined)', {}],
      ['with a null image', { itemImage: null }],
    ])('takes a body %s', async (_case, extra) => {
      const id = await offer();

      const { status, json } = await post('toggle', { type: 'offer', itemId: id, ...extra });

      expect(status).toBe(200);
      expect(json['data']).toMatchObject({ isFavorite: true });
    });

    it.each<[string, (offerId: string) => Json, string, string]>([
      ['an unknown type', id => ({ type: 'banana', itemId: id }), 'type', 'VALIDATION_ENUM'],
      ['no type', id => ({ itemId: id }), 'type', 'VALIDATION_ENUM'],
      [
        'an itemId that is not an ObjectId',
        () => ({ type: 'offer', itemId: 'nope' }),
        'itemId',
        'VALIDATION_ID',
      ],
      ['a numeric itemId', () => ({ type: 'category', itemId: 12345 }), 'itemId', 'VALIDATION_ID'],
      ['no itemId', () => ({ type: 'offer' }), 'itemId', 'VALIDATION_ID'],
      [
        'an operator object for a name',
        id => ({ type: 'offer', itemId: id, itemName: { $gt: '' } }),
        'itemName',
        'VALIDATION_TEXT',
      ],
      [
        'a field the route does not take',
        id => ({ type: 'offer', itemId: id, itemType: 'establishment' }),
        'itemType',
        'VALIDATION_NOT_ALLOWED',
      ],
    ])('answers 400 for %s and writes nothing', async (_case, body, field, code) => {
      const id = await offer();

      const { status, json } = await post('toggle', body(id));

      expect(status).toBe(400);
      expect(json['code']).toBe('VALIDATION_FAILED');
      expect(json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code })]),
      );
      expect(await favouritesOfUser()).toEqual([]);
      expect(await favoriteCount(id)).toBe(0);
    });

    it.each([
      ['en', EN.VALIDATION_ENUM],
      ['fr', FR.VALIDATION_ENUM],
      ['ar', AR.VALIDATION_ENUM],
    ])("says so in the caller's language (%s)", async (lang, message) => {
      const id = await offer();

      const { status, json } = await post('toggle', { type: 'banana', itemId: id }, lang);

      expect(status).toBe(400);
      expect(json).toMatchObject({ code: 'VALIDATION_FAILED', message });
    });
  });

  // ── POST /favorites/bulk/add ──────────────────────────────────────────

  describe('POST /favorites/bulk/add', () => {
    it('takes an array of favourites and adds each', async () => {
      const [a, b] = [await offer(), await offer()];

      const { status, json } = await post('bulk/add', [
        { type: 'offer', itemId: a, itemName: 'A' },
        { type: 'offer', itemId: b, tags: ['bread'] },
      ]);

      expect(status).toBe(201);
      expect(json['data']).toMatchObject({ totalProcessed: 2, successful: 2, failed: 0 });
      expect(await favoriteCount(a)).toBe(1);
      expect(await favoriteCount(b)).toBe(1);
    });

    it('takes an empty array as nothing to add', async () => {
      const { status, json } = await post('bulk/add', []);

      expect(status).toBe(201);
      expect(json['data']).toMatchObject({ totalProcessed: 0, successful: 0, failed: 0 });
    });

    it('takes 50 favourites, the most one request may carry', async () => {
      const items = Array.from({ length: 50 }, () => ({
        type: 'category',
        itemId: new Types.ObjectId().toHexString(),
      }));

      const { status, json } = await post('bulk/add', items);

      expect(status).toBe(201);
      expect(json['data']).toMatchObject({ totalProcessed: 50, successful: 50 });
    }, 60_000);

    it('refuses 51 before adding any', async () => {
      const id = await offer();
      const items = [
        { type: 'offer', itemId: id },
        ...Array.from({ length: 50 }, () => ({
          type: 'category',
          itemId: new Types.ObjectId().toHexString(),
        })),
      ];

      const { status, json } = await post('bulk/add', items, 'fr');

      expect(status).toBe(400);
      expect(json['errors']).toEqual([
        expect.objectContaining({
          field: 'items',
          code: 'VALIDATION_LIST_MAX',
          params: { max: 50 },
          message: FR.VALIDATION_LIST_MAX.replace('{max}', '50'),
        }),
      ]);
      expect(await favouritesOfUser()).toEqual([]);
      expect(await favoriteCount(id)).toBe(0);
    });

    it.each<[string, (offerId: string) => unknown, string, string]>([
      [
        'one item with an unknown type',
        id => [
          { type: 'offer', itemId: id },
          { type: 'banana', itemId: id },
        ],
        'items.1.type',
        'VALIDATION_ENUM',
      ],
      [
        'one item with a malformed itemId',
        id => [
          { type: 'offer', itemId: id },
          { type: 'offer', itemId: 'nope' },
        ],
        'items.1.itemId',
        'VALIDATION_ID',
      ],
      [
        'an item field the route does not take',
        id => [{ type: 'offer', itemId: id, itemType: 'offer' }],
        'items.0.itemType',
        'VALIDATION_NOT_ALLOWED',
      ],
      [
        'an out-of-range nested preference',
        id => [{ type: 'offer', itemId: id, preferences: { maxDistance: 999 } }],
        'items.0.preferences.maxDistance',
        'VALIDATION_MAX',
      ],
      [
        'a single object instead of an array',
        id => ({ type: 'offer', itemId: id }),
        'items',
        'VALIDATION_LIST',
      ],
      ['an array of strings', id => [id], 'items.0', 'VALIDATION_INVALID'],
      ['a null item', () => [null], 'items.0', 'VALIDATION_INVALID'],
    ])('answers 400 for %s and adds none', async (_case, body, field, code) => {
      const id = await offer();

      const { status, json } = await post('bulk/add', body(id));

      expect(status).toBe(400);
      expect(json['code']).toBe('VALIDATION_FAILED');
      expect(json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field, code })]),
      );
      expect(await favouritesOfUser()).toEqual([]);
      expect(await favoriteCount(id)).toBe(0);
    });
  });
});
