/**
 * `SearchAnalyticsService.getSearchTrends` names Tunis days and hours,
 * against a real MongoDB.
 *
 * It grouped `timestamp` with `$dateToString` and no timezone, so MongoDB
 * counted in UTC: a search at 00:30 in Tunis was drawn on the day before.
 * Nothing calls the method today; it is public on an exported provider.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PopularSearchSchema } from '../schemas/popular-search.schema';
import { SearchQuerySchema } from '../schemas/search-query.schema';
import { SearchAnalyticsService } from '../services/search-analytics.service';

const MONGO_URI = requireMongoTestUri();

describe('Search trends are Tunis days and hours (real MongoDB)', () => {
  let connection: Connection;
  let searchQueryModel: Model<never>;
  let service: SearchAnalyticsService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `search_trends_tunis_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    searchQueryModel = connection.model(
      'SearchQuery',
      SearchQuerySchema,
    ) as unknown as Model<never>;
    service = new SearchAnalyticsService(
      searchQueryModel as never,
      connection.model('PopularSearch', PopularSearchSchema) as never,
    );

    for (const timestamp of [
      '2026-03-01T12:00:00.000Z', // 1 March 13:00 in Tunis
      '2026-03-01T23:30:00.000Z', // 2 March 00:30 in Tunis
    ]) {
      await searchQueryModel.collection.insertOne({
        query: 'pain',
        timestamp: new Date(timestamp),
      } as never);
    }

    jest.useFakeTimers({
      now: new Date('2026-03-02T08:00:00.000Z'),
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
  });

  afterAll(async () => {
    jest.useRealTimers();
    await connection.dropDatabase();
    await connection.close();
  });

  const datesOf = (trends: Record<string, unknown>[]): string[] =>
    ((trends[0]?.['trend'] ?? []) as Array<{ date: string }>).map(t => t.date).sort();

  it('by day, over the last week', async () => {
    const trends = await service.getSearchTrends('week');

    expect(datesOf(trends)).toEqual(['2026-03-01', '2026-03-02']);
  });

  it('by hour, over the last 24 hours', async () => {
    const trends = await service.getSearchTrends('day');

    expect(datesOf(trends)).toEqual(['2026-03-01-13', '2026-03-02-00']);
  });
});
