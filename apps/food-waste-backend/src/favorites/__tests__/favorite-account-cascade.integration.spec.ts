/**
 * Closing and reopening an account keeps `offer.favoriteCount` right, against
 * a real MongoDB replica set.
 *
 * `admin.user.deleted` switches off the person's active favourites and
 * `admin.user.restored` brings back what that switched off
 * (`deactivationReason`). Neither moved the offers' counts, so while the
 * account was closed every offer it had favourited counted one favourite too
 * many; `favoriteCount` must equal the offer's active favourites, as every
 * other path keeps it (favorite-writes.integration.spec.ts).
 *
 * Now each count moves once per favourite that actually changes: aggregated
 * per offer, one bulkWrite, in the same transaction as the favourites, never
 * below 0. A favourite switched off by the cascade before it counted carries
 * no `cascadeCountReleased` mark: its count was never taken down, so its
 * restore does not put it back up.
 *
 * Establishments carry no favoriteCount; their favourites only switch.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { FavoritesService } from '../favorites.service';
import { AdminUserEventsListener } from '../listeners/admin-user-events.listener';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema, FavoriteType } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();
const REASON = 'user_account_deleted';

type Row = Record<string, unknown>;

describe('Account closure and favoriteCount (real MongoDB replica set)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let listModel: Model<never>;
  let offerModel: Model<never>;
  let establishmentModel: Model<never>;
  let listener: AdminUserEventsListener;
  const bus = { emit: jest.fn().mockResolvedValue(undefined) };

  const deleted = (id: Types.ObjectId): AdminUserDeletedEvent =>
    new AdminUserDeletedEvent(String(id), 'admin-1', 'admin@test.tn', false, 'test');
  const restored = (id: Types.ObjectId): AdminUserRestoredEvent =>
    new AdminUserRestoredEvent(String(id), 'admin-1', 'admin@test.tn');

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_account_cascade_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    listModel = connection.model('FavoriteList', FavoriteListSchema) as unknown as Model<never>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<never>;
    // Before any transaction: an index build takes a lock a transaction waits on.
    for (const m of [favoriteModel, listModel, offerModel, establishmentModel]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    const favorites = new FavoritesService(
      favoriteModel as never,
      listModel as never,
      offerModel as never,
      establishmentModel as never,
      bus as never,
    );
    listener = new AdminUserEventsListener(favorites);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ── fixtures ────────────────────────────────────────────────────────────

  async function offer(fields: Row = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier surprise',
      status: 'active',
      favoriteCount: 0,
      isDeleted: false,
      ...fields,
    });
    return _id;
  }

  /** A favourite as the API leaves it: an active one counted on its offer. */
  async function favourite(
    userId: Types.ObjectId,
    itemId: Types.ObjectId,
    fields: Row = {},
    type: FavoriteType = FavoriteType.OFFER,
  ): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const row = { _id, userId, type, itemId, isActive: true, addedAt: new Date(), ...fields };
    await favoriteModel.collection.insertOne(row);
    if (type === FavoriteType.OFFER && row.isActive === true) {
      await offerModel.collection.updateOne({ _id: itemId }, { $inc: { favoriteCount: 1 } });
    }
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

  // ── the cases ───────────────────────────────────────────────────────────

  it('takes a closed account out of every count, and puts it back when it is reopened', async () => {
    const [closing, other] = [new Types.ObjectId(), new Types.ObjectId()];
    const [shared, own] = [await offer(), await offer()];
    await favourite(closing, shared);
    await favourite(other, shared);
    await favourite(closing, own);
    expect([await count(shared), await count(own)]).toEqual([2, 1]);

    await listener.handleUserDeletedLegacy(deleted(closing));

    // The other person's favourite still counts.
    expect([await count(shared), await count(own)]).toEqual([1, 0]);
    expect(await favoriteModel.collection.countDocuments({ userId: closing, isActive: true })).toBe(
      0,
    );

    await listener.handleUserRestoredLegacy(restored(closing));

    expect([await count(shared), await count(own)]).toEqual([2, 1]);
    expect(await favoriteModel.collection.countDocuments({ userId: closing, isActive: true })).toBe(
      2,
    );
    expect(
      await favoriteModel.collection.countDocuments({
        userId: closing,
        $or: [
          { deactivationReason: { $exists: true } },
          { cascadeCountReleased: { $exists: true } },
        ],
      }),
    ).toBe(0);
  });

  it('closing and reopening an account announce no favourite removal or addition (plan 1C outcomes)', async () => {
    const user = new Types.ObjectId();
    await favourite(user, await offer());
    bus.emit.mockClear();

    await listener.handleUserDeletedLegacy(deleted(user));
    await listener.handleUserRestoredLegacy(restored(user));

    expect(bus.emit).not.toHaveBeenCalled();
  });

  it('counts two people favouriting the same offer separately when both close', async () => {
    const [a, b] = [new Types.ObjectId(), new Types.ObjectId()];
    const item = await offer();
    await favourite(a, item);
    await favourite(b, item);

    await listener.handleUserDeletedLegacy(deleted(a));
    expect(await count(item)).toBe(1);
    await listener.handleUserDeletedLegacy(deleted(b));
    expect(await count(item)).toBe(0);

    await listener.handleUserRestoredLegacy(restored(b));
    expect(await count(item)).toBe(1);
    await listener.handleUserRestoredLegacy(restored(a));
    expect(await count(item)).toBe(2);
  });

  it('leaves the count of a favourite the person had removed themselves', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    const removed = await favourite(user, item, { isActive: false });
    await favourite(new Types.ObjectId(), item);
    expect(await count(item)).toBe(1);

    await listener.handleUserDeletedLegacy(deleted(user));
    expect(await count(item)).toBe(1);

    await listener.handleUserRestoredLegacy(restored(user));
    expect(await count(item)).toBe(1);
    expect(await row(removed)).toMatchObject({ isActive: false });
  });

  it('moves each count once when the same event arrives twice in a row', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    await favourite(user, item);
    await favourite(new Types.ObjectId(), item);

    await listener.handleUserDeletedLegacy(deleted(user));
    await listener.handleUserDeletedLegacy(deleted(user));
    expect(await count(item)).toBe(1);

    await listener.handleUserRestoredLegacy(restored(user));
    await listener.handleUserRestoredLegacy(restored(user));
    expect(await count(item)).toBe(2);
  });

  it('moves each count once when the same event is delivered twice at once', async () => {
    const user = new Types.ObjectId();
    const items = [await offer(), await offer(), await offer()];
    for (const item of items) {
      await favourite(user, item);
      await favourite(new Types.ObjectId(), item);
    }

    await Promise.all([
      listener.handleUserDeletedLegacy(deleted(user)),
      listener.handleUserDeletedLegacy(deleted(user)),
    ]);
    expect(await Promise.all(items.map(count))).toEqual([1, 1, 1]);

    await Promise.all([
      listener.handleUserRestoredLegacy(restored(user)),
      listener.handleUserRestoredLegacy(restored(user)),
    ]);
    expect(await Promise.all(items.map(count))).toEqual([2, 2, 2]);
  });

  it('never takes a count below 0', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    await favourite(user, item);
    // A count kept short before the counting was fixed.
    await offerModel.collection.updateOne({ _id: item }, { $set: { favoriteCount: 0 } });

    await listener.handleUserDeletedLegacy(deleted(user));

    expect(await count(item)).toBe(0);
  });

  it('counts the favourite of an offer deleted since, so a restored offer stays right', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    await favourite(user, item);
    await offerModel.collection.updateOne(
      { _id: item },
      { $set: { isDeleted: true, deletedAt: new Date() } },
    );

    await listener.handleUserDeletedLegacy(deleted(user));
    expect(await count(item)).toBe(0);

    await listener.handleUserRestoredLegacy(restored(user));
    expect(await count(item)).toBe(1);
  });

  it('switches establishment and category favourites without touching any count', async () => {
    const user = new Types.ObjectId();
    const shop = new Types.ObjectId();
    await establishmentModel.collection.insertOne({ _id: shop, name: 'Boulangerie' });
    const item = await offer();
    await favourite(new Types.ObjectId(), item);
    const shopFavourite = await favourite(user, shop, {}, FavoriteType.ESTABLISHMENT);
    const categoryFavourite = await favourite(
      user,
      new Types.ObjectId(),
      {},
      FavoriteType.CATEGORY,
    );

    await listener.handleUserDeletedLegacy(deleted(user));
    expect(await row(shopFavourite)).toMatchObject({ isActive: false });
    expect(await row(categoryFavourite)).toMatchObject({ isActive: false });

    await listener.handleUserRestoredLegacy(restored(user));
    expect(await row(shopFavourite)).toMatchObject({ isActive: true });
    expect(await row(categoryFavourite)).toMatchObject({ isActive: true });
    expect(await establishmentModel.collection.findOne({ _id: shop })).not.toHaveProperty(
      'favoriteCount',
    );
    expect(await count(item)).toBe(1);
  });

  it('reopens a favourite switched off before the cascade counted, without counting it again', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    // Closed by the earlier cascade: switched off and marked, count never taken down.
    const legacy = await favourite(user, item);
    await favoriteModel.collection.updateOne(
      { _id: legacy },
      { $set: { isActive: false, deactivationReason: REASON } },
    );
    expect(await count(item)).toBe(1);

    await listener.handleUserRestoredLegacy(restored(user));

    expect(await row(legacy)).toMatchObject({ isActive: true });
    expect(await count(item)).toBe(1);
  });

  it('writes every count of a closure in one batch, not one write per offer', async () => {
    const user = new Types.ObjectId();
    const items = [await offer(), await offer(), await offer()];
    for (const item of items) {
      await favourite(user, item);
      await favourite(user, item, {}, FavoriteType.CATEGORY);
    }
    const bulkWrite = jest.spyOn(offerModel, 'bulkWrite');
    const updateOne = jest.spyOn(offerModel, 'updateOne');

    await listener.handleUserDeletedLegacy(deleted(user));
    await listener.handleUserRestoredLegacy(restored(user));

    // A performance pin, not the proof: the counts above are the proof.
    expect(bulkWrite).toHaveBeenCalledTimes(2);
    expect(bulkWrite.mock.calls[0]?.[0]).toHaveLength(3);
    expect(updateOne).not.toHaveBeenCalled();
    expect(await Promise.all(items.map(count))).toEqual([1, 1, 1]);
  });

  it('leaves the favourites and the counts as they were when the counting fails', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    const fav = await favourite(user, item);
    jest.spyOn(offerModel, 'bulkWrite').mockRejectedValueOnce(new Error('offers unavailable'));

    // The listener logs and returns: a failed cascade never throws into the bus.
    await expect(listener.handleUserDeletedLegacy(deleted(user))).resolves.toBeUndefined();

    expect(await row(fav)).toMatchObject({ isActive: true });
    expect(await row(fav)).not.toHaveProperty('deactivationReason');
    expect(await count(item)).toBe(1);
  });

  it('changes nothing for an id that is not an ObjectId', async () => {
    const user = new Types.ObjectId();
    const item = await offer();
    const fav = await favourite(user, item);

    await expect(
      listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent('not-an-id', 'admin-1', 'admin@test.tn', false, 'test'),
      ),
    ).resolves.toBeUndefined();

    expect(await row(fav)).toMatchObject({ isActive: true });
    expect(await count(item)).toBe(1);
  });

  it('switches the lists off and back on with the favourites', async () => {
    const user = new Types.ObjectId();
    const list = new Types.ObjectId();
    await listModel.collection.insertOne({
      _id: list,
      userId: user,
      name: 'Lunch',
      isActive: true,
    });

    await listener.handleUserDeletedLegacy(deleted(user));
    expect(await listModel.collection.findOne({ _id: list })).toMatchObject({
      isActive: false,
      deactivationReason: REASON,
    });

    await listener.handleUserRestoredLegacy(restored(user));
    const back = await listModel.collection.findOne({ _id: list });
    expect(back).toMatchObject({ isActive: true });
    expect(back).not.toHaveProperty('deactivationReason');
  });
});
