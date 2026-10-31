/**
 * Every way a favourite is added or removed, against a real MongoDB replica set.
 *
 *   POST   /favorites                     addFavorite (also reactivates a removed row)
 *   POST   /favorites/toggle              toggleFavorite
 *   DELETE /favorites/:id                 removeFavorite
 *   DELETE /favorites/item/:type/:itemId  removeFavoriteByItem
 *   PUT    /favorites/:id { isActive }    updateFavorite
 *
 * Two rules hold on every one of them:
 *
 * 1. An offer or establishment that does not exist, or was deleted
 *    (`isDeleted`), cannot be added - with the code the rest of the API uses
 *    for it (OFFER_NOT_FOUND / ESTABLISHMENT_NOT_FOUND). Removing is never
 *    refused, so a user can clear a favourite whose item has gone.
 * 2. `offer.favoriteCount` moves once per real change, so it always equals the
 *    offer's active favourites. It used to be counted in two places: inside
 *    the toggle's transaction, and by the offers module's listener of
 *    `favorite.added` / `favorite.removed`. The toggle's event carried no
 *    offerId, so the listener skipped it; the other paths relied on the
 *    listener, which missed a reactivation, a removal by item and a PUT, and
 *    counted a second removal of the same favourite twice. FavoritesService
 *    is now the only writer, inside each change's transaction, and that
 *    listener is gone; every count below is read as soon as the call returns.
 *    (With the old listener wired in through EventEmitter2, 19 of these cases
 *    failed on the code before this fix.)
 *
 * The events are recorded rather than delivered: nothing listens to them now.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { HttpException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FAVORITE_REMOVED_EVENT } from '../../common/events/favorite.events';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { FavoritesService } from '../favorites.service';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema, FavoriteType } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();

describe('Favourite writes - against a real MongoDB replica set', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let offerModel: Model<never>;
  let establishmentModel: Model<never>;
  let favorites: FavoritesService;
  const emitted: Array<[string, Record<string, unknown>]> = [];

  const newId = (): string => new Types.ObjectId().toString();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_writes_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<never>;
    const listModel = connection.model(
      'FavoriteList',
      FavoriteListSchema,
    ) as unknown as Model<never>;
    // Built before any transaction runs: an index build takes the collection
    // lock a transaction then waits on. The unique (userId, itemId, type)
    // index is also what the toggle's upsert relies on.
    for (const m of [favoriteModel, offerModel, establishmentModel, listModel]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    favorites = new FavoritesService(
      favoriteModel as never,
      listModel as never,
      offerModel as never,
      establishmentModel as never,
      {
        emit: jest.fn(async (name: string, payload: Record<string, unknown>) => {
          emitted.push([name, payload]);
          await Promise.resolve();
        }),
      } as never,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    emitted.length = 0;
  });

  // ── fixtures ────────────────────────────────────────────────────────────

  async function offer(fields: Record<string, unknown> = {}): Promise<string> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier surprise',
      status: 'active',
      favoriteCount: 0,
      isDeleted: false,
      ...fields,
    });
    return _id.toString();
  }

  async function deletedOffer(): Promise<string> {
    const id = await offer({ isDeleted: true, deletedAt: new Date() });
    return id;
  }

  async function deleteOffer(id: string): Promise<void> {
    await offerModel.collection.updateOne(
      { _id: new Types.ObjectId(id) },
      { $set: { isDeleted: true, deletedAt: new Date() } },
    );
  }

  async function establishment(fields: Record<string, unknown> = {}): Promise<string> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      name: 'Boulangerie',
      status: 'active',
      isDeleted: false,
      ...fields,
    });
    return _id.toString();
  }

  /** Read raw: a deleted offer is hidden from Mongoose finds. */
  async function favoriteCount(offerId: string): Promise<unknown> {
    const doc = await offerModel.collection.findOne({ _id: new Types.ObjectId(offerId) });
    return doc?.['favoriteCount'];
  }

  async function activeFavourites(itemId: string): Promise<number> {
    const n = await favoriteModel.collection.countDocuments({
      itemId: new Types.ObjectId(itemId),
      isActive: true,
    });
    return n;
  }

  async function row(user: string, itemId: string): Promise<Record<string, unknown> | null> {
    const doc = await favoriteModel.collection.findOne({
      userId: new Types.ObjectId(user),
      itemId: new Types.ObjectId(itemId),
    });
    return doc;
  }

  async function refusal(work: Promise<unknown>): Promise<{ status: number; code: unknown }> {
    try {
      await work;
    } catch (error) {
      if (error instanceof HttpException) {
        return {
          status: error.getStatus(),
          code: (error.getResponse() as { code?: unknown }).code,
        };
      }
      throw error;
    }
    throw new Error('expected the write to be refused');
  }

  async function add(user: string, type: FavoriteType, itemId: string) {
    const saved = await favorites.addFavorite(user, { type, itemId });
    return saved;
  }

  /** The count and the active rows, which must agree after every write. */
  async function expectCount(offerId: string, expected: number): Promise<void> {
    expect(await favoriteCount(offerId)).toBe(expected);
    expect(await activeFavourites(offerId)).toBe(expected);
  }

  // ── 1. a deleted or missing item cannot be added ─────────────────────────

  describe('adding an offer that is gone', () => {
    it.each([
      ['does not exist', () => newId()],
      ['was deleted', deletedOffer],
    ])('is refused by the toggle when the offer %s', async (_case, makeOffer) => {
      const [user, offerId] = [newId(), await makeOffer()];

      expect(await refusal(favorites.toggleFavorite(user, FavoriteType.OFFER, offerId))).toEqual({
        status: 404,
        code: 'OFFER_NOT_FOUND',
      });
      expect(await row(user, offerId)).toBeNull();
    });

    it.each([
      ['does not exist', () => newId()],
      ['was deleted', deletedOffer],
    ])('is refused by POST /favorites when the offer %s', async (_case, makeOffer) => {
      const [user, offerId] = [newId(), await makeOffer()];

      expect(await refusal(add(user, FavoriteType.OFFER, offerId))).toEqual({
        status: 404,
        code: 'OFFER_NOT_FOUND',
      });
      expect(await row(user, offerId)).toBeNull();
    });

    it('is refused when a removed favourite is toggled back on after the offer was deleted', async () => {
      const [user, offerId] = [newId(), await offer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);
      await deleteOffer(offerId);

      expect(await refusal(favorites.toggleFavorite(user, FavoriteType.OFFER, offerId))).toEqual({
        status: 404,
        code: 'OFFER_NOT_FOUND',
      });
      expect(await row(user, offerId)).toMatchObject({ isActive: false });
    });

    it('is refused when POST /favorites would bring back a removed favourite of a deleted offer', async () => {
      const [user, offerId] = [newId(), await offer()];
      const saved = await add(user, FavoriteType.OFFER, offerId);
      await favorites.removeFavorite(user, saved._id.toString());
      await deleteOffer(offerId);

      expect(await refusal(add(user, FavoriteType.OFFER, offerId))).toMatchObject({
        code: 'OFFER_NOT_FOUND',
      });
      expect(await row(user, offerId)).toMatchObject({ isActive: false });
    });

    it('is refused when PUT /favorites/:id turns a favourite of a deleted offer back on', async () => {
      const [user, offerId] = [newId(), await offer()];
      const saved = await add(user, FavoriteType.OFFER, offerId);
      await favorites.updateFavorite(user, saved._id.toString(), { isActive: false });
      await deleteOffer(offerId);

      expect(
        await refusal(favorites.updateFavorite(user, saved._id.toString(), { isActive: true })),
      ).toMatchObject({ code: 'OFFER_NOT_FOUND' });
      expect(await row(user, offerId)).toMatchObject({ isActive: false });
    });

    it('announces nothing when it refuses', async () => {
      const [user, offerId] = [newId(), await deletedOffer()];
      await refusal(favorites.toggleFavorite(user, FavoriteType.OFFER, offerId));
      await refusal(add(user, FavoriteType.OFFER, offerId));

      expect(emitted).toEqual([]);
    });
  });

  describe('removing the favourite of an offer that was deleted since', () => {
    it.each([
      [
        'the toggle',
        async (user: string, offerId: string) => {
          await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);
        },
      ],
      [
        'DELETE /favorites/item/:type/:itemId',
        async (user: string, offerId: string) => {
          await favorites.removeFavoriteByItem(user, FavoriteType.OFFER, offerId);
        },
      ],
    ])('works through %s and takes it out of the count', async (_case, remove) => {
      const [user, offerId] = [newId(), await offer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);
      await deleteOffer(offerId);

      await remove(user, offerId);

      expect(await row(user, offerId)).toMatchObject({ isActive: false });
      await expectCount(offerId, 0);
    });

    it('works through DELETE /favorites/:id', async () => {
      const [user, offerId] = [newId(), await offer()];
      const saved = await add(user, FavoriteType.OFFER, offerId);
      await deleteOffer(offerId);

      await favorites.removeFavorite(user, saved._id.toString());

      expect(await row(user, offerId)).toMatchObject({ isActive: false });
      await expectCount(offerId, 0);
    });
  });

  describe('establishments', () => {
    it.each([
      ['does not exist', () => newId()],
      [
        'was deleted',
        async () => {
          const id = await establishment({ isDeleted: true, deletedAt: new Date() });
          return id;
        },
      ],
    ])('refuses to add one that %s', async (_case, makeEstablishment) => {
      const [user, shop] = [newId(), await makeEstablishment()];

      expect(
        await refusal(favorites.toggleFavorite(user, FavoriteType.ESTABLISHMENT, shop)),
      ).toEqual({ status: 404, code: 'ESTABLISHMENT_NOT_FOUND' });
      expect(await refusal(add(user, FavoriteType.ESTABLISHMENT, shop))).toEqual({
        status: 404,
        code: 'ESTABLISHMENT_NOT_FOUND',
      });
      expect(await row(user, shop)).toBeNull();
    });

    it('lets a favourite of a since-deleted establishment be removed', async () => {
      const [user, shop] = [newId(), await establishment()];
      await favorites.toggleFavorite(user, FavoriteType.ESTABLISHMENT, shop);
      await establishmentModel.collection.updateOne(
        { _id: new Types.ObjectId(shop) },
        { $set: { isDeleted: true } },
      );

      expect(await favorites.toggleFavorite(user, FavoriteType.ESTABLISHMENT, shop)).toBe(false);
      expect(await row(user, shop)).toMatchObject({ isActive: false });
    });
  });

  // A category has no collection to look in: nothing to refuse against.
  it('still adds a category favourite', async () => {
    const [user, category] = [newId(), newId()];

    expect(await favorites.toggleFavorite(user, FavoriteType.CATEGORY, category)).toBe(true);
  });

  // ── 2. favoriteCount moves once per real change ──────────────────────────

  describe('favoriteCount', () => {
    it('follows add, toggle on, toggle off and remove', async () => {
      const [a, b, offerId] = [newId(), newId(), await offer()];

      const saved = await add(a, FavoriteType.OFFER, offerId);
      await expectCount(offerId, 1);

      await favorites.toggleFavorite(b, FavoriteType.OFFER, offerId);
      await expectCount(offerId, 2);

      await favorites.toggleFavorite(b, FavoriteType.OFFER, offerId);
      await expectCount(offerId, 1);

      await favorites.removeFavorite(a, saved._id.toString());
      await expectCount(offerId, 0);
    });

    it('is back where it started after the same toggle is sent twice', async () => {
      const [user, offerId] = [newId(), await offer()];

      expect(await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId)).toBe(true);
      expect(await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId)).toBe(false);

      await expectCount(offerId, 0);
    });

    it('applies the same toggle arriving twice at once as two toggles, counted once each', async () => {
      const [user, offerId] = [newId(), await offer()];

      // The second write conflicts with the first; the transaction is retried
      // and then sees the first one's favourite, so it removes it.
      const results = await Promise.all([
        favorites.toggleFavorite(user, FavoriteType.OFFER, offerId),
        favorites.toggleFavorite(user, FavoriteType.OFFER, offerId),
      ]);

      expect([...results].sort()).toEqual([false, true]);
      await expectCount(offerId, 0);
    });

    it('counts a removed favourite again when POST /favorites brings it back', async () => {
      const [user, offerId] = [newId(), await offer()];
      const saved = await add(user, FavoriteType.OFFER, offerId);
      await favorites.removeFavorite(user, saved._id.toString());
      await expectCount(offerId, 0);

      await add(user, FavoriteType.OFFER, offerId);

      await expectCount(offerId, 1);
    });

    it('counts a removal by item', async () => {
      const [user, offerId] = [newId(), await offer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);

      await favorites.removeFavoriteByItem(user, FavoriteType.OFFER, offerId);

      await expectCount(offerId, 0);
    });

    it('counts the same removal once when it is sent twice', async () => {
      const [a, b, offerId] = [newId(), newId(), await offer()];
      await add(b, FavoriteType.OFFER, offerId);
      const saved = await add(a, FavoriteType.OFFER, offerId);

      await favorites.removeFavorite(a, saved._id.toString());
      await favorites.removeFavorite(a, saved._id.toString());
      await expect(
        favorites.removeFavoriteByItem(a, FavoriteType.OFFER, offerId),
      ).resolves.toBeUndefined();

      await expectCount(offerId, 1);
    });

    it('counts each change made through PUT /favorites/:id', async () => {
      const [user, offerId] = [newId(), await offer()];
      const saved = await add(user, FavoriteType.OFFER, offerId);

      await favorites.updateFavorite(user, saved._id.toString(), { isActive: false });
      await expectCount(offerId, 0);

      await favorites.updateFavorite(user, saved._id.toString(), { isActive: false });
      await expectCount(offerId, 0);

      await favorites.updateFavorite(user, saved._id.toString(), { isActive: true });
      await expectCount(offerId, 1);
    });

    it('does not move when the favourite is already there', async () => {
      const [user, offerId] = [newId(), await offer()];
      await add(user, FavoriteType.OFFER, offerId);

      expect(await refusal(add(user, FavoriteType.OFFER, offerId))).toEqual({
        status: 409,
        code: 'FAVORITE_ALREADY_ADDED',
      });

      await expectCount(offerId, 1);
    });

    it('never goes below zero for a count that was already short', async () => {
      // An active favourite the count never saw: drift from before this fix.
      const [user, offerId] = [newId(), await offer()];
      await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);
      await offerModel.collection.updateOne(
        { _id: new Types.ObjectId(offerId) },
        { $set: { favoriteCount: 0 } },
      );

      await favorites.toggleFavorite(user, FavoriteType.OFFER, offerId);

      expect(await favoriteCount(offerId)).toBe(0);
    });
  });

  // ── the events carry what a listener needs ───────────────────────────────

  describe('events', () => {
    it('announce every add and removal once, with the type and the item', async () => {
      const [a, b, offerId] = [newId(), newId(), await offer()];

      const saved = await add(a, FavoriteType.OFFER, offerId);
      await favorites.toggleFavorite(b, FavoriteType.OFFER, offerId);
      await favorites.toggleFavorite(b, FavoriteType.OFFER, offerId);
      await favorites.updateFavorite(a, saved._id.toString(), { isActive: false });
      await favorites.updateFavorite(a, saved._id.toString(), { isActive: true });
      await favorites.removeFavoriteByItem(a, FavoriteType.OFFER, offerId);

      const item = { type: FavoriteType.OFFER, itemId: offerId };
      expect(emitted).toEqual([
        ['favorite.added', expect.objectContaining({ ...item, userId: a })],
        ['favorite.added', expect.objectContaining({ ...item, userId: b })],
        [FAVORITE_REMOVED_EVENT, expect.objectContaining({ ...item, userId: b })],
        [FAVORITE_REMOVED_EVENT, expect.objectContaining({ ...item, userId: a })],
        ['favorite.added', expect.objectContaining({ ...item, userId: a })],
        [FAVORITE_REMOVED_EVENT, expect.objectContaining({ ...item, userId: a })],
      ]);
      for (const [, payload] of emitted) {
        expect(payload['favoriteId']).toEqual(expect.any(String));
      }
    });

    it('announce nothing for a removal that changes nothing', async () => {
      const [user, offerId] = [newId(), await offer()];
      const saved = await add(user, FavoriteType.OFFER, offerId);
      await favorites.removeFavorite(user, saved._id.toString());
      emitted.length = 0;

      await favorites.removeFavorite(user, saved._id.toString());

      expect(emitted).toEqual([]);
    });
  });
});
