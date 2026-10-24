/**
 * `GET /favorites/trends/popular?period=day` counts a Tunis day, against a
 * real MongoDB.
 *
 * "Today" was built with `setHours(0, 0, 0, 0)` / `setHours(23, 59, 59, 999)`,
 * which read the server's zone (UTC in production): from 00:00 to 01:00 in
 * Tunis it still meant yesterday. The growth rate compares today with
 * yesterday, and yesterday's window was empty (it started and ended at the
 * same instant), so every item read as +100%.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import type { TrendsFiltersDto } from '../dto/favorite.dto';
import { FavoritesService } from '../favorites.service';
import { FavoriteListSchema } from '../schemas/favorite-list.schema';
import { FavoriteSchema, FavoriteType } from '../schemas/favorite.schema';

const MONGO_URI = requireMongoTestUri();

describe('Favourite trends for a day - a Tunis day (real MongoDB)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let favorites: FavoritesService;

  const DAY: TrendsFiltersDto = { period: 'day', limit: 20, minFavoriteCount: 1 };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_trends_day_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    favoriteModel = connection.model('Favorite', FavoriteSchema) as unknown as Model<never>;
    favorites = new FavoritesService(
      favoriteModel as never,
      connection.model('FavoriteList', FavoriteListSchema) as never,
      connection.model('Offer', OfferSchema) as never,
      connection.model('Establishment', EstablishmentSchema) as never,
      { emit: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await favoriteModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function freezeDate(now: string): void {
    jest.useFakeTimers({
      now: new Date(now),
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'hrtime',
        'performance',
        'queueMicrotask',
      ],
    });
  }

  /** An active offer favourite added at `addedAt`, by a new user. */
  async function favouritedAt(itemId: Types.ObjectId, addedAt: string): Promise<void> {
    await favoriteModel.collection.insertOne({
      userId: new Types.ObjectId(),
      type: FavoriteType.OFFER,
      itemId,
      itemName: `offer ${itemId.toHexString()}`,
      isActive: true,
      addedAt: new Date(addedAt),
      interactionCount: 0,
      tags: [],
    });
  }

  it('spans midnight to midnight in Tunis', async () => {
    freezeDate('2026-10-23T23:30:00.000Z'); // Sat 00:30 in Tunis, still Friday in UTC

    const trends = await favorites.getPopularTrends(DAY);

    // [start, end): the end is Sunday's midnight, the first instant not in Saturday.
    expect(trends.periodStartDate.toISOString()).toBe('2026-10-23T23:00:00.000Z');
    expect(trends.periodEndDate.toISOString()).toBe('2026-10-24T23:00:00.000Z');
  });

  it("counts a favourite from 00:10 in Tunis as today's and one from Friday afternoon as not", async () => {
    const [today, friday] = [new Types.ObjectId(), new Types.ObjectId()];
    await favouritedAt(today, '2026-10-23T23:10:00.000Z'); // Sat 00:10 in Tunis
    await favouritedAt(friday, '2026-10-23T14:00:00.000Z'); // Fri 15:00 in Tunis

    freezeDate('2026-10-23T23:30:00.000Z');
    const trends = await favorites.getPopularTrends(DAY);

    expect(trends.trends.map(t => t.itemId)).toEqual([today.toHexString()]);
  });

  it('counts a favourite from 00:30 in Tunis as today once UTC has moved on too', async () => {
    const item = new Types.ObjectId();
    await favouritedAt(item, '2026-10-23T23:30:00.000Z'); // Sat 00:30 in Tunis

    freezeDate('2026-10-24T08:00:00.000Z'); // Sat 09:00 in Tunis
    const trends = await favorites.getPopularTrends(DAY);

    expect(trends.trends.map(t => t.itemId)).toEqual([item.toHexString()]);
  });

  it('compares today with yesterday, not with an empty window', async () => {
    const steady = new Types.ObjectId();
    await favouritedAt(steady, '2026-10-23T12:00:00.000Z'); // Fri 13:00 in Tunis
    await favouritedAt(steady, '2026-10-24T09:00:00.000Z'); // Sat 10:00 in Tunis

    freezeDate('2026-10-24T10:00:00.000Z'); // Sat 11:00 in Tunis
    const trends = await favorites.getPopularTrends(DAY);

    expect(trends.trends).toEqual([
      expect.objectContaining({ itemId: steady.toHexString(), favoriteCount: 1, growthRate: 0 }),
    ]);
  });

  it('compares today with the whole of yesterday in Tunis', async () => {
    const steady = new Types.ObjectId();
    await favouritedAt(steady, '2026-10-22T23:30:00.000Z'); // Fri 00:30 in Tunis: yesterday
    await favouritedAt(steady, '2026-10-23T23:10:00.000Z'); // Sat 00:10 in Tunis: today

    freezeDate('2026-10-24T10:00:00.000Z'); // Sat 11:00 in Tunis
    const trends = await favorites.getPopularTrends(DAY);

    // One yesterday, one today: no growth.
    expect(trends.trends).toEqual([
      expect.objectContaining({ itemId: steady.toHexString(), favoriteCount: 1, growthRate: 0 }),
    ]);
  });
});
