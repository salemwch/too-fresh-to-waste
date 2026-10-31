/**
 * `GET /favorites/check/:type/:itemId`, over real HTTP against a real MongoDB
 * replica set, through the production interceptor and exception filter.
 *
 * The app's offer screen shows "Alerts for this offer" for a saved offer: it
 * needs the favourite's id (to `PUT /favorites/:id`) and whether its push
 * alerts are on. So a saved item also answers `favoriteId` and
 * `pushNotifications`; an item not saved still answers `{ isFavorite: false }`
 * alone, exactly as before. Someone else's favourite of the same offer never
 * leaks into the answer.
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

describe('GET /favorites/check - the saved favourite and its push alerts (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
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
      dbName: `favorite_check_preferences_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    const offerModel = connection.model('Offer', OfferSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const listModel = connection.model('FavoriteList', FavoriteListSchema);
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

  async function check(itemId: string, type = FavoriteType.OFFER): Promise<unknown> {
    const res = await fetch(`${base}/favorites/check/${type}/${itemId}`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown };
    assertResponseContract({
      method: 'GET',
      path: `/favorites/check/${type}/${itemId}`,
      status: res.status,
      body: json,
    });
    return json.data;
  }

  /** A stored favourite row; `preferences: undefined` stores none at all. */
  async function saved(
    owner: Types.ObjectId,
    itemId: Types.ObjectId,
    preferences: Record<string, unknown> | undefined,
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await favoriteModel.collection.insertOne({
      _id,
      userId: owner,
      type: FavoriteType.OFFER,
      itemId,
      isActive: true,
      ...(preferences !== undefined && { preferences }),
      ...extra,
    });
    return _id.toHexString();
  }

  it('a saved and muted offer answers its favourite id and pushNotifications false', async () => {
    const offer = new Types.ObjectId();
    const favoriteId = await saved(userId, offer, { pushNotifications: false, emailAlerts: true });

    expect(await check(offer.toHexString())).toEqual({
      isFavorite: true,
      favoriteId,
      pushNotifications: false,
    });
  });

  it('a saved offer with alerts on answers pushNotifications true', async () => {
    const offer = new Types.ObjectId();
    const favoriteId = await saved(userId, offer, { pushNotifications: true });

    expect(await check(offer.toHexString())).toEqual({
      isFavorite: true,
      favoriteId,
      pushNotifications: true,
    });
  });

  it('a favourite stored with no preferences reads as alerts on, the schema default', async () => {
    const offer = new Types.ObjectId();
    const favoriteId = await saved(userId, offer, undefined);

    expect(await check(offer.toHexString())).toEqual({
      isFavorite: true,
      favoriteId,
      pushNotifications: true,
    });
  });

  it('preferences without pushNotifications also read as alerts on', async () => {
    const offer = new Types.ObjectId();
    const favoriteId = await saved(userId, offer, { emailAlerts: false });

    expect(await check(offer.toHexString())).toEqual({
      isFavorite: true,
      favoriteId,
      pushNotifications: true,
    });
  });

  it('an offer not saved answers isFavorite false and nothing else', async () => {
    expect(await check(new Types.ObjectId().toHexString())).toEqual({ isFavorite: false });
  });

  it('a removed (inactive) favourite answers isFavorite false and nothing else', async () => {
    const offer = new Types.ObjectId();
    await saved(userId, offer, { pushNotifications: false }, { isActive: false });

    expect(await check(offer.toHexString())).toEqual({ isFavorite: false });
  });

  it("another user's favourite of the same offer never leaks", async () => {
    const offer = new Types.ObjectId();
    await saved(new Types.ObjectId(), offer, { pushNotifications: false });

    expect(await check(offer.toHexString())).toEqual({ isFavorite: false });

    const mine = await saved(userId, offer, { pushNotifications: true });
    expect(await check(offer.toHexString())).toEqual({
      isFavorite: true,
      favoriteId: mine,
      pushNotifications: true,
    });
  });

  it('the same item saved under another type is not this type', async () => {
    const item = new Types.ObjectId();
    await favoriteModel.collection.insertOne({
      userId,
      type: FavoriteType.ESTABLISHMENT,
      itemId: item,
      isActive: true,
    });

    expect(await check(item.toHexString(), FavoriteType.OFFER)).toEqual({ isFavorite: false });
  });
});
