/**
 * Turning back on a favourite the account-closure cascade switched off, by
 * the owner rather than by the restore, against a real MongoDB replica set.
 *
 * It happens when the person is active again but `admin.user.restored` was
 * never processed: the add, the toggle and a PUT `isActive: true` all reach
 * the switched-off row. Two kinds of row exist:
 *
 * - closed by the cascade since 2026-10-23: `cascadeCountReleased: true`, the
 *   offer's count was taken down, so turning it on adds one;
 * - closed by the cascade before that: the reason without the mark, the count
 *   was never taken down, so turning it on must not add one again.
 *
 * Either way the row loses both marks, so a restore arriving later leaves it
 * alone - in particular one the person has removed again since.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import type { AddFavoriteDto, UpdateFavoriteDto } from '../dto/favorite.dto';
import { FavoritesService } from '../favorites.service';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema, FavoriteType } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();
const REASON = 'user_account_deleted';

type Row = Record<string, unknown>;

describe('Re-adding a favourite the account closure switched off (real MongoDB replica set)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let offerModel: Model<never>;
  let favorites: FavoritesService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_readd_after_closure_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const listModel = connection.model(
      'FavoriteList',
      FavoriteListSchema,
    ) as unknown as Model<never>;
    const establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<never>;
    // Before any transaction: an index build takes a lock a transaction waits on.
    for (const m of [favoriteModel, listModel, offerModel, establishmentModel]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    favorites = new FavoritesService(
      favoriteModel as never,
      listModel as never,
      offerModel as never,
      establishmentModel as never,
      { emit: jest.fn().mockResolvedValue(undefined) } as never,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ── fixtures ────────────────────────────────────────────────────────────

  async function offer(): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier surprise',
      status: 'active',
      isActive: true,
      favoriteCount: 0,
      isDeleted: false,
    });
    return _id;
  }

  /** An active favourite, counted on its offer, as the API leaves it. */
  async function favourite(
    userId: Types.ObjectId,
    itemId: Types.ObjectId,
  ): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await favoriteModel.collection.insertOne({
      _id,
      userId,
      type: FavoriteType.OFFER,
      itemId,
      isActive: true,
      addedAt: new Date(),
    });
    await offerModel.collection.updateOne({ _id: itemId }, { $inc: { favoriteCount: 1 } });
    return _id;
  }

  async function count(offerId: Types.ObjectId): Promise<unknown> {
    const doc = await offerModel.collection.findOne({ _id: offerId });
    return doc?.['favoriteCount'];
  }

  async function row(id: Types.ObjectId): Promise<Row | null> {
    const doc = await favoriteModel.collection.findOne({ _id: id });
    return doc;
  }

  /** The two cascades, as each left the person's favourites and the counts. */
  const closures: ReadonlyArray<[string, (user: Types.ObjectId) => Promise<void>, number]> = [
    [
      'the current cascade (count taken down, marked)',
      async user => {
        await favorites.closeAccountFavorites(String(user));
      },
      1,
    ],
    [
      'the cascade before 2026-10-23 (count left up, no mark)',
      async user => {
        await favoriteModel.collection.updateMany(
          { userId: user, isActive: true },
          { $set: { isActive: false, deactivationReason: REASON } },
        );
      },
      0,
    ],
  ];

  /** The three ways the owner turns a favourite back on. */
  const reAdds: ReadonlyArray<
    [string, (user: Types.ObjectId, item: Types.ObjectId, id: Types.ObjectId) => Promise<void>]
  > = [
    [
      'addFavorite',
      async (user, item) => {
        await favorites.addFavorite(String(user), {
          type: FavoriteType.OFFER,
          itemId: String(item),
        } as AddFavoriteDto);
      },
    ],
    [
      'toggleFavorite',
      async (user, item) => {
        await favorites.toggleFavorite(String(user), FavoriteType.OFFER, String(item));
      },
    ],
    [
      'updateFavorite isActive: true',
      async (user, _item, id) => {
        await favorites.updateFavorite(String(user), String(id), {
          isActive: true,
        } as UpdateFavoriteDto);
      },
    ],
  ];

  describe.each(closures)('a favourite switched off by %s', (_closure, close, takenDown) => {
    /** The person's favourite and someone else's, both on one offer: count 2. */
    async function closed(): Promise<{
      user: Types.ObjectId;
      item: Types.ObjectId;
      id: Types.ObjectId;
    }> {
      const user = new Types.ObjectId();
      const item = await offer();
      const id = await favourite(user, item);
      await favourite(new Types.ObjectId(), item);
      await close(user);
      expect(await count(item)).toBe(2 - takenDown);
      expect(await row(id)).toMatchObject({ isActive: false, deactivationReason: REASON });
      return { user, item, id };
    }

    it.each(reAdds)('%s counts it once and clears the marks', async (_path, reAdd) => {
      const { user, item, id } = await closed();

      await reAdd(user, item, id);

      expect(await count(item)).toBe(2);
      const back = await row(id);
      expect(back).toMatchObject({ isActive: true });
      expect(back).not.toHaveProperty('deactivationReason');
      expect(back).not.toHaveProperty('cascadeCountReleased');
    });

    it.each(reAdds)('%s, then a late restore: nothing moves', async (_path, reAdd) => {
      const { user, item, id } = await closed();
      await reAdd(user, item, id);

      await favorites.reopenAccountFavorites(String(user));

      expect(await row(id)).toMatchObject({ isActive: true });
      expect(await count(item)).toBe(2);
    });

    it.each(reAdds)(
      '%s, removed again, then a late restore: it stays removed',
      async (_path, reAdd) => {
        const { user, item, id } = await closed();
        await reAdd(user, item, id);
        await favorites.removeFavorite(String(user), String(id));
        expect(await count(item)).toBe(1);

        await favorites.reopenAccountFavorites(String(user));

        expect(await row(id)).toMatchObject({ isActive: false });
        expect(await count(item)).toBe(1);
      },
    );
  });
});
