/**
 * GET /favorites/check/:type/:itemId, against a real MongoDB replica set.
 *
 * The app reads this before it replays a favourite queued offline, and toggles
 * only when the answer differs from what the user last asked for (mobile
 * `favoritesService.setFavorite`). So the answer has to describe the row the
 * real toggle writes, and a failed read has to fail: it used to be logged and
 * answered as `false`, which made a queued removal look already done and
 * dropped it.
 *
 * Rows are written by the real `toggleFavorite`, so the check and the toggle
 * are held to the same stored shape (ObjectId ids, `isActive`).
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { FavoritesService } from '../favorites.service';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema, FavoriteType } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();

function modelsOn(connection: Connection): Model<never>[] {
  return [
    connection.model('Favorite', FavoriteSchema),
    connection.model('FavoriteList', FavoriteListSchema),
    connection.model('Offer', OfferSchema),
    connection.model('Establishment', EstablishmentSchema),
  ] as unknown as Model<never>[];
}

function serviceOn(models: Model<never>[]): FavoritesService {
  const [favorite, list, offer, establishment] = models;
  return new FavoritesService(
    favorite as never,
    list as never,
    offer as never,
    establishment as never,
    { emit: jest.fn().mockResolvedValue(undefined) } as never,
  );
}

describe('Favourite check - against a real MongoDB replica set', () => {
  let connection: Connection;
  let favorites: FavoritesService;

  const newId = (): string => new Types.ObjectId().toString();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_check_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const models = modelsOn(connection);
    // Built before the toggle runs: an index build in the background takes the
    // collection lock the toggle's transaction then waits 5 ms for. The unique
    // (userId, itemId, type) index is also what the toggle's upsert relies on.
    for (const m of models) {
      await m.createCollection();
      await m.syncIndexes();
    }
    favorites = serviceOn(models);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('answers false for an item the user never favourited', async () => {
    expect(await favorites.checkIsFavorite(newId(), FavoriteType.OFFER, newId())).toBe(false);
  });

  it('answers true once the toggle has added it', async () => {
    const [user, offer] = [newId(), newId()];

    expect(await favorites.toggleFavorite(user, FavoriteType.OFFER, offer)).toBe(true);

    expect(await favorites.checkIsFavorite(user, FavoriteType.OFFER, offer)).toBe(true);
  });

  it('answers false once the toggle has removed it, although the row is kept', async () => {
    const [user, offer] = [newId(), newId()];
    await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

    expect(await favorites.toggleFavorite(user, FavoriteType.OFFER, offer)).toBe(false);

    expect(await favorites.checkIsFavorite(user, FavoriteType.OFFER, offer)).toBe(false);
    const row = await connection.collection('favorites').findOne({
      userId: new Types.ObjectId(user),
      itemId: new Types.ObjectId(offer),
    });
    expect(row).toMatchObject({ isActive: false });
  });

  it('answers true again when a removed favourite is added back', async () => {
    const [user, offer] = [newId(), newId()];
    await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);
    await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

    await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

    expect(await favorites.checkIsFavorite(user, FavoriteType.OFFER, offer)).toBe(true);
  });

  it("does not answer for someone else's favourite", async () => {
    const [owner, other, offer] = [newId(), newId(), newId()];
    await favorites.toggleFavorite(owner, FavoriteType.OFFER, offer);

    expect(await favorites.checkIsFavorite(other, FavoriteType.OFFER, offer)).toBe(false);
  });

  it('does not take a favourite of one type for another with the same id', async () => {
    const [user, id] = [newId(), newId()];
    await favorites.toggleFavorite(user, FavoriteType.ESTABLISHMENT, id);

    expect(await favorites.checkIsFavorite(user, FavoriteType.OFFER, id)).toBe(false);
    expect(await favorites.checkIsFavorite(user, FavoriteType.ESTABLISHMENT, id)).toBe(true);
  });

  it('fails when the database cannot answer, instead of answering false', async () => {
    const closed = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_check_closed_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      // Without this the read would wait in Mongoose's buffer, not fail.
      bufferCommands: false,
    });
    await closed.asPromise();
    const unreachable = serviceOn(modelsOn(closed));
    await closed.close();

    await expect(
      unreachable.checkIsFavorite(newId(), FavoriteType.OFFER, newId()),
    ).rejects.toThrow();
  });
});
