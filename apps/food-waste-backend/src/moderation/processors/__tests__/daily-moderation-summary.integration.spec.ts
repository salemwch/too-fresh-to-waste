/**
 * The daily moderation summary covers yesterday as a Tunis day, against a real
 * MongoDB.
 *
 * The window used to be built with `setHours(0, 0, 0, 0)`, which reads the
 * server's zone. Production runs in UTC, so "yesterday" ran from 01:00 to
 * 01:00 in Tunis: the first hour of the day was counted in the day before, and
 * the label named the UTC day.
 *
 * The statistics are read from real rows. The summary is observed where the
 * processor hands it to `logModerationEvent` (a spy over the real method):
 * that write does not persist today, because it passes `performedBy: 'system'`
 * where the schema wants an ObjectId and the error is swallowed. That is a
 * separate defect, reported rather than fixed here.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../../test/helpers/mongo-test-uri';
import {
  LogCategory,
  LogLevel,
  ModerationLogSchema,
  type ModerationLogDocument,
} from '../../schemas/moderation-log.schema';
import { ModerationLogService } from '../../services/moderation-log.service';
import { ModerationTaskProcessor } from '../moderation-task.processor';

const MONGO_URI = requireMongoTestUri();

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

describe('ModerationTaskProcessor daily summary - a Tunis day (real MongoDB)', () => {
  let connection: Connection;
  let logModel: Model<ModerationLogDocument>;
  let logService: ModerationLogService;
  let processor: ModerationTaskProcessor;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `moderation_daily_summary_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    logModel = connection.model(
      'ModerationLog',
      ModerationLogSchema,
    ) as unknown as Model<ModerationLogDocument>;
    logService = new ModerationLogService(logModel);
    processor = new ModerationTaskProcessor({} as never, logService, {
      runExclusive: async (_name: string, _ttl: number, work: () => Promise<void>) => {
        await work();
      },
    } as never);

    // Saturday 24 October in Tunis is the day after the reported one.
    // In the reported day (Friday 23 October in Tunis): warnings.
    // On either side of it: errors.
    const rows: Array<[string, LogLevel]> = [
      ['2026-10-22T22:59:59.999Z', LogLevel.ERROR], // Thu 23:59:59.999 in Tunis
      ['2026-10-22T23:00:00.000Z', LogLevel.WARNING], // Fri 00:00 in Tunis
      ['2026-10-22T23:30:00.000Z', LogLevel.WARNING], // Fri 00:30 in Tunis
      ['2026-10-23T22:59:59.999Z', LogLevel.WARNING], // Fri 23:59:59.999 in Tunis
      ['2026-10-23T23:00:00.000Z', LogLevel.ERROR], // Sat 00:00 in Tunis
      ['2026-10-23T23:30:00.000Z', LogLevel.ERROR], // Sat 00:30 in Tunis
    ];
    await logModel.collection.insertMany(
      rows.map(([createdAt, level]) => ({
        level,
        category: LogCategory.USER_ACTION,
        action: 'TEST_ACTION',
        description: 'fixture',
        performedBy: new Types.ObjectId(),
        isAutomated: false,
        createdAt: new Date(createdAt),
        updatedAt: new Date(createdAt),
      })),
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it.each([
    ['at its 01:00 UTC slot (02:00 in Tunis)', '2026-10-24T01:00:00.000Z'],
    ['at 00:30 in Tunis, still the day before in UTC', '2026-10-23T23:30:00.000Z'],
  ])('reports Friday in Tunis when it runs %s', async (_case, runAt) => {
    const write = jest.spyOn(logService, 'logModerationEvent');
    freezeDate(runAt);

    await processor.generateDailyModerationSummary();

    const summary = write.mock.calls
      .map(([options]) => options)
      .find(options => options.action === 'DAILY_MODERATION_SUMMARY');
    expect(summary?.metadata).toMatchObject({
      date: '2026-10-23',
      totalActions: 3,
      actionsByLevel: { warning: 3 },
    });
    expect(summary?.metadata?.['actionsByLevel']).not.toHaveProperty('error');
  });
});
