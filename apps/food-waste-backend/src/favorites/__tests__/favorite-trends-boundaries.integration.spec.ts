/**
 * `GET /favorites/trends/popular` compares a period with the one before it,
 * against a real MongoDB. The two windows meet at one instant, and that
 * instant belongs to exactly one of them: each window is [start, end).
 *
 * Both windows used to be read with `$gte start` and `$lte end`, and the
 * previous window ended where the current one starts. A favourite added at
 * exactly that instant (`now` minus a week, a month, a quarter or a year) was
 * counted in both, so an item new this period read as 0% growth instead of
 * +100%.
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

/** Sat 24 October 2026, 11:00 in Tunis. */
const NOW = '2026-10-24T10:00:00.000Z';

type Period = TrendsFiltersDto['period'];

/**
 * Per period: where the current window starts (= where the previous one
 * ends) and where the previous one starts, for NOW.
 */
const WINDOWS: ReadonlyArray<[Period, string, string]> = [
  ['day', '2026-10-23T23:00:00.000Z', '2026-10-22T23:00:00.000Z'], // Tunis midnights
  ['week', '2026-10-17T10:00:00.000Z', '2026-10-10T10:00:00.000Z'],
  ['month', '2026-09-24T10:00:00.000Z', '2026-08-24T10:00:00.000Z'],
  ['quarter', '2026-07-24T10:00:00.000Z', '2026-04-24T10:00:00.000Z'],
  ['year', '2025-10-24T10:00:00.000Z', '2024-10-24T10:00:00.000Z'],
];

const before = (iso: string): string => new Date(new Date(iso).getTime() - 1).toISOString();

describe('Favourite trends - consecutive windows share no instant (real MongoDB)', () => {
  let connection: Connection;
  let favoriteModel: Model<never>;
  let favorites: FavoritesService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_trends_windows_${Date.now()}`,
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

  async function trendsFor(
    period: Period,
  ): Promise<Awaited<ReturnType<FavoritesService['getPopularTrends']>>> {
    freezeDate(NOW);
    const trends = await favorites.getPopularTrends({ period, limit: 20, minFavoriteCount: 1 });
    return trends;
  }

  describe.each(WINDOWS)('%s', (period, currentStart, previousStart) => {
    it('counts a favourite added at the instant the current window starts in that window only', async () => {
      const item = new Types.ObjectId();
      await favouritedAt(item, currentStart);

      const trends = await trendsFor(period);

      // New this period: nothing before it, so +100%.
      expect(trends.trends).toEqual([
        expect.objectContaining({ itemId: item.toHexString(), favoriteCount: 1, growthRate: 100 }),
      ]);
    });

    it('counts a favourite added 1 ms earlier in the previous window only', async () => {
      const item = new Types.ObjectId();
      await favouritedAt(item, before(currentStart));
      await favouritedAt(item, currentStart);

      const trends = await trendsFor(period);

      // One in each window: no growth.
      expect(trends.trends).toEqual([
        expect.objectContaining({ itemId: item.toHexString(), favoriteCount: 1, growthRate: 0 }),
      ]);
    });

    it('counts a favourite added at the instant the previous window starts in it', async () => {
      const item = new Types.ObjectId();
      await favouritedAt(item, previousStart);
      await favouritedAt(item, currentStart);

      const trends = await trendsFor(period);

      expect(trends.trends).toEqual([
        expect.objectContaining({ itemId: item.toHexString(), favoriteCount: 1, growthRate: 0 }),
      ]);
    });

    it('counts a favourite added 1 ms before the previous window in neither', async () => {
      const item = new Types.ObjectId();
      await favouritedAt(item, before(previousStart));
      await favouritedAt(item, currentStart);

      const trends = await trendsFor(period);

      expect(trends.trends).toEqual([
        expect.objectContaining({ itemId: item.toHexString(), favoriteCount: 1, growthRate: 100 }),
      ]);
    });

    it('reports where the current window starts', async () => {
      const trends = await trendsFor(period);

      expect(trends.periodStartDate.toISOString()).toBe(currentStart);
    });
  });

  it('counts the last millisecond of a Tunis day in that day', async () => {
    const item = new Types.ObjectId();
    await favouritedAt(item, '2026-10-24T22:59:59.999Z'); // Sat 23:59:59.999 in Tunis

    freezeDate('2026-10-24T22:59:59.999Z');
    const trends = await favorites.getPopularTrends({
      period: 'day',
      limit: 20,
      minFavoriteCount: 1,
    });

    expect(trends.trends.map(t => t.itemId)).toEqual([item.toHexString()]);
  });
});
