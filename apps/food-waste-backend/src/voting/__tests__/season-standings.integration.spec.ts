/**
 * A closed season's winners and claim ranks, against a real MongoDB replica
 * set, over HTTP.
 *
 * The prize screens and both claims used to rank a closed season live, on
 * `LoyaltyAccount.totalPoints`, which is never reset per season and keeps
 * moving after the close. So who "won" a closed season changed as people kept
 * earning: someone notified as a winner could later be refused, and someone
 * who was not could claim. The close now freezes the leaderboard into
 * `SeasonStanding` in the same transaction as the status change, and every
 * reader of a closed season reads that.
 *
 * Real: VotingController, VotingAdminController, LoyaltyController (its prize
 * routes), VotingService (the closes), VotingPrizeService,
 * VotingPrizeAdminService, PrizeClaimService, SeasonStandingsService,
 * SeasonWinnerNotifier (its job runs as soon as the close queues it), every
 * model, RolesGuard, the production exception filter, envelope interceptor and
 * validation pipe. Stubbed: sign-in (a header names the user), the throttler,
 * push and email delivery, and the loyalty services the prize routes never
 * call.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { CycleStatus, PrizeCategory, UserRole, UserStatus } from '@foodwaste/shared';
import {
  ConflictException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { getQueueToken } from '@nestjs/bull';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { LoyaltyController } from '../../loyalty/loyalty.controller';
import { LoyaltyService } from '../../loyalty/loyalty.service';
import { LoyaltyAccount, LoyaltyAccountSchema } from '../../loyalty/schemas/loyalty-account.schema';
import { PrizeClaim, PrizeClaimSchema } from '../../loyalty/schemas/prize-claim.schema';
import { GamificationService } from '../../loyalty/services/gamification.service';
import { HeroWallService } from '../../loyalty/services/hero-wall.service';
import { PrizeClaimService } from '../../loyalty/services/prize-claim.service';
import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { NotificationService } from '../../notifications/services/notification.service';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { Counter, CounterSchema } from '../schemas/counter.schema';
import { SeasonStanding, SeasonStandingSchema } from '../schemas/season-standing.schema';
import { Vote, VoteSchema } from '../schemas/vote.schema';
import { VotingAuditLog, VotingAuditLogSchema } from '../schemas/voting-audit-log.schema';
import {
  VotingCycle,
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../schemas/voting-cycle.schema';
import { VotingEligibility, VotingEligibilitySchema } from '../schemas/voting-eligibility.schema';
import { FREEZE_BATCH_SIZE, SeasonStandingsService } from '../services/season-standings.service';
import {
  SeasonWinnerNotifier,
  type SeasonWinnerNoticeJob,
} from '../services/season-winner-notifier.service';
import { VotingPrizeAdminService } from '../services/voting-prize-admin.service';
import { VotingPrizeService } from '../services/voting-prize.service';
import { VotingAdminController } from '../voting-admin.controller';
import { VotingController } from '../voting.controller';
import { VotingCron } from '../voting.cron';
import { VotingService } from '../voting.service';

const MONGO_URI = requireMongoTestUri();
const HOUR_MS = 60 * 60 * 1000;
const PRIZE_ID = new Types.ObjectId();

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  json: Json;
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

describe('Closed season standings - frozen at the close (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let cycles: Model<Json>;
  let accounts: Model<Json>;
  let votes: Model<Json>;
  let claims: Model<Json>;
  let standings: Model<Json>;
  let establishments: Model<Json>;
  let users: Model<Json>;
  let voting: VotingService;
  let winnerNotifier: SeasonWinnerNotifier;
  let seasonStandings: SeasonStandingsService;
  let cron: VotingCron;
  /** The winner push goes through NotificationService; its delivery is stubbed. */
  const push = { sendNotification: jest.fn() };
  /** The winner push jobs runTally queues, run at once, so a test can wait for them. */
  let notifications: Promise<void>[] = [];
  const noticeQueue = {
    add: async (_name: string, job: SeasonWinnerNoticeJob): Promise<void> => {
      notifications.push(winnerNotifier.deliver(job.cycleId).then(() => undefined));
      await Promise.resolve();
    },
  };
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
      req.user = {
        userId,
        email: 'player@test.tn',
        role: req.headers['x-user-role'] ?? UserRole.CONSUMER,
      };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `season_standings_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const schemas: [string, mongoose.Schema][] = [
      [VotingCycle.name, VotingCycleSchema],
      [Vote.name, VoteSchema],
      [VotingEligibility.name, VotingEligibilitySchema],
      [VotingAuditLog.name, VotingAuditLogSchema],
      [Counter.name, CounterSchema],
      [LoyaltyAccount.name, LoyaltyAccountSchema],
      [PrizeClaim.name, PrizeClaimSchema],
      [Establishment.name, EstablishmentSchema],
      [User.name, UserSchema],
      [SeasonStanding.name, SeasonStandingSchema],
    ];
    const models = new Map<string, Model<Json>>();
    // Before any transaction: an index build takes a lock a transaction waits on.
    for (const [name, schema] of schemas) {
      const model = connection.model(name, schema) as unknown as Model<Json>;
      await model.createCollection();
      await model.syncIndexes();
      models.set(name, model);
    }
    const model = (name: string): Model<Json> => {
      const found = models.get(name);
      if (!found) {
        throw new Error(`No model ${name}`);
      }
      return found;
    };
    cycles = model(VotingCycle.name);
    accounts = model(LoyaltyAccount.name);
    votes = model(Vote.name);
    claims = model(PrizeClaim.name);
    standings = model(SeasonStanding.name);
    establishments = model(Establishment.name);
    users = model(User.name);

    const moduleRef = await Test.createTestingModule({
      controllers: [VotingController, VotingAdminController, LoyaltyController],
      providers: [
        VotingService,
        VotingPrizeService,
        VotingPrizeAdminService,
        PrizeClaimService,
        SeasonStandingsService,
        SeasonWinnerNotifier,
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: noticeQueue },
        ...schemas.map(([name]) => ({ provide: getModelToken(name), useValue: model(name) })),
        { provide: NotificationService, useValue: push },
        { provide: EmailNotificationService, useValue: sideChannel() },
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: LoyaltyService, useValue: sideChannel() },
        { provide: GamificationService, useValue: sideChannel() },
        { provide: HeroWallService, useValue: sideChannel() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    voting = moduleRef.get(VotingService);
    winnerNotifier = moduleRef.get(SeasonWinnerNotifier);
    seasonStandings = moduleRef.get(SeasonStandingsService);
    const cronLock = {
      runExclusive: async (_name: string, _ttl: number, fn: () => Promise<void>) => {
        await fn();
      },
    } as unknown as CronLockService;
    cron = new VotingCron(cycles as never, voting, cronLock);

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
    await Promise.all(notifications);
    notifications = [];
    push.sendNotification.mockReset();
    push.sendNotification.mockResolvedValue({ success: true });
    for (const m of [cycles, accounts, votes, claims, standings, establishments, users]) {
      await m.deleteMany({});
    }
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function call(
    method: 'GET' | 'POST',
    path: string,
    userId: string,
    body?: unknown,
    role: UserRole = UserRole.CONSUMER,
  ): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-user-id': userId, 'x-user-role': role },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Json;
    return { status: res.status, json };
  }

  const data = (reply: Reply): Json => reply.json['data'] as Json;

  /** A ranked player: an active account whose loyalty account has saved a bag. */
  async function player(
    points: number,
    over: { bags?: number; isActive?: boolean; accountId?: Types.ObjectId } = {},
  ): Promise<string> {
    const userId = nextId();
    await accounts.collection.insertOne({
      _id: over.accountId ?? nextId(),
      userId,
      totalPoints: points,
      availablePoints: points,
      lifetimePointsEarned: points,
      totalBagsSaved: over.bags ?? 1,
      totalOrdersCount: over.bags ?? 1,
      isActive: over.isActive ?? true,
    });
    await users.collection.insertOne({
      _id: userId,
      email: `player-${userId.toHexString()}@test.tn`,
      status: UserStatus.ACTIVE,
    });
    return userId.toHexString();
  }

  /** Points (and bags) earned after the close. */
  async function earn(userId: string, points: number, bags = 0): Promise<void> {
    await accounts.collection.updateOne(
      { userId: new Types.ObjectId(userId) },
      { $inc: { totalPoints: points, totalBagsSaved: bags } },
    );
  }

  /** A season whose ballot has closed and is due its tally; its goal was met. */
  async function ballotSeason(over: Json = {}): Promise<string> {
    const _id = new Types.ObjectId();
    cycleNumber += 1;
    const now = Date.now();
    await cycles.collection.insertOne({
      _id,
      name: `Season ${cycleNumber}`,
      cycleNumber,
      status: CycleStatus.BALLOT_OPEN,
      isLive: true,
      cycleStartDate: new Date(now - 180 * 24 * HOUR_MS),
      cycleEndDate: new Date(now - HOUR_MS),
      ballotOpensAt: new Date(now - 49 * HOUR_MS),
      ballotClosesAt: new Date(now - HOUR_MS),
      seasonBagTarget: 100,
      seasonBagProgress: 100,
      minimumBags: 1,
      recipientCount: 2,
      snapshotReady: true,
      prizes: [
        {
          _id: PRIZE_ID,
          name: 'Electric Scooter',
          description: 'A scooter',
          category: PrizeCategory.ELECTRIC_SCOOTER,
          value: '2000 DT',
        },
      ],
      ...over,
    } as never);
    return _id.toHexString();
  }

  async function voteFor(cycleId: string, userId: string): Promise<void> {
    await votes.collection.insertOne({
      cycleId: new Types.ObjectId(cycleId),
      userId: new Types.ObjectId(userId),
      prizeId: PRIZE_ID,
      pointsSnapshot: 1,
      votedAt: new Date(),
    });
  }

  /** The cron's close: BALLOT_OPEN -> TALLYING -> COMPLETED, winners notified. */
  async function closeBallot(cycleId: string): Promise<void> {
    const completed = await voting.closeBallotAndTally(cycleId);
    expect(completed?.status).toBe(CycleStatus.COMPLETED);
    await Promise.all(notifications);
  }

  async function establishment(): Promise<string> {
    const _id = new Types.ObjectId();
    await establishments.collection.insertOne({ _id, name: 'Boulangerie du Lac' });
    return _id.toHexString();
  }

  const notifiedUsers = (): string[] =>
    push.sendNotification.mock.calls.map(
      c => (c[0] as { target: { userId: string } }).target.userId,
    );

  // ── the grand prize ─────────────────────────────────────────────────────

  describe('the grand prize of a completed season', () => {
    it('keeps the winners shown after the close, whatever is earned since', async () => {
      const a = await player(100);
      const b = await player(90);
      await player(80);
      const d = await player(70);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, d);
      await closeBallot(cycleId);

      await earn(d, 500);

      const first = data(await call('GET', '/voting/my-prize', a));
      const second = data(await call('GET', '/voting/my-prize', b));
      const climber = data(await call('GET', '/voting/my-prize', d));
      expect(first).toMatchObject({ isWinner: true, rank: 1, cycleId });
      expect(second).toMatchObject({ isWinner: true, rank: 2, cycleId });
      expect(climber).toMatchObject({ isWinner: false, rank: null, cycleId });
    });

    it('lets a winner at the close claim, at the rank and points of the close', async () => {
      await player(100);
      const b = await player(90);
      const d = await player(70);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, d);
      await closeBallot(cycleId);
      await earn(d, 500);

      const reply = await call('POST', '/voting/claim-prize', b);

      expect(reply.status).toBe(201);
      expect(data(reply)).toMatchObject({ isWinner: true, rank: 2, hasClaimed: true });
      const claim = await claims.collection.findOne({ userId: new Types.ObjectId(b) });
      expect(claim).toMatchObject({ rank: 2, totalPoints: 90, source: 'voting' });
    });

    it('refuses someone who only climbed into the top ranks after the close', async () => {
      await player(100);
      await player(90);
      const d = await player(70);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, d);
      await closeBallot(cycleId);
      await earn(d, 500);

      const reply = await call('POST', '/voting/claim-prize', d);

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VOTING_PRIZE_TOP_ONLY');
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('notifies the winners of the close, once, also when asked again after points moved', async () => {
      const a = await player(100);
      const b = await player(90);
      const d = await player(70);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, d);
      await closeBallot(cycleId);
      expect(notifiedUsers().sort()).toEqual([a, b].sort());

      const owed = await standings.countDocuments({ winnerNoticePending: true });
      expect(owed).toBe(0);

      push.sendNotification.mockClear();
      await earn(d, 500);
      await winnerNotifier.deliver(cycleId);

      // Told once: the push is recorded on the frozen row, never sent again.
      expect(notifiedUsers()).toEqual([]);
    });

    it('breaks a tie at the close on the older account, and keeps it broken', async () => {
      const older = await player(100);
      const newer = await player(100);
      await player(50);
      const cycleId = await ballotSeason({ recipientCount: 1 });
      await voteFor(cycleId, newer);
      // What the live leaderboard said at the moment of the close.
      const atClose = await seasonStandings.liveWinners(3);
      await closeBallot(cycleId);

      // The frozen ranking is the live ranking of the close, tiebreak included.
      const frozen = await standings
        .find({ cycleId: new Types.ObjectId(cycleId) })
        .sort({ rank: 1 })
        .lean<{ userId: Types.ObjectId; rank: number; totalPoints: number }[]>();
      expect(
        frozen.map(r => ({
          userId: r.userId.toHexString(),
          rank: r.rank,
          pointsSnapshot: r.totalPoints,
        })),
      ).toEqual(atClose);

      await earn(newer, 1);

      expect(data(await call('GET', '/voting/my-prize', older))).toMatchObject({
        isWinner: true,
        rank: 1,
      });
      expect(data(await call('GET', '/voting/my-prize', newer))).toMatchObject({
        isWinner: false,
      });
    });

    it('shows the admin the same winners the app does', async () => {
      const a = await player(100);
      const b = await player(90);
      const c = await player(80);
      const d = await player(70);
      const cycleId = await ballotSeason();
      // Only C and D backed the winning prize: the vote picks the prize, not the winners.
      await voteFor(cycleId, c);
      await voteFor(cycleId, d);
      await closeBallot(cycleId);
      await earn(d, 500);

      const reply = await call(
        'GET',
        `/voting/admin/cycles/${cycleId}/winners`,
        new Types.ObjectId().toHexString(),
        undefined,
        UserRole.ADMIN,
      );

      expect(reply.status).toBe(200);
      expect(
        (reply.json['data'] as Json[]).map(r => ({
          userId: r['userId'],
          rank: r['rank'],
          pointsSnapshot: r['pointsSnapshot'],
        })),
      ).toEqual([
        { userId: a, rank: 1, pointsSnapshot: 100 },
        { userId: b, rank: 2, pointsSnapshot: 90 },
      ]);
    });
  });

  // ── closing once ────────────────────────────────────────────────────────

  describe('closing a season twice at once', () => {
    it('freezes one ranking when tallies race (cron and admin, two workers)', async () => {
      const ids = [await player(100), await player(90), await player(80)];
      const cycleId = await ballotSeason({ status: CycleStatus.TALLYING });
      await voteFor(cycleId, ids[2] as string);
      const admin = new Types.ObjectId().toHexString();

      const results = await Promise.allSettled([
        voting.manualTally(cycleId, admin),
        voting.manualTally(cycleId, admin),
        voting.manualTally(cycleId, admin),
        voting.manualTally(cycleId, admin),
      ]);
      await Promise.all(notifications);

      expect(results.some(r => r.status === 'fulfilled')).toBe(true);
      for (const r of results) {
        if (r.status === 'rejected') {
          expect(r.reason).toBeInstanceOf(ConflictException);
        }
      }
      const rows = await standings
        .find({ cycleId: new Types.ObjectId(cycleId) })
        .sort({ rank: 1 })
        .lean<{ userId: Types.ObjectId; rank: number }[]>();
      expect(rows.map(r => [r.userId.toHexString(), r.rank])).toEqual([
        [ids[0], 1],
        [ids[1], 2],
        [ids[2], 3],
      ]);
      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.COMPLETED);
      expect(cycle?.['standingsFrozenAt']).toBeInstanceOf(Date);
      // Winners told once: two winners, two pushes.
      expect(push.sendNotification).toHaveBeenCalledTimes(2);
    });

    it('closes nothing when the freeze fails, so the tally can run again', async () => {
      const ids = [await player(100), await player(90), await player(80)];
      const cycleId = await ballotSeason();
      await voteFor(cycleId, ids[0] as string);
      // A stray row at rank 3 makes the third insert of the freeze fail, after
      // ranks 1 and 2 were written.
      const stray = { cycleId: new Types.ObjectId(cycleId), userId: nextId(), rank: 3 };
      await standings.collection.insertOne(stray);

      await expect(voting.closeBallotAndTally(cycleId)).rejects.toThrow();

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
      expect(cycle?.['standingsFrozenAt'] ?? null).toBeNull();
      expect(cycle?.['winnerPrizeId'] ?? null).toBeNull();
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
      expect(push.sendNotification).not.toHaveBeenCalled();

      await standings.collection.deleteOne({ rank: 3, userId: stray.userId });
      const retried = await voting.manualTally(cycleId, new Types.ObjectId().toHexString());
      await Promise.all(notifications);

      expect(retried.status).toBe(CycleStatus.COMPLETED);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(3);
    });

    it('freezes one ranking when two workers expire the same season', async () => {
      await player(100);
      await player(90);
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });

      const results = await Promise.all([
        voting.expireCycle(cycleId),
        voting.expireCycle(cycleId),
        voting.expireCycle(cycleId),
      ]);

      expect(results.filter(r => r !== null)).toHaveLength(1);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(2);
      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.EXPIRED);
      expect(cycle?.['standingsFrozenAt']).toBeInstanceOf(Date);
    });
  });

  // ── the discount ────────────────────────────────────────────────────────

  // ── a tally that died ───────────────────────────────────────────────────

  describe('a tally left in TALLYING', () => {
    it('is finished by the next ballot-close run, standings and all', async () => {
      const a = await player(100);
      const b = await player(90);
      await player(80);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        updatedAt: new Date(Date.now() - HOUR_MS),
      });
      await voteFor(cycleId, b);

      await cron.checkBallotClose();
      await Promise.all(notifications);

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.COMPLETED);
      expect(cycle?.['standingsFrozenAt']).toBeInstanceOf(Date);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(3);
      expect(notifiedUsers().sort()).toEqual([a, b].sort());
    });

    it('leaves a tally that may still be running alone', async () => {
      await player(100);
      const cycleId = await ballotSeason({ status: CycleStatus.TALLYING, updatedAt: new Date() });
      await voteFor(cycleId, await player(90));

      await cron.checkBallotClose();

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
      expect(await standings.countDocuments({})).toBe(0);
    });
  });

  describe('the discount of an ended season', () => {
    it('sends a winner at the close to the grand prize, though they have since dropped', async () => {
      await player(100);
      const b = await player(90);
      const d = await player(70);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, d);
      await closeBallot(cycleId);
      await earn(d, 500);

      const status = data(await call('GET', '/loyalty/prize-claim/status', b));
      const reply = await call('POST', '/loyalty/prize-claim/discount', b, {
        establishmentId: await establishment(),
      });

      expect(status).toMatchObject({ rank: 2, eligiblePrizeType: 'grand_prize' });
      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('LEADERBOARD_CLAIM_GRAND_PRIZE');
    });

    it('pays the discount at the rank and points of the close to someone who climbed since', async () => {
      await player(100);
      await player(90);
      await player(80);
      const d = await player(70);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, d);
      await closeBallot(cycleId);
      await earn(d, 500);

      const reply = await call('POST', '/loyalty/prize-claim/discount', d, {
        establishmentId: await establishment(),
      });

      expect(reply.status).toBe(201);
      expect(data(reply)).toMatchObject({ prizeType: 'discount', rank: 4, totalPoints: 70 });
    });

    it('keeps the rank of an expired season, and leaves out who had saved no bag by then', async () => {
      await player(100);
      const late = await player(90, { bags: 0 });
      const ranked = await player(80);
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      expect(await voting.expireCycle(cycleId)).not.toBeNull();

      await earn(late, 1000, 3);
      await earn(ranked, 2000);

      const lateStatus = data(await call('GET', '/loyalty/prize-claim/status', late));
      const lateClaim = await call('POST', '/loyalty/prize-claim/discount', late, {
        establishmentId: await establishment(),
      });
      const rankedStatus = data(await call('GET', '/loyalty/prize-claim/status', ranked));

      expect(lateStatus).toMatchObject({ rank: null, eligiblePrizeType: null });
      expect(lateClaim.status).toBe(400);
      expect(lateClaim.json['code']).toBe('LEADERBOARD_NOT_LISTED');
      // Rank 3 at the close (the bagless account still holds a place), not 1 now.
      expect(rankedStatus).toMatchObject({
        rank: 3,
        eligiblePrizeType: 'discount',
        targetReached: false,
      });
    });

    it('is not claimable while the season past its end is still being decided', async () => {
      await player(100);
      await player(90);
      // Third: a discount rank, so nothing but the open ballot stands in the way.
      const a = await player(80);
      await ballotSeason({ status: CycleStatus.BALLOT_OPEN });

      const status = data(await call('GET', '/loyalty/prize-claim/status', a));
      const reply = await call('POST', '/loyalty/prize-claim/discount', a, {
        establishmentId: await establishment(),
      });

      expect(status).toEqual({
        hasClaimed: false,
        claim: null,
        eligiblePrizeType: null,
        rank: null,
        targetReached: false,
        recipientCount: 0,
        discountPercent: 10,
      });
      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('CHALLENGE_NOT_ENDED');
      expect(await claims.countDocuments({})).toBe(0);
    });

    // No stored record says where anyone stood when these closed, so they are
    // still ranked live, as they always were.
    it.each([
      ['no standingsFrozenAt at all', {}],
      ['standingsFrozenAt: null', { standingsFrozenAt: null }],
    ])('still ranks live a season closed before standings were frozen (%s)', async (_l, legacy) => {
      await player(100);
      const d = await player(70);
      await ballotSeason({
        ...legacy,
        status: CycleStatus.COMPLETED,
        isLive: null,
        winnerPrizeId: PRIZE_ID,
        winner: {
          prizeId: PRIZE_ID,
          name: 'Electric Scooter',
          totalWeightedVotes: 1,
          voterCount: 1,
          announcedAt: new Date(),
        },
        recipientCount: 1,
      });
      await earn(d, 500);

      expect(data(await call('GET', '/voting/my-prize', d))).toMatchObject({
        isWinner: true,
        rank: 1,
      });
      expect(data(await call('GET', '/loyalty/prize-claim/status', d))).toMatchObject({
        rank: 1,
      });
    });
  });

  // ── owner rules (2026-10-25) and the season being claimed ──────────────

  describe('an account with 0 points earns nothing', () => {
    it('is not a winner though it ranks inside the winners because few played', async () => {
      const a = await player(50);
      const zero = await player(0);
      const cycleId = await ballotSeason({ recipientCount: 3 });
      await voteFor(cycleId, a);
      await closeBallot(cycleId);

      const status = data(await call('GET', '/loyalty/prize-claim/status', zero));
      const myPrize = data(await call('GET', '/voting/my-prize', zero));
      const grand = await call('POST', '/voting/claim-prize', zero);
      const discount = await call('POST', '/loyalty/prize-claim/discount', zero, {
        establishmentId: await establishment(),
      });

      expect(status).toMatchObject({ rank: null, eligiblePrizeType: null, recipientCount: 3 });
      expect(myPrize).toMatchObject({ isWinner: false, rank: null, cycleId });
      expect(grand.status).toBe(400);
      expect(grand.json['code']).toBe('VOTING_PRIZE_TOP_ONLY');
      expect(discount.status).toBe(400);
      expect(discount.json['code']).toBe('PRIZE_NO_POINTS');
      expect(await claims.countDocuments({})).toBe(0);
      // Told only the winner with points.
      expect(notifiedUsers()).toEqual([a]);
    });

    it('leaves the winners to the accounts with points, and the admin sees the same', async () => {
      const a = await player(50);
      await player(0);
      const cycleId = await ballotSeason({ recipientCount: 3 });
      await voteFor(cycleId, a);
      await closeBallot(cycleId);

      const claimed = await call('POST', '/voting/claim-prize', a);
      const admin = await call(
        'GET',
        `/voting/admin/cycles/${cycleId}/winners`,
        new Types.ObjectId().toHexString(),
        undefined,
        UserRole.ADMIN,
      );

      expect(claimed.status).toBe(201);
      expect(data(claimed)).toMatchObject({ isWinner: true, rank: 1, hasClaimed: true });
      expect((admin.json['data'] as Json[]).map(r => r['userId'])).toEqual([a]);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
    });

    it('gets no discount below the winners, refused before anything is written; one with points does', async () => {
      await player(100);
      await player(90);
      const low = await player(10);
      const zero = await player(0);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, low);
      await closeBallot(cycleId);

      const refused = await call('POST', '/loyalty/prize-claim/discount', zero, {
        establishmentId: await establishment(),
      });
      const paid = await call('POST', '/loyalty/prize-claim/discount', low, {
        establishmentId: await establishment(),
      });

      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('PRIZE_NO_POINTS');
      expect(paid.status).toBe(201);
      expect(data(paid)).toMatchObject({ prizeType: 'discount', rank: 3, totalPoints: 10 });
      expect(await claims.countDocuments({ userId: new Types.ObjectId(zero) })).toBe(0);
    });

    it('answers the refusal in the language of the request (Arabic)', async () => {
      await player(100);
      const zero = await player(0);
      const cycleId = await ballotSeason({ recipientCount: 1 });
      await voteFor(cycleId, zero);
      await closeBallot(cycleId);

      const res = await fetch(`${base}/loyalty/prize-claim/discount`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': 'ar',
          'x-user-id': zero,
          'x-user-role': UserRole.CONSUMER,
        },
        body: JSON.stringify({ establishmentId: await establishment() }),
      });
      const json = (await res.json()) as Json;

      expect(res.status).toBe(400);
      expect(json['code']).toBe('PRIZE_NO_POINTS');
      expect(String(json['message'])).toMatch(/[؀-ۿ]/u);
    });

    it('with points but no bag saved by the close is still not listed for the discount', async () => {
      await player(100);
      await player(90);
      const bagless = await player(50, { bags: 0 });
      const cycleId = await ballotSeason();
      await voteFor(cycleId, bagless);
      await closeBallot(cycleId);

      const reply = await call('POST', '/loyalty/prize-claim/discount', bagless, {
        establishmentId: await establishment(),
      });

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('LEADERBOARD_NOT_LISTED');
    });

    it('earns nothing in a season closed before standings were frozen (ranked live)', async () => {
      const a = await player(100);
      const zero = await player(0);
      await ballotSeason({
        status: CycleStatus.COMPLETED,
        isLive: null,
        winnerPrizeId: PRIZE_ID,
        winner: {
          prizeId: PRIZE_ID,
          name: 'Electric Scooter',
          totalWeightedVotes: 1,
          voterCount: 1,
          announcedAt: new Date(),
        },
        recipientCount: 2,
      });

      const myPrize = data(await call('GET', '/voting/my-prize', zero));
      const grand = await call('POST', '/voting/claim-prize', zero);
      const discount = await call('POST', '/loyalty/prize-claim/discount', zero, {
        establishmentId: await establishment(),
      });

      expect(myPrize).toMatchObject({ isWinner: false, rank: null });
      expect(grand.status).toBe(400);
      expect(grand.json['code']).toBe('VOTING_PRIZE_TOP_ONLY');
      expect(discount.status).toBe(400);
      expect(discount.json['code']).toBe('PRIZE_NO_POINTS');
      expect(data(await call('GET', '/voting/my-prize', a))).toMatchObject({
        isWinner: true,
        rank: 1,
      });
      expect(await claims.countDocuments({})).toBe(0);
    });
  });

  describe('the season being claimed', () => {
    it('a completed season nobody voted in has no grand prize: no older season stands in, its top ranks get the discount', async () => {
      const top = await player(100);
      await player(90);
      const older = await ballotSeason();
      await voteFor(older, top);
      await closeBallot(older);
      const latest = await ballotSeason();
      await closeBallot(latest);
      const latestNumber = cycleNumber;

      const myPrize = data(await call('GET', '/voting/my-prize', top));
      const status = data(await call('GET', '/loyalty/prize-claim/status', top));
      const grand = await call('POST', '/voting/claim-prize', top);
      const discount = await call('POST', '/loyalty/prize-claim/discount', top, {
        establishmentId: await establishment(),
      });

      expect(myPrize).toMatchObject({ isWinner: false, cycleId: latest, prizeName: null });
      expect(status).toMatchObject({ rank: 1, eligiblePrizeType: 'discount' });
      expect(grand.status).toBe(400);
      expect(grand.json['code']).toBe('VOTING_NO_COMPLETED_CYCLE');
      expect(discount.status).toBe(201);
      expect(data(discount)).toMatchObject({ prizeType: 'discount', cycleNumber: latestNumber });
      expect(await claims.countDocuments({ source: 'voting' })).toBe(0);
    });

    it('a season that completes before its end date is the one both prizes are claimed for', async () => {
      // The previous season ended, by date, with these two at the top.
      const winner = await player(10);
      const other = await player(20);
      await player(30);
      const previous = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      expect(await voting.expireCycle(previous)).not.toBeNull();
      // This season met its goal early: its ballot closed, its end date is ahead.
      await earn(winner, 1000);
      const current = await ballotSeason({
        cycleEndDate: new Date(Date.now() + 30 * 24 * HOUR_MS),
        recipientCount: 1,
      });
      const currentNumber = cycleNumber;
      await voteFor(current, other);
      await closeBallot(current);

      const myPrize = data(await call('GET', '/voting/my-prize', winner));
      const status = data(await call('GET', '/loyalty/prize-claim/status', winner));
      const steered = await call('POST', '/loyalty/prize-claim/discount', winner, {
        establishmentId: await establishment(),
      });
      const discount = await call('POST', '/loyalty/prize-claim/discount', other, {
        establishmentId: await establishment(),
      });

      expect(myPrize).toMatchObject({ isWinner: true, rank: 1, cycleId: current });
      expect(status).toMatchObject({ rank: 1, eligiblePrizeType: 'grand_prize' });
      expect(steered.status).toBe(400);
      expect(steered.json['code']).toBe('LEADERBOARD_CLAIM_GRAND_PRIZE');
      expect(discount.status).toBe(201);
      expect(data(discount)).toMatchObject({ cycleNumber: currentNumber, rank: 3 });
    });
  });

  // ── the order ranks are written and read in ─────────────────────────────

  describe('the order the ranks are written and read in', () => {
    const adminWinners = async (cycleId: string): Promise<string[]> => {
      const reply = await call(
        'GET',
        `/voting/admin/cycles/${cycleId}/winners`,
        new Types.ObjectId().toHexString(),
        undefined,
        UserRole.ADMIN,
      );
      expect(reply.status).toBe(200);
      return (reply.json['data'] as Json[]).map(r => String(r['userId']));
    };

    /** A completed season closed before standings were frozen: ranked live. */
    const legacyCompleted = async (recipientCount: number): Promise<string> => {
      const cycleId = await ballotSeason({
        status: CycleStatus.COMPLETED,
        isLive: null,
        winnerPrizeId: PRIZE_ID,
        winner: {
          prizeId: PRIZE_ID,
          name: 'Electric Scooter',
          totalWeightedVotes: 1,
          voterCount: 1,
          announcedAt: new Date(),
        },
        recipientCount,
      });
      return cycleId;
    };

    /** An account older than every other (the smallest id), whenever it is stored. */
    const OLDEST_ACCOUNT = new Types.ObjectId('000000000000000000000001');

    /**
     * The indexes that happen to return the ranking order on their own. The
     * order is the query's sort, not whichever of them the planner picks: the
     * release step builds indexes on deploy and skips a collection too large
     * to build on, so a query can run without them until an admin builds
     * them. Each ordering case runs with every index, and again without these.
     */
    const rankingIndexes = (): [Model<Json>, Record<string, number>][] => [
      [accounts, { totalPoints: -1 }],
      [accounts, { isActive: 1, totalPoints: -1, _id: 1 }],
      [standings, { cycleId: 1, rank: 1 }],
    ];

    describe.each([
      ['with every index built', false],
      ['before the ranking indexes are built', true],
    ])('%s', (_label, withoutRankingIndexes) => {
      beforeAll(async () => {
        if (!withoutRankingIndexes) {
          return;
        }
        for (const [model, key] of rankingIndexes()) {
          const index = (await model.collection.indexes()).find(
            ix => JSON.stringify(ix.key) === JSON.stringify(key),
          );
          if (!index?.name) {
            throw new Error(`No index ${JSON.stringify(key)} to drop`);
          }
          await model.collection.dropIndex(index.name);
        }
      });

      afterAll(async () => {
        if (withoutRankingIndexes) {
          await accounts.syncIndexes();
          await standings.syncIndexes();
        }
      });

      it('freezes a tie on the older account, though the newer one was stored first', async () => {
        const newer = await player(100);
        const older = await player(100, { accountId: OLDEST_ACCOUNT });
        const cycleId = await ballotSeason({ recipientCount: 1 });
        await voteFor(cycleId, newer);
        await closeBallot(cycleId);

        const frozen = await standings
          .find({ cycleId: new Types.ObjectId(cycleId) })
          .sort({ rank: 1 })
          .lean<{ userId: Types.ObjectId; rank: number }[]>();
        expect(frozen.map(r => [r.userId.toHexString(), r.rank])).toEqual([
          [older, 1],
          [newer, 2],
        ]);
        expect(await adminWinners(cycleId)).toEqual([older]);
      });

      it('ranks the same tie live, in a season closed before standings were frozen', async () => {
        const newer = await player(100);
        const older = await player(100, { accountId: OLDEST_ACCOUNT });
        const cycleId = await legacyCompleted(1);

        expect(await adminWinners(cycleId)).toEqual([older]);
        expect(data(await call('GET', '/voting/my-prize', newer))).toMatchObject({
          isWinner: false,
        });
      });

      it('lists the frozen winners in rank order, not in the order of their ids', async () => {
        // The lower rank has the smaller user id.
        const second = await player(50);
        const first = await player(100);
        const cycleId = await ballotSeason({ recipientCount: 2 });
        await voteFor(cycleId, second);
        await closeBallot(cycleId);

        expect(await adminWinners(cycleId)).toEqual([first, second]);
      });
    });

    it('has no winners for a season with no prize slots, live or frozen', async () => {
      await player(100);
      await player(90);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, await player(80));
      await closeBallot(cycleId);

      // MongoDB reads limit(0) as "no limit": the guard is what keeps it empty.
      for (const count of [0, -1]) {
        expect(await seasonStandings.liveWinners(count)).toEqual([]);
        expect(await seasonStandings.frozenWinners(cycleId, count)).toEqual([]);
      }
    });

    it(`freezes a leaderboard longer than one insert batch (${FREEZE_BATCH_SIZE}) whole, or not at all`, async () => {
      const total = FREEZE_BATCH_SIZE + 1;
      const accountIds = Array.from({ length: total }, () => nextId());
      await accounts.collection.insertMany(
        accountIds.map((_id, i) => ({
          _id,
          userId: nextId(),
          totalPoints: total - i,
          availablePoints: total - i,
          lifetimePointsEarned: total - i,
          totalBagsSaved: 1,
          totalOrdersCount: 1,
          isActive: true,
        })),
      );
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      const ofCycle = { cycleId: new Types.ObjectId(cycleId) };
      // A stray row at the one rank of the second batch: the first batch is
      // written, then the second fails, so the close must take both back.
      const strayUser = nextId();
      await standings.collection.insertOne({ ...ofCycle, userId: strayUser, rank: total });

      await expect(voting.expireCycle(cycleId)).rejects.toThrow();

      expect(await standings.countDocuments(ofCycle)).toBe(1);
      const unchanged = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(unchanged?.['status']).toBe(CycleStatus.ACTIVE);

      await standings.collection.deleteOne({ userId: strayUser });
      expect(await voting.expireCycle(cycleId)).not.toBeNull();

      const rows = await standings
        .find(ofCycle)
        .sort({ rank: 1 })
        .lean<{ rank: number; totalPoints: number }[]>();
      expect(rows).toHaveLength(total);
      expect(rows.every((row, i) => row.rank === i + 1 && row.totalPoints === total - i)).toBe(
        true,
      );
    }, 60_000);
  });

  // ── closeSeason, called directly ────────────────────────────────────────

  describe('closeSeason', () => {
    let sessions: ClientSession[];

    beforeEach(() => {
      sessions = [];
      const original = connection.startSession.bind(connection);
      jest.spyOn(connection, 'startSession').mockImplementation((async (...args: unknown[]) => {
        const session = await (original as (...a: unknown[]) => Promise<ClientSession>)(...args);
        sessions.push(session);
        return session;
      }) as never);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const expireActive = async (session: ClientSession): Promise<VotingCycleDocument | null> => {
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      const expired = await cycles.findOneAndUpdate(
        { _id: new Types.ObjectId(cycleId), status: CycleStatus.ACTIVE },
        { $set: { status: CycleStatus.EXPIRED, isLive: null, standingsFrozenAt: new Date() } },
        { new: true, session },
      );
      return expired as unknown as VotingCycleDocument | null;
    };

    it('returns null and freezes nothing when the season was not in the state the close expects, and ends its session', async () => {
      await player(100);

      const closed = await seasonStandings.closeSeason(async () => {
        await Promise.resolve();
        return null;
      });

      expect(closed).toBeNull();
      expect(await standings.countDocuments({})).toBe(0);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.hasEnded).toBe(true);
    });

    it('ends its session when the close throws, and freezes nothing', async () => {
      await player(100);

      await expect(
        seasonStandings.closeSeason(async () => {
          await Promise.resolve();
          throw new Error('close failed');
        }),
      ).rejects.toThrow('close failed');

      expect(await standings.countDocuments({})).toBe(0);
      expect(sessions[0]?.hasEnded).toBe(true);
    });

    it('ends its session when the close wins, with the standings frozen', async () => {
      await player(100);

      const closed = await seasonStandings.closeSeason(expireActive);

      expect(closed?.status).toBe(CycleStatus.EXPIRED);
      expect(await standings.countDocuments({})).toBe(1);
      expect(sessions[0]?.hasEnded).toBe(true);
    });
  });

  // ── a tally that loses the race to close ────────────────────────────────

  describe('a tally that loses the race to close', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Another writer closes the season just before this tally's guarded close. */
    function closedByAnotherWriterFirst(cycleId: string): void {
      const original = cycles.findOneAndUpdate.bind(cycles);
      jest.spyOn(cycles, 'findOneAndUpdate').mockImplementationOnce((async (...args: unknown[]) => {
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          { $set: { status: CycleStatus.COMPLETED } },
        );
        const result: unknown = await (original as (...a: unknown[]) => Promise<unknown>)(...args);
        return result;
      }) as never);
    }

    async function tallyingSeason(): Promise<string> {
      await player(100);
      const cycleId = await ballotSeason({ status: CycleStatus.TALLYING });
      await voteFor(cycleId, await player(90));
      return cycleId;
    }

    it('answers the admin 409 VOTING_CYCLE_CHANGED in their language, and freezes and queues nothing', async () => {
      const cycleId = await tallyingSeason();
      closedByAnotherWriterFirst(cycleId);

      const res = await fetch(`${base}/voting/admin/cycles/${cycleId}/tally`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': 'fr',
          'x-user-id': new Types.ObjectId().toHexString(),
          'x-user-role': UserRole.ADMIN,
        },
      });
      const json = (await res.json()) as Json;

      expect(res.status).toBe(409);
      expect(json['code']).toBe('VOTING_CYCLE_CHANGED');
      expect(String(json['message'])).toMatch(/a changé/);
      expect(await standings.countDocuments({})).toBe(0);
      expect(notifications).toHaveLength(0);
    });

    it('is null to the cron (resumeTally), not an error', async () => {
      const cycleId = await tallyingSeason();
      closedByAnotherWriterFirst(cycleId);

      await expect(voting.resumeTally(cycleId)).resolves.toBeNull();

      expect(await standings.countDocuments({})).toBe(0);
    });

    it('is not mistaken for a lost race when the close fails otherwise: resumeTally rethrows', async () => {
      const cycleId = await tallyingSeason();
      // A stray row at rank 1 makes the freeze fail.
      await standings.collection.insertOne({
        cycleId: new Types.ObjectId(cycleId),
        userId: nextId(),
        rank: 1,
      });

      const failure = await voting.resumeTally(cycleId).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(ConflictException);
      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
    });
  });

  describe('the winner push a tally queues', () => {
    it('queues no winner push for a season nobody voted in; one with a prize queues one', async () => {
      await player(100);
      const unvoted = await ballotSeason();

      await closeBallot(unvoted);

      expect(notifications).toHaveLength(0);
      expect(await standings.countDocuments({ winnerNoticePending: true })).toBe(0);

      const voted = await ballotSeason();
      await voteFor(voted, await player(90));
      await closeBallot(voted);

      expect(notifications).toHaveLength(1);
    });
  });
});
