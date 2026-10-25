/**
 * The season winner push is owed from the close until it is sent, against a
 * real MongoDB replica set and a real Bull queue on Redis.
 *
 * It used to be sent fire-and-forget after the close committed, with no
 * MongoDB record: a crash between the commit and the push dropped it, a failed
 * push was only logged, and nothing recorded who had been told. Now the close
 * marks its winners owed the push on their `SeasonStanding` rows, in its own
 * transaction; one job per season sends it and records each winner; a sweep
 * queues the season again when its job was lost.
 *
 * The push goes the way every other push does (NotificationService): the
 * winner's push preference applies, the push is kept as a Notification (the
 * in-app history), and it is written in the winner's language
 * (User.preferences.language).
 *
 * Real: SeasonStandingsService (the close and its freeze), SeasonWinnerNotifier
 * and its processor, NotificationService, PushNotificationService (device
 * tokens, preferences), Bull (jobs added to, deduplicated by and processed
 * from Redis under this run's own prefix), every model. Stubbed: FCM itself
 * (`getMessaging().send`, the provider boundary) and whether the Firebase SDK
 * is configured.
 *
 *   MONGO_TEST_URI="..." REDIS_PASSWORD="..." pnpm --filter @foodwaste/backend test:db
 */
import { CycleStatus, UserStatus } from '@foodwaste/shared';
import { getQueueToken } from '@nestjs/bull';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import Bull from 'bull';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FirebaseAdminService } from '../../common/services/firebase-admin.service';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import {
  LoyaltyAccount,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../../notifications/schemas/notification-preference.schema';
import { Notification, NotificationSchema } from '../../notifications/schemas/notification.schema';
import {
  NotificationTemplate,
  NotificationTemplateSchema,
} from '../../notifications/schemas/notification-template.schema';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { NotificationService } from '../../notifications/services/notification.service';
import { PushNotificationService } from '../../notifications/services/push-notification.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { TemplateService } from '../../notifications/services/template.service';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { SeasonWinnerNoticeProcessor } from '../processors/season-winner-notice.processor';
import {
  SeasonStanding,
  SeasonStandingSchema,
  type SeasonStandingDocument,
} from '../schemas/season-standing.schema';
import {
  VotingCycle,
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../schemas/voting-cycle.schema';
import { SeasonStandingsService } from '../services/season-standings.service';
import {
  SeasonWinnerNotifier,
  type SeasonWinnerNoticeJob,
} from '../services/season-winner-notifier.service';
import {
  SEASON_WINNER_NOTICE_GRACE_MS,
  SEASON_WINNER_NOTICE_JOB,
  SEASON_WINNER_NOTICE_WINDOW_MS,
} from '../voting.constants';

import type { Message, TokenMessage } from 'firebase-admin/messaging';
import type { Queue } from 'bull';

/** FCM itself: the one thing this spec does not run. */
const mockFcmSend = jest.fn<Promise<string>, [Message]>();
jest.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({ send: mockFcmSend }),
}));

type Json = Record<string, unknown>;

const MONGO_URI = requireMongoTestUri();
const REDIS = {
  host: process.env['REDIS_HOST'] ?? 'localhost',
  port: Number(process.env['REDIS_PORT'] ?? '6379'),
  ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
};
/** Bull keys of this run only, so the dev Redis's own queue is never touched. */
const PREFIX = `test-season-winner-notice-${process.pid}-${Date.now()}`;
const PRIZE_ID = new Types.ObjectId();

async function until(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Condition not met within ${timeoutMs} ms`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/** Every method is a no-op mock; never looks like a promise or lifecycle hook. */
function sideChannel<T>(): T {
  const fns = new Map<PropertyKey, jest.Mock>();
  return new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, prop) => {
      if (prop === 'then' || prop === 'onModuleInit' || prop === 'onModuleDestroy') {
        return undefined;
      }
      if (!fns.has(prop)) {
        fns.set(prop, jest.fn().mockResolvedValue(undefined));
      }
      return fns.get(prop);
    },
  }) as T;
}

interface PlayerOptions {
  /** User.preferences.language; none stored when omitted. */
  language?: string;
  /** NotificationPreference.globalPushEnabled. */
  push?: boolean;
  /** A registered device. */
  device?: boolean;
  status?: UserStatus;
}

describe('SeasonWinnerNotifier - the winner push is owed from the close until it is sent (real MongoDB, real Bull)', () => {
  let connection: Connection;
  let cycles: Model<VotingCycleDocument>;
  let accounts: Model<LoyaltyAccountDocument>;
  let standings: Model<SeasonStandingDocument>;
  let users: Model<unknown>;
  let preferences: Model<unknown>;
  let notificationRecords: Model<unknown>;
  let templates: Model<unknown>;
  let seasonStandings: SeasonStandingsService;
  const queues: Queue[] = [];
  let queue: Queue;
  let notifier: SeasonWinnerNotifier;
  /** Whether the Firebase Admin SDK came up (it does not where it is not configured). */
  let firebaseReady = true;
  /** Device token -> the user it belongs to. */
  const tokenOwner = new Map<string, string>();
  let seq = 0;

  const newQueue = (): Queue => {
    const created = new Bull(NOTIFICATION_QUEUE, { redis: REDIS, prefix: PREFIX });
    queues.push(created);
    return created;
  };

  /** The notifier as Nest builds it, on the given queue. */
  const newNotifier = async (on: Queue): Promise<SeasonWinnerNotifier> => {
    const models: [string, Model<unknown>][] = [
      [VotingCycle.name, cycles as unknown as Model<unknown>],
      [SeasonStanding.name, standings as unknown as Model<unknown>],
      [LoyaltyAccount.name, accounts as unknown as Model<unknown>],
      [User.name, users],
      [NotificationPreference.name, preferences],
      [Notification.name, notificationRecords],
      [NotificationTemplate.name, templates],
    ];
    const moduleRef = await Test.createTestingModule({
      providers: [
        SeasonWinnerNotifier,
        NotificationService,
        PushNotificationService,
        SanitizationUtil,
        EventEmitter2,
        ...models.map(([name, model]) => ({ provide: getModelToken(name), useValue: model })),
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: on },
        { provide: FirebaseAdminService, useValue: { isInitialized: () => firebaseReady } },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: EmailNotificationService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: TemplateService, useValue: sideChannel() },
      ],
    }).compile();
    return moduleRef.get(SeasonWinnerNotifier);
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `season_winner_notice_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    cycles = connection.model(
      VotingCycle.name,
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
    accounts = connection.model(
      LoyaltyAccount.name,
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    standings = connection.model(
      SeasonStanding.name,
      SeasonStandingSchema,
    ) as unknown as Model<SeasonStandingDocument>;
    users = connection.model(User.name, UserSchema) as unknown as Model<unknown>;
    preferences = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<unknown>;
    notificationRecords = connection.model(
      Notification.name,
      NotificationSchema,
    ) as unknown as Model<unknown>;
    templates = connection.model(
      NotificationTemplate.name,
      NotificationTemplateSchema,
    ) as unknown as Model<unknown>;
    // Before any transaction: an index build takes a lock a transaction waits on.
    for (const model of [
      cycles,
      accounts,
      standings,
      users,
      preferences,
      notificationRecords,
    ] as Model<unknown>[]) {
      await model.createCollection();
      await model.syncIndexes();
    }
    seasonStandings = new SeasonStandingsService(standings, accounts);
    queue = newQueue();
    notifier = await newNotifier(queue);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await Promise.all(
      queues.map(async q => {
        await q.close();
      }),
    );
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    firebaseReady = true;
    mockFcmSend.mockReset();
    mockFcmSend.mockResolvedValue('projects/test/messages/1');
    tokenOwner.clear();
    await queue.empty();
    await Promise.all(
      [cycles, accounts, standings, users, preferences, notificationRecords].map(async m => {
        await (m as Model<unknown>).collection.deleteMany({});
      }),
    );
  });

  /**
   * A ranked player: an active loyalty account that has saved a bag, a user
   * who signed up with push on and one device.
   */
  async function player(points: number, over: PlayerOptions = {}): Promise<string> {
    seq += 1;
    const userId = new Types.ObjectId();
    const id = userId.toHexString();
    await accounts.collection.insertOne({
      userId,
      totalPoints: points,
      availablePoints: points,
      lifetimePointsEarned: points,
      totalBagsSaved: 1,
      totalOrdersCount: 1,
      isActive: true,
    });
    await users.collection.insertOne({
      _id: userId,
      email: `winner-${seq}@test.tn`,
      firstName: 'Winner',
      lastName: `${seq}`,
      role: 'consumer',
      status: over.status ?? UserStatus.ACTIVE,
      ...(over.language !== undefined ? { preferences: { language: over.language } } : {}),
    });
    const token = `device-${id}`;
    tokenOwner.set(token, id);
    await preferences.collection.insertOne({
      userId,
      globalPushEnabled: over.push ?? true,
      globalEmailEnabled: true,
      globalSmsEnabled: false,
      deviceTokens: (over.device ?? true) ? [token] : [],
    });
    return id;
  }

  /** A season in TALLYING (or ACTIVE, to expire) with two prize winners. */
  async function season(status: CycleStatus = CycleStatus.TALLYING): Promise<string> {
    seq += 1;
    const _id = new Types.ObjectId();
    await cycles.collection.insertOne({
      _id,
      name: `Season ${seq}`,
      cycleNumber: seq,
      status,
      recipientCount: 2,
      cycleStartDate: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
      cycleEndDate: new Date(Date.now() - 60 * 60 * 1000),
      prizes: [
        {
          _id: PRIZE_ID,
          name: 'Electric Scooter',
          nameI18n: { fr: 'Trottinette électrique', ar: 'سكوتر كهربائي' },
          value: '2000 DT',
        },
      ],
    });
    return _id.toHexString();
  }

  /** runTally's close: the guarded status write, the winner, the freeze, one transaction. */
  async function closeWithWinner(cycleId: string): Promise<void> {
    const closed = await seasonStandings.closeSeason(async session => {
      const done = await cycles.findOneAndUpdate(
        { _id: new Types.ObjectId(cycleId), status: CycleStatus.TALLYING },
        {
          $set: {
            status: CycleStatus.COMPLETED,
            isLive: null,
            winner: { prizeId: PRIZE_ID, name: 'Electric Scooter', announcedAt: new Date() },
            winnerPrizeId: PRIZE_ID,
            standingsFrozenAt: new Date(),
          },
        },
        { new: true, session },
      );
      return done;
    });
    expect(closed?.status).toBe(CycleStatus.COMPLETED);
  }

  /** The pushes FCM was handed, by the user whose device each went to. */
  const fcmMessages = (): { userId: string; title: string; body: string; data: Json }[] =>
    mockFcmSend.mock.calls.map(([message]) => {
      const sent = message as TokenMessage;
      return {
        userId: tokenOwner.get(sent.token) ?? sent.token,
        title: sent.notification?.title ?? '',
        body: sent.notification?.body ?? '',
        data: (sent.data ?? {}) as Json,
      };
    });

  /** The winner's frozen row. */
  const standingOf = async (
    userId: string,
  ): Promise<{
    winnerNoticePending?: boolean;
    winnerNotifiedAt?: Date | null;
    winnerNoticeOutcome?: string | null;
  } | null> => {
    const row = await standings.collection.findOne({ userId: new Types.ObjectId(userId) });
    return row as never;
  };

  const owedUsers = async (cycleId: string): Promise<string[]> => {
    const rows = await standings
      .find({ cycleId: new Types.ObjectId(cycleId), winnerNoticePending: true })
      .sort({ rank: 1 })
      .lean();
    return rows.map(row => row.userId.toString());
  };

  const pushedTo = (): string[] =>
    fcmMessages()
      .map(m => m.userId)
      .sort();

  const queuedJobs = async (): Promise<number> => {
    const counts = await queue.getJobCounts();
    return counts.waiting + counts.active + counts.delayed;
  };

  /** Processes every queued job with the real processor, on a worker of its own. */
  async function runQueuedJobs(): Promise<void> {
    // Closing a worker whose process() is still starting never resolves.
    if ((await queuedJobs()) === 0) {
      return;
    }
    const worker = newQueue();
    const processor = new SeasonWinnerNoticeProcessor(await newNotifier(worker));
    void worker.process(SEASON_WINNER_NOTICE_JOB, 1, async job => {
      await processor.handle(job as Bull.Job<SeasonWinnerNoticeJob>);
    });
    try {
      await until(async () => (await queuedJobs()) === 0);
    } finally {
      await worker.close();
    }
  }

  /** Rows as a close that long ago left them (createdAt is the close). */
  async function closedAgo(cycleId: string, ms: number): Promise<void> {
    await standings.collection.updateMany(
      { cycleId: new Types.ObjectId(cycleId) },
      { $set: { createdAt: new Date(Date.now() - ms) } },
    );
  }

  const afterGrace = (): Date => new Date(Date.now() + SEASON_WINNER_NOTICE_GRACE_MS + 1000);

  it('the close writes the prize winners owed a push, in its transaction, and no one else', async () => {
    const a = await player(100);
    const b = await player(90);
    await player(80);
    const cycleId = await season();

    await closeWithWinner(cycleId);

    expect(await owedUsers(cycleId)).toEqual([a, b]);
    expect(mockFcmSend).not.toHaveBeenCalled();
  });

  it('an expired season, with no prize, owes no push', async () => {
    await player(100);
    const cycleId = await season(CycleStatus.ACTIVE);

    await seasonStandings.closeSeason(async session => {
      const expired = await cycles.findOneAndUpdate(
        { _id: new Types.ObjectId(cycleId), status: CycleStatus.ACTIVE },
        { $set: { status: CycleStatus.EXPIRED, isLive: null, standingsFrozenAt: new Date() } },
        { new: true, session },
      );
      return expired;
    });

    expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
    expect(await owedUsers(cycleId)).toEqual([]);
  });

  it('a close that rolls back owes nothing', async () => {
    await player(100);
    const cycleId = await season();
    // A stray row at rank 1 makes the freeze fail; the close rolls back.
    await standings.collection.insertOne({
      cycleId: new Types.ObjectId(cycleId),
      userId: new Types.ObjectId(),
      rank: 1,
    });

    await expect(closeWithWinner(cycleId)).rejects.toThrow();

    expect(await standings.countDocuments({ winnerNoticePending: true })).toBe(0);
  });

  it('a failed push stays owed, survives, and the sweep delivers it once; the winner already told is not pushed again', async () => {
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    mockFcmSend.mockImplementation(async message => {
      await Promise.resolve();
      if ((message as TokenMessage).token === `device-${b}`) {
        throw new Error('FCM 503');
      }
      return 'projects/test/messages/1';
    });

    await expect(notifier.deliver(cycleId)).rejects.toThrow(/1 of 2/u);
    expect(await owedUsers(cycleId)).toEqual([b]);

    mockFcmSend.mockReset();
    mockFcmSend.mockResolvedValue('projects/test/messages/2');
    await closedAgo(cycleId, 10 * 60 * 1000);
    await expect(notifier.sendOwed()).resolves.toBe(1);
    await runQueuedJobs();

    expect(pushedTo()).toEqual([b]);
    expect(await owedUsers(cycleId)).toEqual([]);
    const told = await standings.findOne({ userId: new Types.ObjectId(a) }).lean();
    expect(told?.winnerNotifiedAt).toBeInstanceOf(Date);
  });

  it('a push whose enqueue failed (Redis down) after the commit is queued by the sweep and sent once', async () => {
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    jest.spyOn(queue, 'add').mockRejectedValueOnce(new Error('connect ECONNREFUSED 6379'));

    await expect(notifier.enqueue(cycleId)).resolves.toBe(false);
    expect(await queuedJobs()).toBe(0);
    // Inside the grace a fresh close is left to its own job.
    await expect(notifier.sendOwed()).resolves.toBe(0);
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(1);
    await runQueuedJobs();

    expect(pushedTo()).toEqual([a, b].sort());
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
  });

  it('two workers sweeping at once, twice, queue one job and push each winner once', async () => {
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    await closedAgo(cycleId, 10 * 60 * 1000);
    const otherWorker = await newNotifier(newQueue());

    await Promise.all([
      notifier.sendOwed(),
      otherWorker.sendOwed(),
      notifier.sendOwed(),
      otherWorker.sendOwed(),
      // The punctual path racing the sweeps.
      notifier.enqueue(cycleId),
    ]);
    expect(await queuedJobs()).toBe(1);
    await runQueuedJobs();

    expect(pushedTo()).toEqual([a, b].sort());
  });

  it('a winner told is never pushed again: not by a sweep, a re-queued job or a second delivery', async () => {
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    await notifier.enqueue(cycleId);
    await runQueuedJobs();
    expect(pushedTo()).toEqual([a, b].sort());

    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
    await notifier.enqueue(cycleId);
    await runQueuedJobs();
    await expect(notifier.deliver(cycleId)).resolves.toBe(0);

    expect(pushedTo()).toEqual([a, b].sort());
  });

  it('a push still owed past the window is dropped, never sent late; one just inside it is sent', async () => {
    await player(100);
    const late = await season();
    await closeWithWinner(late);
    await closedAgo(late, SEASON_WINNER_NOTICE_WINDOW_MS + 60 * 1000);

    // A job that runs before any sweep dropped it does not push either.
    await expect(notifier.deliver(late)).resolves.toBe(0);
    await expect(notifier.sendOwed()).resolves.toBe(0);
    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await owedUsers(late)).toEqual([]);
    const dropped = await standings.findOne({ cycleId: new Types.ObjectId(late) }).lean();
    expect(dropped?.winnerNotifiedAt ?? null).toBeNull();

    await standings.collection.deleteMany({});
    const recent = await season();
    await closeWithWinner(recent);
    await closedAgo(recent, SEASON_WINNER_NOTICE_WINDOW_MS - 60 * 60 * 1000);
    await expect(notifier.sendOwed()).resolves.toBe(1);
    await runQueuedJobs();
    expect(mockFcmSend).toHaveBeenCalledTimes(1);
  });

  it('a winner with no device is settled and recorded, not retried for the window', async () => {
    const a = await player(100, { device: false });
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).resolves.toBe(1);

    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await owedUsers(cycleId)).toEqual([]);
    expect(await standingOf(a)).toMatchObject({
      winnerNotifiedAt: expect.any(Date),
      winnerNoticeOutcome: 'no_device',
    });
    // Kept like every other push that could not go out.
    const record = await notificationRecords.collection.findOne({ userId: new Types.ObjectId(a) });
    expect(record).toMatchObject({ type: 'push', status: 'failed', trigger: 'season_prize_won' });
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
  });

  it('pushes each winner in their own language, with the prize named in it', async () => {
    const ar = await player(100, { language: 'ar' });
    const fr = await player(90, { language: 'fr' });
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).resolves.toBe(2);

    const byUser = new Map(fcmMessages().map(m => [m.userId, m]));
    expect(byUser.get(ar)?.body).toContain('سكوتر كهربائي');
    expect(byUser.get(ar)?.body).toContain('1');
    expect(`${byUser.get(ar)?.title ?? ''}${byUser.get(ar)?.body ?? ''}`).not.toMatch(
      /[A-Za-z]{3}/u,
    );
    expect(byUser.get(fr)?.body).toContain('Trottinette électrique');
    expect(byUser.get(fr)?.title).toMatch(/gagné/u);
    expect(byUser.get(fr)?.data).toMatchObject({ type: 'voting_prize', cycleId, rank: '2' });
  });

  it('falls back to English for a winner with no language, or one we do not write in', async () => {
    const none = await player(100);
    const other = await player(90, { language: 'de' });
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await notifier.deliver(cycleId);

    const bodies = fcmMessages().map(m => m.body);
    expect(bodies).toEqual([
      'You finished #1 on the leaderboard and won the Electric Scooter. Claim your prize now!',
      'You finished #2 on the leaderboard and won the Electric Scooter. Claim your prize now!',
    ]);
    expect(pushedTo()).toEqual([none, other].sort());
  });

  it('keeps a sent push in the winner notification history, in the leaderboard channel', async () => {
    const a = await player(100, { language: 'ar' });
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await notifier.deliver(cycleId);

    const record = await notificationRecords.collection.findOne({ userId: new Types.ObjectId(a) });
    expect(record).toMatchObject({
      type: 'push',
      status: 'sent',
      channel: 'leaderboard',
      trigger: 'season_prize_won',
    });
    expect(String(record?.['title'])).toMatch(/[؀-ۿ]/u);
    expect(await standingOf(a)).toMatchObject({ winnerNoticeOutcome: 'sent' });
  });

  it('respects a winner who turned push off: nothing sent, settled, never retried', async () => {
    const off = await player(100, { push: false });
    const on = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).resolves.toBe(2);

    expect(pushedTo()).toEqual([on]);
    expect(await standingOf(off)).toMatchObject({
      winnerNoticePending: false,
      winnerNoticeOutcome: 'push_disabled',
    });
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
  });

  it('does not push a winner whose account was closed since the close', async () => {
    const closed = await player(100, { status: UserStatus.DELETED });
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).resolves.toBe(1);

    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await standingOf(closed)).toMatchObject({
      winnerNoticePending: false,
      winnerNoticeOutcome: 'account_closed',
    });
  });

  it('settles every winner when push is not configured (Firebase off), instead of retrying for 7 days', async () => {
    firebaseReady = false;
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).resolves.toBe(2);

    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await owedUsers(cycleId)).toEqual([]);
    expect(await standingOf(a)).toMatchObject({ winnerNoticeOutcome: 'push_unavailable' });
    expect(await standingOf(b)).toMatchObject({ winnerNoticeOutcome: 'push_unavailable' });
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
  });

  it('owes no push to an account with 0 points, though few played and it ranks inside the winners', async () => {
    const a = await player(100);
    await player(0);
    const cycleId = await season();

    await closeWithWinner(cycleId);

    expect(await owedUsers(cycleId)).toEqual([a]);
    expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
  });

  it('a push that throws (provider client error) counts as a failure to retry, not a crash', async () => {
    const a = await player(100);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    mockFcmSend.mockRejectedValue(new Error('socket hang up'));

    await expect(notifier.deliver(cycleId)).rejects.toThrow(/1 of 1/u);
    expect(await owedUsers(cycleId)).toEqual([a]);
  });
});
