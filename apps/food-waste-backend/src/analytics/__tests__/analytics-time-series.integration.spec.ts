/**
 * The admin user-growth chart's buckets, against a real MongoDB: the keys the
 * aggregation emits (`getDateGroupingPipeline`) must be the keys the series
 * looks up (`generateTimeSeries`), in Tunis time, or a bucket's count is
 * silently read as 0.
 *
 * Before this spec every granularity but `month` and `year` lost data:
 * - `hour`: MongoDB emitted `2026-03-02 10:00`, the series looked up
 *   `2026-03-02T10:00`.
 * - `day`: the series keyed UTC days, MongoDB keyed the zone the caller sent.
 * - `week`: `%U` counts Sunday-started weeks, the series ISO weeks.
 * - `quarter`: `%q` is not a `$dateToString` specifier; the aggregation threw.
 * The caller could also send a `timezone` that only one side read. Charts are
 * counted in Tunis now, like every other business figure.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { DateGranularity } from '../interfaces/analytics.interface';
import { AnalyticsUtil } from '../utils/analytics.util';

const MONGO_URI = requireMongoTestUri();

interface Case {
  period: DateGranularity['period'];
  range: [string, string];
  /** Instants, each with a comment saying where it falls in Tunis. */
  docs: string[];
  /** Bucket start (UTC instant of the Tunis start) to count; others are 0. */
  expected: Record<string, number>;
}

const CASES: Case[] = [
  {
    period: 'hour',
    range: ['2026-03-02T08:00:00.000Z', '2026-03-02T12:00:00.000Z'],
    // 10:10 and 10:50 in Tunis; 11:05 in Tunis.
    docs: ['2026-03-02T09:10:00.000Z', '2026-03-02T09:50:00.000Z', '2026-03-02T10:05:00.000Z'],
    expected: { '2026-03-02T09:00:00.000Z': 2, '2026-03-02T10:00:00.000Z': 1 },
  },
  {
    period: 'day',
    range: ['2026-03-01T00:00:00.000Z', '2026-03-03T00:00:00.000Z'],
    // 1 March 23:59 in Tunis; 2 March 00:30 and 13:00 in Tunis.
    docs: ['2026-03-01T22:59:00.000Z', '2026-03-01T23:30:00.000Z', '2026-03-02T12:00:00.000Z'],
    expected: { '2026-02-28T23:00:00.000Z': 1, '2026-03-01T23:00:00.000Z': 2 },
  },
  {
    period: 'week',
    range: ['2026-02-25T00:00:00.000Z', '2026-03-04T00:00:00.000Z'],
    // Sunday 1 March 13:00 (the ISO week of Monday 23 February); Monday
    // 2 March 00:30 (its own week). Sunday-started weeks join the two.
    docs: ['2026-03-01T12:00:00.000Z', '2026-03-01T23:30:00.000Z'],
    expected: { '2026-02-22T23:00:00.000Z': 1, '2026-03-01T23:00:00.000Z': 1 },
  },
  {
    period: 'month',
    range: ['2026-02-10T00:00:00.000Z', '2026-03-10T00:00:00.000Z'],
    // 28 February 23:30 in Tunis; 1 March 00:30 in Tunis.
    docs: ['2026-02-28T22:30:00.000Z', '2026-02-28T23:30:00.000Z'],
    expected: { '2026-01-31T23:00:00.000Z': 1, '2026-02-28T23:00:00.000Z': 1 },
  },
  {
    period: 'quarter',
    range: ['2026-03-01T00:00:00.000Z', '2026-04-10T00:00:00.000Z'],
    // 15 March; 1 April 00:30 in Tunis.
    docs: ['2026-03-15T12:00:00.000Z', '2026-03-31T23:30:00.000Z'],
    expected: { '2025-12-31T23:00:00.000Z': 1, '2026-03-31T23:00:00.000Z': 1 },
  },
  {
    period: 'year',
    range: ['2025-12-01T00:00:00.000Z', '2026-01-10T00:00:00.000Z'],
    // 31 December 2025 23:00 in Tunis; 1 January 2026 00:30 in Tunis.
    docs: ['2025-12-31T22:00:00.000Z', '2025-12-31T23:30:00.000Z'],
    expected: { '2024-12-31T23:00:00.000Z': 1, '2025-12-31T23:00:00.000Z': 1 },
  },
];

describe('AnalyticsUtil time series - Tunis buckets the aggregation and the series agree on (real MongoDB)', () => {
  let connection: Connection;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `analytics_time_series_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await connection.collection('events').deleteMany({});
  });

  it.each(CASES)('$period: every document lands in its Tunis bucket', async c => {
    const events = connection.collection('events');
    await events.insertMany(c.docs.map(createdAt => ({ createdAt: new Date(createdAt) })));
    const granularity: DateGranularity = { period: c.period };

    const grouped = await events
      .aggregate<{ _id: string; count: number }>([
        ...(AnalyticsUtil.getDateGroupingPipeline(granularity, 'createdAt') as object[]),
        { $group: { _id: '$dateKey', count: { $sum: 1 } } },
      ])
      .toArray();
    const series = AnalyticsUtil.generateTimeSeries(
      grouped.map(g => ({ dateKey: g._id, value: g.count })),
      { startDate: new Date(c.range[0]), endDate: new Date(c.range[1]) },
      granularity,
    );

    const counted = Object.fromEntries(
      series.filter(point => point.value > 0).map(p => [p.timestamp.toISOString(), p.value]),
    );
    expect(counted).toEqual(c.expected);
    // Nothing the aggregation counted is dropped by the series.
    expect(series.reduce((sum, p) => sum + p.value, 0)).toBe(c.docs.length);
  });

  it.each(CASES)('$period: one point per bucket, from the bucket holding the start', c => {
    const series = AnalyticsUtil.generateTimeSeries(
      [],
      { startDate: new Date(c.range[0]), endDate: new Date(c.range[1]) },
      { period: c.period },
    );
    const starts = series.map(p => p.timestamp.getTime());

    expect(new Set(starts).size).toBe(starts.length);
    expect(starts[0]).toBeLessThanOrEqual(new Date(c.range[0]).getTime());
    expect(starts.at(-1)).toBeLessThanOrEqual(new Date(c.range[1]).getTime());
    for (const point of series) {
      expect(point.label).toEqual(expect.any(String));
    }
  });

  it('a month bucket never skips a short month (31 January plus one month)', () => {
    const series = AnalyticsUtil.generateTimeSeries(
      [],
      {
        startDate: new Date('2026-01-31T12:00:00.000Z'),
        endDate: new Date('2026-04-15T00:00:00.000Z'),
      },
      { period: 'month' },
    );

    expect(series.map(p => p.timestamp.toISOString())).toEqual([
      '2025-12-31T23:00:00.000Z',
      '2026-01-31T23:00:00.000Z',
      '2026-02-28T23:00:00.000Z',
      '2026-03-31T23:00:00.000Z',
    ]);
  });
});
