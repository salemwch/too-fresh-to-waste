/**
 * The live grand prize race (concept D, "Lock in your spot"): each player's
 * progress toward the season's bag bar, the "would win now" chips on the
 * leaderboard, the one-time "spot locked in" flag, and the last-week reminder.
 *
 * Real: LoyaltyController, LoyaltyService (its database path),
 * SeasonProgressService, SeasonStandingsService, SeasonQualifyReminderService,
 * every model, MongoDB. Stubbed: the Redis cache (an in-memory map with the
 * same get/set contract), push delivery (NotificationService), and the
 * services the endpoints under test never reach.
 */
import { CycleStatus, PointReasonCode, UserRole, UserStatus } from '@foodwaste/shared';
import {
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CacheService } from '../../common/services/cache.service';
import { LoyaltyController } from '../../loyalty/loyalty.controller';
import { LoyaltyService } from '../../loyalty/loyalty.service';
import { LoyaltyAccount, LoyaltyAccountSchema } from '../../loyalty/schemas/loyalty-account.schema';
import { GamificationService } from '../../loyalty/services/gamification.service';
import { HeroWallService } from '../../loyalty/services/hero-wall.service';
import { PrizeClaimService } from '../../loyalty/services/prize-claim.service';
import { NotificationService } from '../../notifications/services/notification.service';
import { NotificationTrigger } from '../../notifications/types/notification.types';
import { User, UserSchema } from '../../users/schemas/user.schema';
import {
  SeasonQualifyReminder,
  SeasonQualifyReminderSchema,
} from '../schemas/season-qualify-reminder.schema';
import { SeasonStanding, SeasonStandingSchema } from '../schemas/season-standing.schema';
import { VotingCycle, VotingCycleSchema } from '../schemas/voting-cycle.schema';
import { SeasonProgressService } from '../services/season-progress.service';
import {
  SEASON_QUALIFY_REMINDER_LEAD_MS,
  SeasonQualifyReminderService,
} from '../services/season-qualify-reminder.service';
import { SeasonStandingsService } from '../services/season-standings.service';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  json: Json;
}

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

/** Redis's get/set contract, in memory: JSON in, JSON out, as CacheService stores it. */
class MemoryCache {
  readonly store = new Map<string, string>();
  readonly ttl = new Map<string, number>();
  async get<T>(key: string): Promise<T | null> {
    const raw = this.store.get(key);
    await Promise.resolve();
    return raw === undefined ? null : (JSON.parse(raw) as T);
  }
  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.store.set(key, JSON.stringify(value));
    this.ttl.set(key, ttlSeconds);
    await Promise.resolve();
  }
}

describe('Live season progress, prize chips and the qualify reminder (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let cycles: Model<Json>;
  let accounts: Model<Json>;
  let users: Model<Json>;
  let reminders: Model<Json>;
  let progress: SeasonProgressService;
  let reminder: SeasonQualifyReminderService;
  const cache = new MemoryCache();
  const push = { sendNotification: jest.fn() };
  let seq = 0;
  let cycleNumber = 0;

  /** Ascending ids: an account created later is the newer one on a tie. */
  const nextId = (): Types.ObjectId => {
    seq += 1;
    return new Types.ObjectId(`${Date.now().toString(16)}${seq.toString(16).padStart(13, '0')}`);
  };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx
        .switchToHttp()
        .getRequest<{ headers: Record<string, string | undefined>; user?: unknown }>();
      const userId = req.headers['x-user-id'];
      if (!userId) {
        throw new UnauthorizedException();
      }
      req.user = { userId, email: 'player@test.tn', role: UserRole.CONSUMER };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `season_progress_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const schemas: [string, mongoose.Schema][] = [
      [VotingCycle.name, VotingCycleSchema],
      [LoyaltyAccount.name, LoyaltyAccountSchema],
      [User.name, UserSchema],
      [SeasonStanding.name, SeasonStandingSchema],
      [SeasonQualifyReminder.name, SeasonQualifyReminderSchema],
    ];
    const models = new Map<string, Model<Json>>();
    for (const [name, schema] of schemas) {
      const model = connection.model(name, schema) as unknown as Model<Json>;
      await model.createCollection();
      await model.syncIndexes();
      models.set(name, model);
    }
    const model = (name: string): Model<Json> => models.get(name) as Model<Json>;
    cycles = model(VotingCycle.name);
    accounts = model(LoyaltyAccount.name);
    users = model(User.name);
    reminders = model(SeasonQualifyReminder.name);

    const loyalty = new LoyaltyService(
      accounts as never,
      sideChannel(),
      sideChannel(),
      sideChannel(),
      sideChannel(),
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [LoyaltyController],
      providers: [
        SeasonProgressService,
        SeasonStandingsService,
        SeasonQualifyReminderService,
        ...schemas.map(([name]) => ({ provide: getModelToken(name), useValue: model(name) })),
        // The standings service reads the drafts collection only while closing a season.
        { provide: getModelToken('SeasonStandingDraft'), useValue: sideChannel() },
        { provide: CacheService, useValue: cache },
        { provide: NotificationService, useValue: push },
        { provide: LoyaltyService, useValue: loyalty },
        { provide: GamificationService, useValue: sideChannel() },
        { provide: PrizeClaimService, useValue: sideChannel() },
        { provide: HeroWallService, useValue: sideChannel() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    progress = moduleRef.get(SeasonProgressService);
    reminder = moduleRef.get(SeasonQualifyReminderService);

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    cache.store.clear();
    cache.ttl.clear();
    push.sendNotification.mockReset();
    push.sendNotification.mockResolvedValue({ success: true });
    for (const m of [cycles, accounts, users, reminders]) {
      await m.deleteMany({});
    }
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function call(
    method: 'GET' | 'POST',
    path: string,
    userId: string,
    body?: Json,
  ): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-user-id': userId },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : {}) as Json };
  }

  const data = (reply: Reply): Json | null => reply.json['data'] as Json | null;

  const seasonProgress = async (userId: string): Promise<Json | null> => {
    const reply = await call('GET', '/loyalty/season-progress', userId);
    expect(reply.status).toBe(200);
    return data(reply);
  };

  /** The rows of the first leaderboard page, by user id. */
  const boardRows = async (userId: string): Promise<Map<string, Json>> => {
    const reply = await call('GET', '/loyalty/leaderboard?limit=50', userId);
    expect(reply.status).toBe(200);
    const rows = (data(reply) as { entries: Json[] }).entries;
    return new Map(rows.map(r => [r['userId'] as string, r]));
  };

  /** An order row of `bags` bags saved `daysAgo` days ago. */
  const bagRow = (bags: number, daysAgo = 2): Json => ({
    orderId: nextId(),
    reasonCode: PointReasonCode.ORDER_PICKUP,
    reason: 'Order picked up',
    points: 10,
    bagCount: bags,
    createdAt: new Date(Date.now() - daysAgo * DAY_MS),
  });

  async function player(
    points: number,
    over: {
      bags?: number;
      rows?: Json[];
      userStatus?: string;
      showRealName?: boolean;
    } = {},
  ): Promise<string> {
    const userId = nextId();
    const bags = over.bags ?? 1;
    await accounts.collection.insertOne({
      _id: nextId(),
      userId,
      totalPoints: points,
      availablePoints: points,
      lifetimePointsEarned: points,
      totalBagsSaved: bags,
      totalOrdersCount: bags,
      pointsHistory: over.rows ?? (bags > 0 ? [bagRow(bags)] : []),
      isActive: true,
      leaderboardConsent: { given: true, showRealName: over.showRealName ?? true },
    });
    await users.collection.insertOne({
      _id: userId,
      email: `player-${userId.toHexString()}@test.tn`,
      firstName: 'Player',
      lastName: userId.toHexString().slice(-4),
      status: over.userStatus ?? UserStatus.ACTIVE,
      preferences: { language: 'en' },
    });
    return userId.toHexString();
  }

  /** A season in play: started 30 days ago, ending in `endsInDays` days. */
  async function liveSeason(over: Json = {}, endsInDays = 30): Promise<string> {
    const _id = new Types.ObjectId();
    cycleNumber += 1;
    await cycles.collection.insertOne({
      _id,
      name: `Season ${cycleNumber}`,
      cycleNumber,
      status: CycleStatus.ACTIVE,
      isLive: true,
      cycleStartDate: new Date(Date.now() - 30 * DAY_MS),
      cycleEndDate: new Date(Date.now() + endsInDays * DAY_MS),
      seasonBagTarget: 100,
      seasonBagProgress: 0,
      recipientCount: 1,
      discountPercent: 10,
      ...over,
    } as never);
    return _id.toHexString();
  }

  // ── progress ────────────────────────────────────────────────────────────

  describe('GET /loyalty/season-progress', () => {
    it('is null with no season in play', async () => {
      const a = await player(100, { bags: 20 });
      expect(await seasonProgress(a)).toBeNull();
    });

    it('is null once the season has closed (its standings frozen)', async () => {
      const a = await player(100, { bags: 20 });
      await liveSeason({ standingsFrozenAt: new Date() });
      expect(await seasonProgress(a)).toBeNull();
    });

    it('holds a season stored without a minimum to 18: 17 bags short by 1, 18 qualified', async () => {
      const short = await player(100, { bags: 17 });
      const enough = await player(90, { bags: 18 });
      await liveSeason();
      await progress.refreshLiveWinners();

      expect(await seasonProgress(short)).toMatchObject({
        minimumBags: 18,
        bagsThisSeason: 17,
        bagsToQualify: 1,
        qualified: false,
        rank: 1,
        prizeNow: false,
        // One slot, and the one winner ranks below: 1 more bag takes it.
        winsOnceQualified: true,
      });
      expect(await seasonProgress(enough)).toMatchObject({
        bagsThisSeason: 18,
        bagsToQualify: 0,
        qualified: true,
        rank: 2,
        prizeNow: true,
        winsOnceQualified: true,
      });
    });

    it('reads the bar the admin set: 5 bags qualify at a minimum of 5', async () => {
      const a = await player(100, { bags: 5 });
      await liveSeason({ minimumBags: 5 });
      await progress.refreshLiveWinners();
      expect(await seasonProgress(a)).toMatchObject({
        minimumBags: 5,
        qualified: true,
        prizeNow: true,
      });
    });

    it('is out of the prize zone behind the qualified players who fill every slot', async () => {
      await player(100, { bags: 18 });
      await player(90, { bags: 18 });
      const third = await player(80, { bags: 3 });
      await liveSeason({ recipientCount: 2 });
      await progress.refreshLiveWinners();
      expect(await seasonProgress(third)).toMatchObject({
        rank: 3,
        qualified: false,
        bagsToQualify: 15,
        prizeNow: false,
        winsOnceQualified: false,
      });
    });

    it('is in the prize zone at any rank while fewer players qualify than there are slots', async () => {
      await player(100, { bags: 18 });
      await player(90, { bags: 2 });
      const third = await player(80, { bags: 3 });
      await liveSeason({ recipientCount: 2 });
      await progress.refreshLiveWinners();
      expect(await seasonProgress(third)).toMatchObject({
        rank: 3,
        prizeNow: false,
        winsOnceQualified: true,
      });
    });

    it('does not know the prize zone before the first refresh, and drops one made under another rule', async () => {
      const a = await player(100, { bags: 17 });
      const cycleId = await liveSeason();
      expect(await seasonProgress(a)).toMatchObject({ winsOnceQualified: null, prizeNow: false });

      await progress.refreshLiveWinners();
      expect(await seasonProgress(a)).toMatchObject({ winsOnceQualified: true });

      // The admin lowers the bar: the stored winners were decided under 18.
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $set: { minimumBags: 10 } },
      );
      expect(await seasonProgress(a)).toMatchObject({
        minimumBags: 10,
        qualified: true,
        prizeNow: false,
        winsOnceQualified: null,
      });
      await progress.refreshLiveWinners();
      expect(await seasonProgress(a)).toMatchObject({ prizeNow: true, winsOnceQualified: true });
    });

    it('counts only the bags saved since the season started', async () => {
      const a = await player(100, { rows: [bagRow(10, 40), bagRow(8, 2)] });
      await liveSeason();
      expect(await seasonProgress(a)).toMatchObject({ bagsThisSeason: 8, bagsToQualify: 10 });
    });

    it('has no rank and no prize zone with 0 points, nor without a loyalty account', async () => {
      const zero = await player(0, { bags: 0 });
      const stranger = nextId().toHexString();
      await liveSeason();
      await progress.refreshLiveWinners();
      for (const userId of [zero, stranger]) {
        expect(await seasonProgress(userId)).toMatchObject({
          bagsThisSeason: 0,
          bagsToQualify: 18,
          qualified: false,
          rank: null,
          prizeNow: false,
          winsOnceQualified: false,
          lockedInSeen: false,
        });
      }
    });

    it('remembers the "spot locked in" sheet for this season only', async () => {
      const a = await player(100, { bags: 18 });
      const first = await liveSeason();
      expect(await seasonProgress(a)).toMatchObject({ lockedInSeen: false });

      const seen = await call('POST', '/loyalty/season-progress/locked-in-seen', a, {
        cycleId: first,
      });
      expect(seen.status).toBe(204);
      expect(await seasonProgress(a)).toMatchObject({ lockedInSeen: true });

      // The next season starts unseen.
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(first) },
        { $set: { isLive: null, status: CycleStatus.COMPLETED, standingsFrozenAt: new Date() } },
      );
      await liveSeason();
      expect(await seasonProgress(a)).toMatchObject({ lockedInSeen: false });
    });

    it('records nothing when no season is in play', async () => {
      const a = await player(100, { bags: 18 });
      const seen = await call('POST', '/loyalty/season-progress/locked-in-seen', a, {
        cycleId: new Types.ObjectId().toHexString(),
      });
      expect(seen.status).toBe(204);
      const account = await accounts.collection.findOne({ userId: new Types.ObjectId(a) });
      expect(account?.['seasonLockedInSeenCycleId'] ?? null).toBeNull();
    });

    it('marks only the season it names: a season that changed meanwhile stays unseen', async () => {
      const a = await player(100, { bags: 18 });
      const first = await liveSeason();
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(first) },
        { $set: { isLive: null, status: CycleStatus.COMPLETED, standingsFrozenAt: new Date() } },
      );
      await liveSeason();

      const stale = await call('POST', '/loyalty/season-progress/locked-in-seen', a, {
        cycleId: first,
      });

      expect(stale.status).toBe(204);
      expect(await seasonProgress(a)).toMatchObject({ lockedInSeen: false });
    });

    it.each([
      ['missing', {}],
      ['not an id', { cycleId: 'season-1' }],
    ])('refuses a %s cycleId with 400 and records nothing', async (_label, body) => {
      const a = await player(100, { bags: 18 });
      await liveSeason();

      const seen = await call('POST', '/loyalty/season-progress/locked-in-seen', a, body);

      expect(seen.status).toBe(400);
      expect(await seasonProgress(a)).toMatchObject({ lockedInSeen: false });
    });

    it('drops winners stored under another winner count, or other dates', async () => {
      const a = await player(100, { bags: 18 });
      const cycleId = await liveSeason();
      const _id = new Types.ObjectId(cycleId);
      await progress.refreshLiveWinners();
      expect(await seasonProgress(a)).toMatchObject({ prizeNow: true });

      await cycles.collection.updateOne({ _id }, { $set: { recipientCount: 2 } });
      expect(await seasonProgress(a)).toMatchObject({ prizeNow: false, winsOnceQualified: null });

      await progress.refreshLiveWinners();
      await cycles.collection.updateOne(
        { _id },
        { $set: { cycleEndDate: new Date(Date.now() + 40 * DAY_MS) } },
      );
      expect(await seasonProgress(a)).toMatchObject({ prizeNow: false, winsOnceQualified: null });
    });

    it.each([CycleStatus.BALLOT_OPEN, CycleStatus.TALLYING])(
      'is still in play while the season is %s',
      async status => {
        const a = await player(100, { bags: 18 });
        await liveSeason({ status });
        await progress.refreshLiveWinners();

        expect(await seasonProgress(a)).toMatchObject({ qualified: true, rank: 1, prizeNow: true });
      },
    );

    it('ranks no switched-off loyalty account, as the prize ranking does not', async () => {
      const a = await player(100, { bags: 18 });
      await accounts.collection.updateOne(
        { userId: new Types.ObjectId(a) },
        { $set: { isActive: false } },
      );
      await liveSeason();
      await progress.refreshLiveWinners();

      expect(await seasonProgress(a)).toMatchObject({
        rank: null,
        prizeNow: false,
        winsOnceQualified: false,
      });
    });

    it('keeps the live winners for 30 minutes, six refreshes', async () => {
      const cycleId = await liveSeason();
      await progress.refreshLiveWinners();

      expect(cache.ttl.get(`season:live-winners:${cycleId}`)).toBe(30 * 60);
    });

    it('counts a bag saved after the end date while the season has not closed', async () => {
      // Ended a day ago, the ballot still open: the close counts bags to itself.
      const a = await player(100, { rows: [bagRow(17, 10), bagRow(1, 0.5)] });
      await liveSeason({ status: CycleStatus.BALLOT_OPEN }, -1);
      await progress.refreshLiveWinners();

      expect(await seasonProgress(a)).toMatchObject({
        bagsThisSeason: 18,
        qualified: true,
        prizeNow: true,
      });
    });

    it('sends the default percent for a season stored before the field', async () => {
      const a = await player(100);
      const cycleId = await liveSeason();
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $unset: { discountPercent: '' } },
      );

      expect(await seasonProgress(a)).toMatchObject({ discountPercent: 10 });
    });
  });

  // ── the leaderboard chips ───────────────────────────────────────────────

  describe('the prizeNow chip on the leaderboard', () => {
    it('passes over a suspended qualified player, as the close ranks ACTIVE accounts only', async () => {
      await player(100, { bags: 18, userStatus: UserStatus.SUSPENDED });
      const next = await player(90, { bags: 18 });
      await liveSeason();
      await progress.refreshLiveWinners();

      expect(await progress.prizeNowIds()).toEqual(new Set([next]));
    });

    it('passes over rank 1 with 17 bags and marks rank 2 with 18', async () => {
      const short = await player(100, { bags: 17 });
      const enough = await player(90, { bags: 18 });
      await liveSeason();
      await progress.refreshLiveWinners();

      const rows = await boardRows(short);
      expect(rows.get(short)).toMatchObject({ rank: 1, prizeNow: false });
      expect(rows.get(enough)).toMatchObject({ rank: 2, prizeNow: true });
    });

    it('marks an anonymous winner without sending anyone a bag count', async () => {
      const hidden = await player(100, { bags: 18, showRealName: false });
      const viewer = await player(10, { bags: 1 });
      await liveSeason();
      await progress.refreshLiveWinners();

      const rows = await boardRows(viewer);
      expect(rows.get(hidden)).toMatchObject({ isAnonymous: true, prizeNow: true });
      for (const row of rows.values()) {
        expect(Object.keys(row)).not.toEqual(
          expect.arrayContaining(['bagsThisSeason', 'bagsToQualify', 'qualified']),
        );
      }
    });

    it('marks nobody before the first refresh, with no season, or after the close', async () => {
      const a = await player(100, { bags: 18 });
      expect((await boardRows(a)).get(a)).toMatchObject({ prizeNow: false });

      const cycleId = await liveSeason();
      expect((await boardRows(a)).get(a)).toMatchObject({ prizeNow: false });
      await progress.refreshLiveWinners();
      expect((await boardRows(a)).get(a)).toMatchObject({ prizeNow: true });

      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $set: { standingsFrozenAt: new Date() } },
      );
      expect((await boardRows(a)).get(a)).toMatchObject({ prizeNow: false });
    });

    it("marks the caller's own entry when it sits below the first page", async () => {
      // Five accounts ahead fill a page of five; the caller is rank 6 and the only qualified one.
      for (const points of [100, 90, 80, 70, 60]) {
        await player(points, { bags: 1 });
      }
      const me = await player(50, { bags: 18 });
      await liveSeason();
      await progress.refreshLiveWinners();

      const reply = await call('GET', '/loyalty/leaderboard?limit=5', me);
      expect(data(reply)).toMatchObject({
        currentUserEntry: { userId: me, rank: 6, prizeNow: true },
      });
    });
  });

  // ── the reminder ────────────────────────────────────────────────────────

  describe('the last-week qualify reminder', () => {
    const remindedUsers = (): string[] =>
      push.sendNotification.mock.calls.map(
        c => (c[0] as { target: { userId: string } }).target.userId,
      );

    it('reminds a prize-rank player short of the bar once, and no one qualified', async () => {
      const short = await player(100, { bags: 15 });
      await player(90, { bags: 18 });
      await liveSeason({ recipientCount: 2 }, 3);

      expect(await reminder.remindDue()).toBe(1);
      expect(await reminder.remindDue()).toBe(0);

      expect(remindedUsers()).toEqual([short]);
      const sent = push.sendNotification.mock.calls[0]?.[0] as {
        trigger: string;
        payload: { body: string };
      };
      expect(sent.trigger).toBe(NotificationTrigger.SEASON_QUALIFY_REMINDER);
      // The app routes a tap by the data's trigger; without it a tap lands on Home.
      expect(
        (push.sendNotification.mock.calls[0]?.[0] as { payload: { data: Json } }).payload.data,
      ).toMatchObject({ trigger: 'season_qualify_reminder' });
      expect(sent.payload.body).toBe(
        "You're #1. Save 3 more bags before the season ends to qualify for the grand prize.",
      );
      expect(await reminders.countDocuments({})).toBe(1);
      expect(await reminders.findOne({}).lean()).toMatchObject({
        bagsToQualify: 3,
        outcome: 'sent',
      });
    });

    it('reminds no one outside the prize places, before the last week, or after the end', async () => {
      await player(100, { bags: 18 });
      await player(90, { bags: 2 });
      const cycleId = await liveSeason({ recipientCount: 1 }, 3);
      expect(await reminder.remindDue()).toBe(0);

      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $set: { recipientCount: 2 } },
      );
      const early = new Date(Date.now() + 3 * DAY_MS - SEASON_QUALIFY_REMINDER_LEAD_MS - DAY_MS);
      expect(await reminder.remindDue(early)).toBe(0);
      const late = new Date(Date.now() + 3 * DAY_MS + 1);
      expect(await reminder.remindDue(late)).toBe(0);
      expect(push.sendNotification).not.toHaveBeenCalled();

      // The edge of the week reminds.
      const lead = new Date(Date.now() + 3 * DAY_MS - SEASON_QUALIFY_REMINDER_LEAD_MS + 1000);
      expect(await reminder.remindDue(lead)).toBe(1);
    });

    it('skips a suspended account and records why a push did not go', async () => {
      await player(100, { bags: 1, userStatus: UserStatus.SUSPENDED });
      const off = await player(90, { bags: 1 });
      await liveSeason({ recipientCount: 2 }, 3);
      push.sendNotification.mockResolvedValue({
        success: false,
        error: 'blocked_by_preferences',
      });

      expect(await reminder.remindDue()).toBe(0);
      expect(remindedUsers()).toEqual([off]);
      expect(await reminders.find({}).lean()).toEqual([
        expect.objectContaining({
          userId: new Types.ObjectId(off),
          outcome: 'blocked_by_preferences',
        }),
      ]);
    });

    it('reminds a pending account, as the winner push reaches one', async () => {
      const pending = await player(100, { bags: 2, userStatus: UserStatus.PENDING });
      await liveSeason({}, 3);

      expect(await reminder.remindDue()).toBe(1);
      expect(remindedUsers()).toEqual([pending]);
    });

    it('goes on to the next player when one reminder fails', async () => {
      const first = await player(100, { bags: 1 });
      const second = await player(90, { bags: 1 });
      await liveSeason({ recipientCount: 2 }, 3);
      push.sendNotification.mockRejectedValueOnce(new Error('provider down'));

      expect(await reminder.remindDue()).toBe(1);

      expect(remindedUsers()).toEqual([first, second]);
      // The failed one keeps its row, so it is never sent twice; its outcome is unknown.
      expect(await reminders.findOne({ userId: new Types.ObjectId(first) }).lean()).toMatchObject({
        outcome: null,
      });
      expect(await reminders.findOne({ userId: new Types.ObjectId(second) }).lean()).toMatchObject({
        outcome: 'sent',
      });
    });

    it("writes the reminder in the player's language", async () => {
      const a = await player(100, { bags: 0 });
      await users.collection.updateOne(
        { _id: new Types.ObjectId(a) },
        { $set: { 'preferences.language': 'ar' } },
      );
      await liveSeason({ minimumBags: 5 }, 3);
      expect(await reminder.remindDue()).toBe(1);
      const sent = push.sendNotification.mock.calls[0]?.[0] as { payload: { body: string } };
      expect(sent.payload.body).toBe(
        'أنت في المرتبة 1. عدد الأكياس المتبقية لتتأهل قبل نهاية الموسم: 5.',
      );
    });
  });
});
