/**
 * The two favourite reads the app relies on, against a real MongoDB replica set:
 *
 *   GET /favorites/check/:type/:itemId  read before a queued favourite is replayed
 *   GET /favorites/ids                  every heart on screen
 *
 * The app toggles only when the check differs from what the user last asked for
 * (mobile `favoritesService.setFavorite`), so the check has to describe the row
 * the real toggle writes, and a failed read has to fail: it used to be logged
 * and answered as `false`, which made a queued removal look already done and
 * dropped it. The ids read answered a failure with `[]`, which the app takes as
 * "no favourites" and keeps for as long as the ids stay fresh.
 *
 * Rows are written by the real `toggleFavorite`, so the reads and the toggle are
 * held to the same stored shape (ObjectId ids, `isActive`). The controller is
 * called too, for the fields the app reads (`isFavorite`, `ids`); the global
 * interceptor wraps either in the same envelope.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { FavoritesController } from '../favorites.controller';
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

/** A service whose connection is closed: every read fails at once. */
async function unreachableService(): Promise<FavoritesService> {
  const closed = mongoose.createConnection(MONGO_URI, {
    dbName: `favorite_reads_closed_${Date.now()}`,
    serverSelectionTimeoutMS: 8000,
    // Without this the read would wait in Mongoose's buffer, not fail.
    bufferCommands: false,
  });
  await closed.asPromise();
  const service = serviceOn(modelsOn(closed));
  await closed.close();
  return service;
}

describe('Favourite reads - against a real MongoDB replica set', () => {
  let connection: Connection;
  let favorites: FavoritesService;

  const newId = (): string => new Types.ObjectId().toString();

  /** The toggle refuses an item that does not exist, so each case adds a real one. */
  async function live(collection: 'offers' | 'establishments', id = newId()): Promise<string> {
    await connection.collection(collection).insertOne({
      _id: new Types.ObjectId(id),
      isDeleted: false,
      ...(collection === 'offers' ? { favoriteCount: 0 } : {}),
    });
    return id;
  }
  async function liveOffer(): Promise<string> {
    const id = await live('offers');
    return id;
  }

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_reads_${Date.now()}`,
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

  describe('the check', () => {
    it('answers false for an item the user never favourited', async () => {
      expect(await favorites.checkIsFavorite(newId(), FavoriteType.OFFER, newId())).toEqual({
        isFavorite: false,
      });
    });

    it('answers true once the toggle has added it', async () => {
      const [user, offer] = [newId(), await liveOffer()];

      expect(await favorites.toggleFavorite(user, FavoriteType.OFFER, offer)).toBe(true);

      expect((await favorites.checkIsFavorite(user, FavoriteType.OFFER, offer)).isFavorite).toBe(
        true,
      );
    });

    it('answers false once the toggle has removed it, although the row is kept', async () => {
      const [user, offer] = [newId(), await liveOffer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

      expect(await favorites.toggleFavorite(user, FavoriteType.OFFER, offer)).toBe(false);

      expect((await favorites.checkIsFavorite(user, FavoriteType.OFFER, offer)).isFavorite).toBe(
        false,
      );
      const row = await connection.collection('favorites').findOne({
        userId: new Types.ObjectId(user),
        itemId: new Types.ObjectId(offer),
      });
      expect(row).toMatchObject({ isActive: false });
    });

    it('answers true again when a removed favourite is added back', async () => {
      const [user, offer] = [newId(), await liveOffer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

      await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

      expect((await favorites.checkIsFavorite(user, FavoriteType.OFFER, offer)).isFavorite).toBe(
        true,
      );
    });

    it("does not answer for someone else's favourite", async () => {
      const [owner, other, offer] = [newId(), newId(), await liveOffer()];
      await favorites.toggleFavorite(owner, FavoriteType.OFFER, offer);

      expect((await favorites.checkIsFavorite(other, FavoriteType.OFFER, offer)).isFavorite).toBe(
        false,
      );
    });

    it('does not take a favourite of one type for another with the same id', async () => {
      const [user, id] = [newId(), await live('establishments')];
      await favorites.toggleFavorite(user, FavoriteType.ESTABLISHMENT, id);

      expect((await favorites.checkIsFavorite(user, FavoriteType.OFFER, id)).isFavorite).toBe(
        false,
      );
      expect(
        (await favorites.checkIsFavorite(user, FavoriteType.ESTABLISHMENT, id)).isFavorite,
      ).toBe(true);
    });

    it('answers the app as { isFavorite, favoriteId, pushNotifications }', async () => {
      const [user, offer] = [newId(), await liveOffer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

      const controller = new FavoritesController(favorites);

      // The row the real toggle writes: alerts on by default.
      expect(await controller.checkIsFavorite(user, FavoriteType.OFFER, offer)).toEqual({
        isFavorite: true,
        favoriteId: expect.stringMatching(/^[a-f0-9]{24}$/),
        pushNotifications: true,
      });
    });

    it('fails when the database cannot answer, instead of answering false', async () => {
      const unreachable = await unreachableService();

      await expect(
        unreachable.checkIsFavorite(newId(), FavoriteType.OFFER, newId()),
      ).rejects.toThrow();
    });
  });

  describe('the ids', () => {
    it("lists the user's active offer favourites only", async () => {
      const [user, other] = [newId(), newId()];
      const [kept, removed, othersOffer] = [
        await liveOffer(),
        await liveOffer(),
        await liveOffer(),
      ];
      const shop = await live('establishments');
      await favorites.toggleFavorite(user, FavoriteType.OFFER, kept);
      await favorites.toggleFavorite(user, FavoriteType.OFFER, removed);
      await favorites.toggleFavorite(user, FavoriteType.OFFER, removed);
      await favorites.toggleFavorite(user, FavoriteType.ESTABLISHMENT, shop);
      await favorites.toggleFavorite(other, FavoriteType.OFFER, othersOffer);

      expect(await favorites.getUserFavoriteOfferIds(user)).toEqual([kept]);
    });

    it('answers an empty list for a user with no favourites', async () => {
      expect(await favorites.getUserFavoriteOfferIds(newId())).toEqual([]);
    });

    it('answers the app with the ids under data.ids, the field it reads', async () => {
      const [user, offer] = [newId(), await liveOffer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offer);

      const controller = new FavoritesController(favorites);

      expect(await controller.getUserFavoriteIds(user)).toMatchObject({ data: { ids: [offer] } });
    });

    it('fails when the database cannot answer, instead of answering an empty list', async () => {
      const unreachable = await unreachableService();

      await expect(unreachable.getUserFavoriteOfferIds(newId())).rejects.toThrow();
    });
  });
});
