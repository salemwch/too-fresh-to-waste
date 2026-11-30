/**
 * The season winner push is owed from the close until it is sent, against a
 * real MongoDB replica set and a real Bull queue on Redis.
 *
 * It used to be sent fire-and-forget after the close committed, with no
 * MongoDB record: a crash between the commit and the push dropped it, a failed
 * push was only logged, and nothing recorded who had been told. Now the close
 * marks its winners owed the push on their `SeasonStanding` rows, before the
 * season reads as closed; one job per season sends it and records each winner;
 * a sweep queues the season again when its job was lost.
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
import { CycleStatus, PointReasonCode, UserStatus } from '@foodwaste/shared';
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
  SeasonStandingDraft,
  SeasonStandingDraftSchema,
} from '../schemas/season-standing-draft.schema';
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
  SWEEP_SEASONS,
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
  /** NotificationPreference.channels.leaderboard.push; none stored when omitted. */
  leaderboardPush?: boolean;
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
  let drafts: Model<unknown>;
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
    drafts = connection.model(
      SeasonStandingDraft.name,
      SeasonStandingDraftSchema,
    ) as unknown as Model<unknown>;
    // Before any transaction: an index build takes a lock a transaction waits on.
    for (const model of [
      cycles,
      accounts,
      standings,
      drafts,
      users,
      preferences,
      notificationRecords,
    ] as Model<unknown>[]) {
      await model.createCollection();
      await model.syncIndexes();
    }
    seasonStandings = new SeasonStandingsService(
      standings,
      accounts,
      cycles,
      users as never,
      drafts as never,
    );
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
      // One bag saved in the season: the grand prize bar of these seasons.
      pointsHistory: [
        {
          orderId: new Types.ObjectId(),
          reasonCode: PointReasonCode.ORDER_PICKUP,
          points: 10,
          bagCount: 1,
          createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        },
      ],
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
      ...(over.leaderboardPush !== undefined
        ? { channels: { leaderboard: { push: over.leaderboardPush } } }
        : {}),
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
      // Every player here saved one bag in the season: enough for its grand prize.
      minimumBags: 1,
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

  /** runTally's close: the freeze, then the guarded status write with the winner. */
  async function closeWithWinner(cycleId: string): Promise<void> {
    const closed = await seasonStandings.closeSeason({
      cycleId,
      from: CycleStatus.TALLYING,
      set: {
        status: CycleStatus.COMPLETED,
        isLive: null,
        winner: { prizeId: PRIZE_ID, name: 'Electric Scooter', announcedAt: new Date() },
        winnerPrizeId: PRIZE_ID,
      },
      prizeElected: true,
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

  /** The season as a close that long ago left it: closed, and its rows ranked, then. */
  async function closedAgo(cycleId: string, ms: number): Promise<void> {
    await seasonClosedAgo(cycleId, ms);
    await rankedAgo(cycleId, ms);
  }

  /** When the season closed (`standingsFrozenAt`): the push window counts from it. */
  async function seasonClosedAgo(cycleId: string, ms: number): Promise<void> {
    await cycles.collection.updateOne(
      { _id: new Types.ObjectId(cycleId) },
      { $set: { standingsFrozenAt: new Date(Date.now() - ms) } },
    );
  }

  /** When its rows were ranked, which may be well before the close. */
  async function rankedAgo(cycleId: string, ms: number): Promise<void> {
    await standings.collection.updateMany(
      { cycleId: new Types.ObjectId(cycleId) },
      { $set: { createdAt: new Date(Date.now() - ms) } },
    );
  }

  const afterGrace = (): Date => new Date(Date.now() + SEASON_WINNER_NOTICE_GRACE_MS + 1000);

  it('the close writes the prize winners owed a push, and no one else', async () => {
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

    await seasonStandings.closeSeason({
      cycleId,
      from: CycleStatus.ACTIVE,
      set: { status: CycleStatus.EXPIRED, isLive: null },
      prizeElected: false,
    });

    expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
    expect(await owedUsers(cycleId)).toEqual([]);
  });

  it('a close whose freeze fails part way owes nothing until it closes, then owes its winners', async () => {
    const a = await player(100);
    const cycleId = await season();
    jest.spyOn(accounts, 'find').mockImplementationOnce((() => {
      throw new Error('lost the database part way');
    }) as never);

    try {
      await expect(closeWithWinner(cycleId)).rejects.toThrow('lost the database part way');
    } finally {
      jest.restoreAllMocks();
    }
    expect(await standings.countDocuments({ winnerNoticePending: true })).toBe(0);

    await closeWithWinner(cycleId);
    expect(await owedUsers(cycleId)).toEqual([a]);
  });

  it('a close that ranked its winners and then failed pushes nobody until the season is closed', async () => {
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    const original = cycles.findOneAndUpdate.bind(cycles);
    jest.spyOn(cycles, 'findOneAndUpdate').mockImplementation(((...args: unknown[]) => {
      const update = args[1] as { $set?: Json } | undefined;
      if (update?.$set && 'standingsFrozenAt' in update.$set) {
        return Promise.reject(new Error('lost the close write'));
      }
      return (original as (...x: unknown[]) => unknown)(...args);
    }) as never);
    try {
      await expect(closeWithWinner(cycleId)).rejects.toThrow('lost the close write');
    } finally {
      jest.restoreAllMocks();
    }
    await rankedAgo(cycleId, 10 * 60 * 1000);

    await expect(notifier.sendOwed()).resolves.toBe(0);
    await expect(notifier.deliver(cycleId)).resolves.toBe(0);
    expect(mockFcmSend).not.toHaveBeenCalled();

    await closeWithWinner(cycleId);
    await expect(notifier.deliver(cycleId)).resolves.toBe(2);
    expect(pushedTo()).toEqual([a, b].sort());
  });

  it('counts the push window from the close, not from when the rows were ranked', async () => {
    const a = await player(100);
    const longRanked = await season();
    await closeWithWinner(longRanked);
    // Ranked eight days ago by a run that never closed; closed by the retry just now.
    await rankedAgo(longRanked, SEASON_WINNER_NOTICE_WINDOW_MS + 24 * 60 * 60 * 1000);
    await seasonClosedAgo(longRanked, 10 * 60 * 1000);

    await expect(notifier.sendOwed()).resolves.toBe(1);
    await runQueuedJobs();
    expect(pushedTo()).toEqual([a]);

    await standings.collection.deleteMany({});
    mockFcmSend.mockClear();
    await player(90);
    const longClosed = await season();
    await closeWithWinner(longClosed);
    // Closed eight days ago; rows that read as recent change nothing.
    await rankedAgo(longClosed, 10 * 60 * 1000);
    await seasonClosedAgo(longClosed, SEASON_WINNER_NOTICE_WINDOW_MS + 24 * 60 * 60 * 1000);

    await expect(notifier.deliver(longClosed)).resolves.toBe(0);
    await expect(notifier.sendOwed()).resolves.toBe(0);
    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await owedUsers(longClosed)).toEqual([]);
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

  it('tells apart a winner who turned only leaderboard pushes off: category_off, settled', async () => {
    const off = await player(100, { leaderboardPush: false });
    const on = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).resolves.toBe(2);

    expect(pushedTo()).toEqual([on]);
    expect(await standingOf(off)).toMatchObject({
      winnerNoticePending: false,
      winnerNoticeOutcome: 'category_off',
    });
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
  });

  it('does not push a winner whose account was closed since the close', async () => {
    const closed = await player(100);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    // Closed after the close (a closed account at the close takes no rank).
    await users.collection.updateOne(
      { _id: new Types.ObjectId(closed) },
      { $set: { status: UserStatus.DELETED } },
    );

    await expect(notifier.deliver(cycleId)).resolves.toBe(1);

    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await standingOf(closed)).toMatchObject({
      winnerNoticePending: false,
      winnerNoticeOutcome: 'account_closed',
    });
  });

  // L1-10: Firebase down at the close (missing or expired credentials) is
  // fixed by a redeploy; the winners must still be told inside the window.
  it('keeps every winner owed while push is not configured, and tells them once it is back', async () => {
    firebaseReady = false;
    const a = await player(100);
    const b = await player(90);
    const cycleId = await season();
    await closeWithWinner(cycleId);

    await expect(notifier.deliver(cycleId)).rejects.toThrow(/2 of 2/u);

    expect(mockFcmSend).not.toHaveBeenCalled();
    expect(await owedUsers(cycleId)).toEqual([a, b]);
    expect(await standingOf(a)).toMatchObject({
      winnerNoticePending: true,
      winnerNoticeOutcome: null,
    });

    firebaseReady = true;
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(1);
    await runQueuedJobs();

    expect(pushedTo()).toEqual([a, b].sort());
    expect(await standingOf(a)).toMatchObject({ winnerNoticeOutcome: 'sent' });
  });

  it('drops a winner whose push stayed unavailable for the whole window as expired', async () => {
    firebaseReady = false;
    const a = await player(100);
    const cycleId = await season();
    await closeWithWinner(cycleId);
    await expect(notifier.deliver(cycleId)).rejects.toThrow();
    await closedAgo(cycleId, SEASON_WINNER_NOTICE_WINDOW_MS + 60 * 1000);

    await expect(notifier.sendOwed()).resolves.toBe(0);

    expect(await standingOf(a)).toMatchObject({
      winnerNoticePending: false,
      winnerNoticeOutcome: 'expired',
    });
  });

  // L1-16, winner half: a bounded sweep must not be filled by the same seasons
  // every time when their pushes fail every time.
  describe('the sweep, with seasons whose pushes fail every time', () => {
    /** `count` closed seasons, one owed winner each, the first closed longest ago. */
    async function owedSeasons(count: number, now: number): Promise<string[]> {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const cycleId = new Types.ObjectId();
        ids.push(cycleId.toHexString());
        const closedAt = new Date(now - SEASON_WINNER_NOTICE_GRACE_MS - (count - i) * 60 * 1000);
        seq += 1;
        await cycles.collection.insertOne({
          _id: cycleId,
          name: `Season ${seq}`,
          cycleNumber: seq,
          status: CycleStatus.COMPLETED,
          recipientCount: 1,
          standingsFrozenAt: closedAt,
        });
        await standings.collection.insertOne({
          cycleId,
          userId: new Types.ObjectId(),
          rank: 1,
          totalPoints: 100,
          totalBagsSaved: 1,
          winnerNoticePending: true,
          winnerNotifiedAt: null,
          winnerNoticeOutcome: null,
          createdAt: new Date(now - SEASON_WINNER_NOTICE_GRACE_MS - (count - i) * 60 * 1000),
        });
      }
      return ids;
    }

    const queuedCycles = async (): Promise<string[]> => {
      const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
      return jobs.map(job => (job.data as SeasonWinnerNoticeJob).cycleId).sort();
    };

    it('steps a queued season aside, so the next sweep reaches the newer one', async () => {
      const now = Date.now();
      const ids = await owedSeasons(SWEEP_SEASONS + 1, now);

      await notifier.sendOwed(new Date(now));
      expect(await queuedCycles()).toEqual(ids.slice(0, SWEEP_SEASONS).sort());
      // The jobs fail and are gone; the same seasons are still owed.
      await queue.empty();

      await notifier.sendOwed(new Date(now));

      expect(await queuedCycles()).toEqual([ids[SWEEP_SEASONS] as string]);
    });

    it('takes a season never swept before the seasons waiting again after a failure', async () => {
      const now = Date.now();
      const failing = await owedSeasons(SWEEP_SEASONS, now);
      await notifier.sendOwed(new Date(now));
      await queue.empty();
      const waitOver = await standings.collection
        .find({ cycleId: { $in: failing.map(id => new Types.ObjectId(id)) } })
        .toArray();
      const later =
        Math.max(...waitOver.map(row => (row['winnerNoticeNextSweepAt'] as Date).getTime())) + 1000;
      // A newer season, closed after all of them, owed its push for the first time.
      const [fresh] = await owedSeasons(1, later);

      await notifier.sendOwed(new Date(later));

      const queued = await queuedCycles();
      expect(queued).toHaveLength(SWEEP_SEASONS);
      expect(queued).toContain(fresh);
    });

    it('takes a season again once its wait is over, waiting longer each time', async () => {
      const now = Date.now();
      const [cycleId] = await owedSeasons(1, now);
      const waitOf = async (): Promise<number> => {
        const row = await standings.collection.findOne({ cycleId: new Types.ObjectId(cycleId) });
        return (row?.['winnerNoticeNextSweepAt'] as Date).getTime();
      };

      await expect(notifier.sendOwed(new Date(now))).resolves.toBe(1);
      const firstWait = (await waitOf()) - now;
      await queue.empty();
      await expect(notifier.sendOwed(new Date(now + firstWait - 1000))).resolves.toBe(0);
      const later = now + firstWait + 1000;
      await expect(notifier.sendOwed(new Date(later))).resolves.toBe(1);

      expect((await waitOf()) - later).toBeGreaterThan(firstWait);
      const row = await standings.collection.findOne({ cycleId: new Types.ObjectId(cycleId) });
      expect(row?.['winnerNoticeSweptCount']).toBe(2);
    });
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
