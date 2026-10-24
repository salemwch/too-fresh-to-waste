/**
 * `NotificationAnalyticsService.getTimeSeriesMetrics` buckets by Tunis hour,
 * day and month, against a real MongoDB.
 *
 * It grouped with `$year`/`$month`/`$dayOfMonth`/`$hour` and no timezone, so
 * MongoDB counted in UTC: a notification sent at 00:30 in Tunis was drawn on
 * the day before, in the hour "23:00". (Twilio SMS usage is the one count kept
 * on UTC days, on purpose; this is not it.) Nothing calls the method today; it
 * is public on an exported provider.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { NotificationSchema } from '../schemas/notification.schema';
import { NotificationAnalyticsService } from '../services/notification-analytics.service';

const MONGO_URI = requireMongoTestUri();

describe('Notification time series are Tunis hours, days and months (real MongoDB)', () => {
  let connection: Connection;
  let notificationModel: Model<never>;
  let service: NotificationAnalyticsService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `notification_time_series_tunis_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    notificationModel = connection.model(
      'Notification',
      NotificationSchema,
    ) as unknown as Model<never>;
    service = new NotificationAnalyticsService(notificationModel as never, {} as never);

    for (const createdAt of [
      '2026-02-28T12:00:00.000Z', // 28 February 13:00 in Tunis
      '2026-02-28T23:30:00.000Z', // 1 March 00:30 in Tunis
    ]) {
      await notificationModel.collection.insertOne({
        userId: new Types.ObjectId(),
        status: 'sent',
        isRead: false,
        createdAt: new Date(createdAt),
      } as never);
    }
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const range = {
    from: new Date('2026-02-01T00:00:00.000Z'),
    to: new Date('2026-03-31T00:00:00.000Z'),
  };

  it.each([
    ['hour', ['2026-02-28 13:00', '2026-03-01 00:00']],
    ['day', ['2026-02-28', '2026-03-01']],
    ['month', ['2026-02', '2026-03']],
  ] as const)('by %s', async (groupBy, expected) => {
    const series = await service.getTimeSeriesMetrics(range, groupBy);

    expect(series.map(s => s.period)).toEqual(expected);
    expect(series.map(s => s.sent)).toEqual([1, 1]);
  });
});
