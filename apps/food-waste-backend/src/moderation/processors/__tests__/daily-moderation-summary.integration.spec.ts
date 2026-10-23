/**
 * The moderation processor's own log entries, against a real MongoDB.
 *
 * 1. The daily summary covers yesterday as a Tunis day. The window used to be
 *    built with `setHours(0, 0, 0, 0)`, which reads the server's zone.
 *    Production runs in UTC, so "yesterday" ran from 01:00 to 01:00 in Tunis:
 *    the first hour of the day was counted in the day before, and the label
 *    named the UTC day.
 *
 * 2. The summary, and the hourly expired-actions entries, are saved. They were
 *    written with `performedBy: 'system'` where the schema holds an ObjectId:
 *    `new Types.ObjectId('system')` threw, `logModerationEvent` swallowed it,
 *    and the processor reported "Daily summary generated" for a row that was
 *    never written. Every automated entry is now attributed to
 *    MODERATION_SYSTEM_ACTOR_ID, and a summary that cannot be saved is logged
 *    as an error instead of as a success.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { Logger } from '@nestjs/common';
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

/** The all-zero ObjectId: the "system user" the dashboard templates already use. */
const SYSTEM_ACTOR_HEX = '000000000000000000000000';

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

/** Every argument of every call to a Logger method, as one text. */
const loggedText = (spy: jest.SpyInstance): string =>
  spy.mock.calls.map((args: unknown[]) => args.map(String).join(' ')).join('\n');

describe('ModerationTaskProcessor log entries (real MongoDB)', () => {
  let connection: Connection;
  let logModel: Model<ModerationLogDocument>;
  let logService: ModerationLogService;
  let processor: ModerationTaskProcessor;
  const expiredActions = { processExpiredActions: jest.fn<Promise<number>, []>() };

  /** The rows written for `action` (the fixtures are all TEST_ACTION). */
  const entries = async (action: string): Promise<Array<Record<string, unknown>>> => {
    const rows = await logModel.collection.find({ action }).toArray();
    return rows;
  };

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
    processor = new ModerationTaskProcessor(expiredActions as never, logService, {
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

  beforeEach(async () => {
    await logModel.collection.deleteMany({ action: { $ne: 'TEST_ACTION' } });
    expiredActions.processExpiredActions.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('daily summary', () => {
    it.each([
      ['at its 01:00 UTC slot (02:00 in Tunis)', '2026-10-24T01:00:00.000Z'],
      ['at 00:30 in Tunis, still the day before in UTC', '2026-10-23T23:30:00.000Z'],
    ])('reports Friday in Tunis when it runs %s', async (_case, runAt) => {
      freezeDate(runAt);

      await processor.generateDailyModerationSummary();

      const [summary, ...more] = await entries('DAILY_MODERATION_SUMMARY');
      expect(more).toEqual([]);
      expect(summary?.['metadata']).toMatchObject({
        date: '2026-10-23',
        totalActions: 3,
        actionsByLevel: { warning: 3 },
      });
      expect(summary?.['metadata']).not.toHaveProperty('actionsByLevel.error');
    });

    it('is saved as an automated entry of the system actor', async () => {
      freezeDate('2026-10-24T01:00:00.000Z');

      await processor.generateDailyModerationSummary();

      const [summary] = await entries('DAILY_MODERATION_SUMMARY');
      expect(summary).toMatchObject({
        level: LogLevel.INFO,
        category: LogCategory.SYSTEM_EVENT,
        isAutomated: true,
        automationRule: 'daily_summary',
        tags: ['daily-summary', 'statistics'],
      });
      expect(summary?.['performedBy']).toBeInstanceOf(Types.ObjectId);
      expect(String(summary?.['performedBy'])).toBe(SYSTEM_ACTOR_HEX);
    });

    it('logs an error, not a success, when the summary cannot be saved', async () => {
      freezeDate('2026-10-24T01:00:00.000Z');
      jest
        .spyOn(logModel.prototype, 'save')
        .mockRejectedValueOnce(new Error('write refused by the test'));
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const infos = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

      // A cron job never throws: the failure is reported, not raised.
      await expect(processor.generateDailyModerationSummary()).resolves.toBeUndefined();

      expect(await entries('DAILY_MODERATION_SUMMARY')).toEqual([]);
      expect(loggedText(errors)).toMatch(/daily (moderation )?summary/i);
      expect(loggedText(errors)).toContain('write refused by the test');
      expect(loggedText(infos)).not.toMatch(/Daily summary generated/);
    });
  });

  describe('expired actions', () => {
    it('saves the cleanup entry as an automated entry of the system actor', async () => {
      expiredActions.processExpiredActions.mockResolvedValue(2);

      await processor.processExpiredActions();

      const [entry, ...more] = await entries('EXPIRED_ACTIONS_CLEANUP');
      expect(more).toEqual([]);
      expect(entry).toMatchObject({
        isAutomated: true,
        automationRule: 'expired_actions_cleanup',
        metadata: { processedCount: 2 },
      });
      expect(String(entry?.['performedBy'])).toBe(SYSTEM_ACTOR_HEX);
    });

    it('saves the error entry when processing fails', async () => {
      expiredActions.processExpiredActions.mockRejectedValue(new Error('sweep failed'));
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await processor.processExpiredActions();

      const [entry] = await entries('EXPIRED_ACTIONS_CLEANUP_ERROR');
      expect(entry).toMatchObject({
        level: LogLevel.ERROR,
        isAutomated: true,
        metadata: { error: 'sweep failed' },
      });
      expect(String(entry?.['performedBy'])).toBe(SYSTEM_ACTOR_HEX);
    });

    it('writes nothing when there was nothing to process', async () => {
      expiredActions.processExpiredActions.mockResolvedValue(0);

      await processor.processExpiredActions();

      expect(await entries('EXPIRED_ACTIONS_CLEANUP')).toEqual([]);
    });
  });
});
