/**
 * A closed season's winners and claim ranks, against a real MongoDB replica
 * set, over HTTP.
 *
 * The prize screens and both claims used to rank a closed season live, on
 * `LoyaltyAccount.totalPoints`, which is never reset per season and keeps
 * moving after the close. So who "won" a closed season changed as people kept
 * earning: someone notified as a winner could later be refused, and someone
 * who was not could claim. The close now freezes the leaderboard into
 * `SeasonStanding`, in resumable batches before the status change, and every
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
import {
  CycleStatus,
  PointReasonCode,
  PrizeCategory,
  UserRole,
  UserStatus,
} from '@foodwaste/shared';
import {
  ConflictException,
  Logger,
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
import mongoose, { Connection, Model, Types } from 'mongoose';

import { prizeImageCleanupStub } from '../../../test/helpers/prize-image-cleanup-stub';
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
import { SeasonProgressService } from '../services/season-progress.service';
import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { NotificationService } from '../../notifications/services/notification.service';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { Counter, CounterSchema } from '../schemas/counter.schema';
import {
  SeasonStandingDraft,
  SeasonStandingDraftSchema,
} from '../schemas/season-standing-draft.schema';
import { SeasonStanding, SeasonStandingSchema } from '../schemas/season-standing.schema';
import { Vote, VoteSchema } from '../schemas/vote.schema';
import { VotingAuditLog, VotingAuditLogSchema } from '../schemas/voting-audit-log.schema';
import {
  VotingCycle,
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../schemas/voting-cycle.schema';
import { VotingEligibility, VotingEligibilitySchema } from '../schemas/voting-eligibility.schema';
import {
  FREEZE_BATCH_SIZE,
  FREEZE_LEASE_MS,
  type RankedSeason,
  SeasonStandingsService,
} from '../services/season-standings.service';
import {
  SeasonWinnerNotifier,
  type SeasonWinnerNoticeJob,
} from '../services/season-winner-notifier.service';
import { VotingPrizeAdminService } from '../services/voting-prize-admin.service';
import { VotingPrizeService } from '../services/voting-prize.service';
import { VotingAdminController } from '../voting-admin.controller';
import { VotingController } from '../voting.controller';
import { VotingCron } from '../voting.cron';
import type { SeasonRolloverService } from '../services/season-rollover.service';
import { MAX_TALLY_ATTEMPTS } from '../voting.constants';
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
  let drafts: Model<Json>;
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
      [SeasonStandingDraft.name, SeasonStandingDraftSchema],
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
    drafts = model(SeasonStandingDraft.name);
    establishments = model(Establishment.name);
    users = model(User.name);

    const moduleRef = await Test.createTestingModule({
      controllers: [VotingController, VotingAdminController, LoyaltyController],
      providers: [
        VotingService,
        prizeImageCleanupStub(),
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
        { provide: SeasonProgressService, useValue: sideChannel() },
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
    // Auto mode is season-half-year.integration.spec.ts's subject; off here.
    const rollover = {
      startNextSeasonIfDue: jest.fn().mockResolvedValue(null),
    } as unknown as SeasonRolloverService;
    cron = new VotingCron(cycles as never, voting, cronLock, rollover);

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
    for (const m of [cycles, accounts, votes, claims, standings, drafts, establishments, users]) {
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

  /**
   * The order rows behind `bags` bags saved two days ago: inside every season
   * these tests close, so they count toward its grand prize bar (`minimumBags`).
   */
  const bagRows = (bags: number): Json[] =>
    bags > 0
      ? [
          {
            orderId: nextId(),
            reasonCode: PointReasonCode.ORDER_PICKUP,
            reason: 'Order picked up',
            points: 10,
            bagCount: bags,
            createdAt: new Date(Date.now() - 2 * 24 * HOUR_MS),
          },
        ]
      : [];

  /** A ranked player: an active account whose loyalty account has saved a bag. */
  async function player(
    points: number,
    over: {
      bags?: number;
      isActive?: boolean;
      accountId?: Types.ObjectId;
      /** The user's status; null stores no user at all. */
      userStatus?: string | null;
    } = {},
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
      pointsHistory: bagRows(over.bags ?? 1),
      isActive: over.isActive ?? true,
    });
    if (over.userStatus !== null) {
      await users.collection.insertOne({
        _id: userId,
        email: `player-${userId.toHexString()}@test.tn`,
        status: over.userStatus ?? UserStatus.ACTIVE,
      });
    }
    return userId.toHexString();
  }

  /** The freeze's `nth` read of the accounts fails (a lost connection part way). */
  function failAccountsRead(nth = 1): void {
    const original = accounts.find.bind(accounts);
    let reads = 0;
    jest.spyOn(accounts, 'find').mockImplementation(((...args: unknown[]) => {
      reads += 1;
      if (reads === nth) {
        throw new Error('lost the database part way');
      }
      return (original as (...a: unknown[]) => unknown)(...args);
    }) as never);
  }

  /** The account's user, as an admin action leaves it. */
  async function setUserStatus(userId: string, status: string): Promise<void> {
    await users.collection.updateOne({ _id: new Types.ObjectId(userId) }, { $set: { status } });
  }

  /** The loyalty account switched off or back on (admin-user-events listener). */
  async function setLoyaltyActive(userId: string, isActive: boolean): Promise<void> {
    await accounts.collection.updateOne(
      { userId: new Types.ObjectId(userId) },
      { $set: { isActive } },
    );
  }

  /** `count` ranked players stored in bulk, with points count..1; their user ids, best first. */
  async function manyPlayers(count: number): Promise<Types.ObjectId[]> {
    const userIds = Array.from({ length: count }, () => nextId());
    await accounts.collection.insertMany(
      userIds.map((userId, i) => ({
        _id: nextId(),
        userId,
        totalPoints: count - i,
        availablePoints: count - i,
        lifetimePointsEarned: count - i,
        totalBagsSaved: 1,
        totalOrdersCount: 1,
        pointsHistory: bagRows(1),
        isActive: true,
      })),
    );
    await users.collection.insertMany(
      userIds.map(_id => ({
        _id,
        email: `bulk-${_id.toHexString()}@test.tn`,
        status: UserStatus.ACTIVE,
      })),
    );
    return userIds;
  }

  /** The season as it stood before its close: read live, as one in play is. */
  async function liveSeason(cycleId: string): Promise<RankedSeason> {
    const season = await cycles.findById(cycleId).lean();
    return { ...(season as never as RankedSeason), standingsFrozenAt: null };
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
      const atClose = await seasonStandings.winners({
        ...(await liveSeason(cycleId)),
        recipientCount: 3,
      });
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

  // ── the season's bag bar for the grand prize (owner, 2026-10-26) ────────

  describe("the grand prize asks the season's minimumBags", () => {
    const winnersOf = async (cycleId: string): Promise<string[]> => {
      const reply = await call(
        'GET',
        `/voting/admin/cycles/${cycleId}/winners`,
        new Types.ObjectId().toHexString(),
        undefined,
        UserRole.ADMIN,
      );
      expect(reply.status).toBe(200);
      return (reply.json['data'] as { userId: string }[]).map(w => w.userId);
    };

    it('passes over rank 1 with 17 bags: rank 2 with 18 wins, is told, and claims', async () => {
      const short = await player(100, { bags: 17 });
      const enough = await player(90, { bags: 18 });
      const cycleId = await ballotSeason({ minimumBags: 18, recipientCount: 1 });
      await voteFor(cycleId, enough);
      await closeBallot(cycleId);

      expect(notifiedUsers()).toEqual([enough]);
      expect(await winnersOf(cycleId)).toEqual([enough]);
      expect(data(await call('GET', '/voting/my-prize', short))).toMatchObject({
        isWinner: false,
        rank: null,
      });
      expect(data(await call('GET', '/voting/my-prize', enough))).toMatchObject({
        isWinner: true,
        rank: 2,
      });
      expect(data(await call('GET', '/loyalty/prize-claim/status', short))).toMatchObject({
        rank: 1,
        eligiblePrizeType: 'discount',
        // One bag was all that kept rank 1 from the grand prize.
        bagsShort: 1,
        grandPrizeMiss: {
          bagsSaved: 17,
          minimumBags: 18,
          seasonStartsAt: expect.any(String),
          seasonEndsAt: expect.any(String),
        },
      });
      expect(data(await call('GET', '/loyalty/prize-claim/status', enough))).toMatchObject({
        rank: 2,
        eligiblePrizeType: 'grand_prize',
        bagsShort: null,
        grandPrizeMiss: null,
      });

      const refused = await call('POST', '/voting/claim-prize', short);
      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('VOTING_PRIZE_TOP_ONLY');
      expect(refused.json['params']).toMatchObject({ count: 1, bags: 18 });
      const steered = await call('POST', '/loyalty/prize-claim/discount', enough, {
        establishmentId: await establishment(),
      });
      expect(steered.json['code']).toBe('LEADERBOARD_CLAIM_GRAND_PRIZE');

      const discount = await call('POST', '/loyalty/prize-claim/discount', short, {
        establishmentId: await establishment(),
      });
      expect(discount.status).toBe(201);
      expect(data(discount)).toMatchObject({ prizeType: 'discount', rank: 1 });
      const grand = await call('POST', '/voting/claim-prize', enough);
      expect(grand.status).toBe(201);
      expect(data(grand)).toMatchObject({ isWinner: true, rank: 2, hasClaimed: true });
    });

    it('says how many bags short only when the bags alone kept a player from the grand prize', async () => {
      await player(100, { bags: 18 });
      const behind = await player(90, { bags: 2 });
      const qualifiedLow = await player(80, { bags: 18 });
      const cycleId = await ballotSeason({ minimumBags: 18, recipientCount: 1 });
      await voteFor(cycleId, behind);
      await closeBallot(cycleId);

      // Rank 2 with the bags would still sit behind the qualified rank 1.
      expect(data(await call('GET', '/loyalty/prize-claim/status', behind))).toMatchObject({
        rank: 2,
        eligiblePrizeType: 'discount',
        bagsShort: null,
        grandPrizeMiss: null,
      });
      // Rank 3 reached the bar: points, not bags, kept it out.
      expect(data(await call('GET', '/loyalty/prize-claim/status', qualifiedLow))).toMatchObject({
        rank: 3,
        bagsShort: null,
        grandPrizeMiss: null,
      });
    });

    it('says nothing about bags when the season had no grand prize to elect', async () => {
      const short = await player(100, { bags: 17 });
      await player(90, { bags: 18 });
      // No prize listed: nothing to elect, everyone ranked is paid the discount.
      const cycleId = await ballotSeason({ minimumBags: 18, recipientCount: 1, prizes: [] });
      await closeBallot(cycleId);

      expect(data(await call('GET', '/loyalty/prize-claim/status', short))).toMatchObject({
        rank: 1,
        eligiblePrizeType: 'discount',
        bagsShort: null,
        grandPrizeMiss: null,
      });
    });

    it('counts the bags short to the season end: a bag saved after it counts for nothing', async () => {
      const short = await player(100, { bags: 16 });
      const winner = await player(90, { bags: 18 });
      // The season ended an hour ago; both saved one more bag before the
      // ballot was closed. Voting closes at the end, so those bags are late.
      const afterEnd = (bags: number) => ({
        orderId: nextId(),
        reasonCode: PointReasonCode.ORDER_PICKUP,
        reason: 'Order picked up',
        points: 10,
        bagCount: bags,
        createdAt: new Date(Date.now() - 30 * 60 * 1000),
      });
      for (const userId of [short, winner]) {
        await accounts.collection.updateOne({ userId: new Types.ObjectId(userId) }, {
          $push: { pointsHistory: afterEnd(1) },
        } as never);
      }
      const cycleId = await ballotSeason({ minimumBags: 18, recipientCount: 1 });
      await voteFor(cycleId, winner);
      await closeBallot(cycleId);
      // Nor does one saved after the close.
      await accounts.collection.updateOne({ userId: new Types.ObjectId(short) }, {
        $push: { pointsHistory: { ...afterEnd(1), createdAt: new Date() } },
      } as never);

      expect(data(await call('GET', '/loyalty/prize-claim/status', winner))).toMatchObject({
        eligiblePrizeType: 'grand_prize',
        bagsShort: null,
      });
      // 16 at the end date: not 17 at the close, nor 18 now.
      const status = data(await call('GET', '/loyalty/prize-claim/status', short)) as {
        grandPrizeMiss: { seasonStartsAt: string; seasonEndsAt: string } | null;
      };
      expect(status).toMatchObject({
        rank: 1,
        eligiblePrizeType: 'discount',
        bagsShort: 2,
        grandPrizeMiss: { bagsSaved: 16, minimumBags: 18 },
      });
      // The season's own dates, as the admin set them.
      const season = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(status.grandPrizeMiss?.seasonStartsAt).toBe(
        (season?.['cycleStartDate'] as Date).toISOString(),
      );
      expect(status.grandPrizeMiss?.seasonEndsAt).toBe(
        (season?.['cycleEndDate'] as Date).toISOString(),
      );
    });

    it('names fewer winners than slots when fewer reach the bar, and adds no one short of it', async () => {
      await player(100, { bags: 4 });
      const qualified = await player(90, { bags: 5 });
      await player(80, { bags: 4 });
      await player(70, { bags: 0 });
      // An admin-set bar of 5, three slots.
      const cycleId = await ballotSeason({ minimumBags: 5, recipientCount: 3 });
      await voteFor(cycleId, qualified);
      await closeBallot(cycleId);

      expect(await winnersOf(cycleId)).toEqual([qualified]);
      expect(notifiedUsers()).toEqual([qualified]);
      expect(await standings.countDocuments({ winnerNotifiedAt: { $ne: null } })).toBe(1);
    });

    it('gives an account with points and 0 bags neither the grand prize nor the discount', async () => {
      const none = await player(100, { bags: 0 });
      const next = await player(90);
      const cycleId = await ballotSeason({ minimumBags: 1, recipientCount: 1 });
      await voteFor(cycleId, next);
      await closeBallot(cycleId);

      expect(await winnersOf(cycleId)).toEqual([next]);
      const grand = await call('POST', '/voting/claim-prize', none);
      const discount = await call('POST', '/loyalty/prize-claim/discount', none, {
        establishmentId: await establishment(),
      });
      expect(grand.json['code']).toBe('VOTING_PRIZE_TOP_ONLY');
      expect(discount.json['code']).toBe('LEADERBOARD_NOT_LISTED');
      expect(data(await call('GET', '/loyalty/prize-claim/status', none))).toMatchObject({
        eligiblePrizeType: null,
      });
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('asks 18 of a season stored without a minimum', async () => {
      await player(100, { bags: 17 });
      const enough = await player(90, { bags: 18 });
      const cycleId = await ballotSeason({ recipientCount: 1 });
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $unset: { minimumBags: 1 } },
      );
      await voteFor(cycleId, enough);
      await closeBallot(cycleId);

      expect(await winnersOf(cycleId)).toEqual([enough]);
    });

    it('counts only the bags saved in the season, up to its close', async () => {
      const earlier = await player(100, { bags: 0 });
      const enough = await player(90, { bags: 2 });
      // 5 bags, saved before the season started.
      await accounts.collection.updateOne({ userId: new Types.ObjectId(earlier) }, {
        $set: {
          pointsHistory: [
            {
              orderId: nextId(),
              reasonCode: PointReasonCode.ORDER_PICKUP,
              reason: 'Order picked up',
              points: 10,
              bagCount: 5,
              createdAt: new Date(Date.now() - 200 * 24 * HOUR_MS),
            },
          ],
        },
      } as never);
      const cycleId = await ballotSeason({ minimumBags: 2, recipientCount: 1 });
      await voteFor(cycleId, enough);
      await closeBallot(cycleId);

      expect(await winnersOf(cycleId)).toEqual([enough]);
    });

    it('keeps the winners its close decided, whatever is saved since', async () => {
      const short = await player(100, { bags: 1 });
      const enough = await player(90, { bags: 2 });
      const cycleId = await ballotSeason({ minimumBags: 2, recipientCount: 1 });
      await voteFor(cycleId, enough);
      await closeBallot(cycleId);
      // A bag saved after the close, dated inside the season: not counted.
      await accounts.collection.updateOne({ userId: new Types.ObjectId(short) }, {
        $push: { pointsHistory: { $each: bagRows(3) } },
      } as never);

      expect(await winnersOf(cycleId)).toEqual([enough]);
    });

    it('works the winners out from the standings of a season frozen before they were stored', async () => {
      const short = await player(100, { bags: 1 });
      const enough = await player(90, { bags: 2 });
      const cycleId = await ballotSeason({ minimumBags: 2, recipientCount: 1 });
      await voteFor(cycleId, enough);
      await closeBallot(cycleId);
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $unset: { grandPrizeWinnerIds: 1 } },
      );
      // Bags dated after the season end count for nothing: one between the
      // end (an hour ago) and the close, one after the close.
      const bagAt = (createdAt: Date): Json => ({
        orderId: nextId(),
        reasonCode: PointReasonCode.ORDER_PICKUP,
        bagCount: 5,
        createdAt,
      });
      await accounts.collection.updateOne({ userId: new Types.ObjectId(short) }, {
        $push: {
          pointsHistory: {
            $each: [
              bagAt(new Date(Date.now() - 30 * 60 * 1000)),
              bagAt(new Date(Date.now() + HOUR_MS)),
            ],
          },
        },
      } as never);

      expect(await winnersOf(cycleId)).toEqual([enough]);
      expect(data(await call('GET', '/voting/my-prize', enough))).toMatchObject({
        isWinner: true,
        rank: 2,
      });
    });

    it('ranks the live leaderboard of a season closed before standings existed by the same bar', async () => {
      const short = await player(100, { bags: 17 });
      const enough = await player(90, { bags: 18 });
      const cycleId = await ballotSeason({
        status: CycleStatus.COMPLETED,
        isLive: null,
        minimumBags: 18,
        recipientCount: 1,
        winnerPrizeId: PRIZE_ID,
        winner: { prizeId: PRIZE_ID, name: 'Electric Scooter' },
        standingsFrozenAt: null,
      });

      expect(await winnersOf(cycleId)).toEqual([enough]);
      expect(data(await call('GET', '/voting/my-prize', enough))).toMatchObject({
        isWinner: true,
        rank: 2,
      });
      expect(data(await call('GET', '/loyalty/prize-claim/status', short))).toMatchObject({
        rank: 1,
        eligiblePrizeType: 'discount',
      });
    });
  });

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
      failAccountsRead();

      try {
        await expect(voting.closeBallotAndTally(cycleId)).rejects.toThrow(
          'lost the database part way',
        );
      } finally {
        jest.restoreAllMocks();
      }

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
      expect(cycle?.['standingsFrozenAt'] ?? null).toBeNull();
      expect(cycle?.['winnerPrizeId'] ?? null).toBeNull();
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(0);
      expect(push.sendNotification).not.toHaveBeenCalled();

      const retried = await voting.manualTally(cycleId, new Types.ObjectId().toHexString());
      await Promise.all(notifications);

      expect(retried.status).toBe(CycleStatus.COMPLETED);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(3);
      const closed = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(closed?.['standingsFreeze'] ?? null).toBeNull();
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

    // L1-9: the wait counts from when the tally started, which no admin edit moves.
    it('is finished once its own start is old, though an admin edited the season since', async () => {
      await player(100);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        tallyStartedAt: new Date(Date.now() - HOUR_MS),
        updatedAt: new Date(),
      });
      await voteFor(cycleId, await player(90));

      await cron.checkBallotClose();
      await Promise.all(notifications);

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.COMPLETED);
    });

    it('leaves a tally that started recently alone, however old its last edit', async () => {
      await player(100);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        tallyStartedAt: new Date(),
        updatedAt: new Date(Date.now() - HOUR_MS),
      });
      await voteFor(cycleId, await player(90));

      await cron.checkBallotClose();

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
    });

    it('stamps when the tally started on the move to TALLYING', async () => {
      await player(100);
      const cycleId = await ballotSeason();
      await voteFor(cycleId, await player(90));
      const before = Date.now();
      let startedAt: unknown = null;
      const original = cycles.findOneAndUpdate.bind(cycles);
      // Read the season the moment the tally first writes it: still TALLYING.
      jest.spyOn(cycles, 'findOneAndUpdate').mockImplementationOnce((async (...args: unknown[]) => {
        const result: unknown = await (original as (...a: unknown[]) => Promise<unknown>)(...args);
        const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
        startedAt = doc?.['tallyStartedAt'];
        return result;
      }) as never);

      try {
        await closeBallot(cycleId);
      } finally {
        jest.restoreAllMocks();
      }

      expect(startedAt).toBeInstanceOf(Date);
      expect((startedAt as Date).getTime()).toBeGreaterThanOrEqual(before - 1000);
    });

    it(`stops retrying a tally that fails every time after ${MAX_TALLY_ATTEMPTS} attempts, and says why on the season`, async () => {
      await player(100);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        tallyStartedAt: new Date(Date.now() - HOUR_MS),
      });
      await voteFor(cycleId, await player(90));
      const failing = jest
        .spyOn(votes, 'aggregate')
        .mockRejectedValue(new Error('tally broke') as never);

      try {
        for (let run = 0; run < MAX_TALLY_ATTEMPTS + 2; run += 1) {
          await cron.checkBallotClose();
          // As if the wait had passed again before the next run.
          await cycles.collection.updateOne(
            { _id: new Types.ObjectId(cycleId) },
            { $set: { tallyStartedAt: new Date(Date.now() - HOUR_MS) } },
          );
        }
        expect(failing).toHaveBeenCalledTimes(MAX_TALLY_ATTEMPTS);
      } finally {
        jest.restoreAllMocks();
      }

      const stuck = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(stuck?.['status']).toBe(CycleStatus.TALLYING);
      expect(stuck?.['tallyAttempts']).toBe(MAX_TALLY_ATTEMPTS);
      expect(String(stuck?.['tallyLastError'])).toMatch(/tally broke/);

      // The admin's manual tally still finishes it.
      const done = await voting.manualTally(cycleId, new Types.ObjectId().toHexString());
      await Promise.all(notifications);
      expect(done.status).toBe(CycleStatus.COMPLETED);
    });

    it('leaves alone, without spending an attempt, a tally whose freeze is still writing', async () => {
      await player(100);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        tallyStartedAt: new Date(Date.now() - HOUR_MS),
        standingsFreeze: {
          from: CycleStatus.TALLYING,
          runId: 'another-run',
          startedAt: new Date(Date.now() - HOUR_MS),
          heartbeatAt: new Date(),
          lastAccountId: null,
        },
      });
      await voteFor(cycleId, await player(90));

      await cron.checkBallotClose();

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
      expect(cycle?.['tallyAttempts'] ?? null).toBeNull();
      expect(cycle?.['standingsFreeze']).toMatchObject({ runId: 'another-run' });
    });

    it('stores at most 500 characters of a tally error', async () => {
      await player(100);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        tallyStartedAt: new Date(Date.now() - HOUR_MS),
      });
      jest.spyOn(votes, 'aggregate').mockRejectedValue(new Error('x'.repeat(600)) as never);

      try {
        await cron.checkBallotClose();
      } finally {
        jest.restoreAllMocks();
      }

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['tallyLastError']).toBe('x'.repeat(500));
    });

    it('records an attempt that closed nothing, and says on the last one that the cron stops', async () => {
      await player(100);
      const cycleId = await ballotSeason({
        status: CycleStatus.TALLYING,
        tallyStartedAt: new Date(Date.now() - HOUR_MS),
        tallyAttempts: MAX_TALLY_ATTEMPTS - 1,
      });
      await voteFor(cycleId, await player(90));
      // Another run takes the season's freeze while this attempt reads the accounts.
      const original = accounts.find.bind(accounts);
      jest.spyOn(accounts, 'find').mockImplementationOnce(((...args: unknown[]) => {
        const query = (original as (...a: unknown[]) => mongoose.Query<unknown, unknown>)(...args);
        const exec = query.exec.bind(query);
        Object.assign(query, {
          exec: async (...a: unknown[]) => {
            await cycles.collection.updateOne(
              { _id: new Types.ObjectId(cycleId) },
              { $set: { 'standingsFreeze.runId': 'another-run' } },
            );
            return (exec as (...b: unknown[]) => Promise<unknown>)(...a);
          },
        });
        return query;
      }) as never);
      const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      try {
        await cron.checkBallotClose();
      } finally {
        jest.restoreAllMocks();
      }

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.TALLYING);
      expect(cycle?.['tallyAttempts']).toBe(MAX_TALLY_ATTEMPTS);
      expect(String(cycle?.['tallyLastError'])).toMatch(/closed nothing/);
      expect(errors.mock.calls.some(([message]) => /stops retrying/.test(String(message)))).toBe(
        true,
      );
    });
  });

  // ── L1-7: the freeze ranks accounts whose user is ACTIVE ──────────────

  describe('who the freeze ranks', () => {
    it.each<[string, string | null]>([
      [UserStatus.SUSPENDED, UserStatus.SUSPENDED],
      [UserStatus.BLOCKED, UserStatus.BLOCKED],
      [UserStatus.DELETED, UserStatus.DELETED],
      [UserStatus.ANONYMIZED, UserStatus.ANONYMIZED],
      [UserStatus.PENDING, UserStatus.PENDING],
      ['missing (no user stored)', null],
    ])(
      'leaves out an account whose user is %s at the close; the next rank moves up',
      async (_label, status) => {
        await player(100, { userStatus: status });
        const b = await player(90);
        const c = await player(80);
        const d = await player(70);
        const cycleId = await ballotSeason({ recipientCount: 2 });
        await voteFor(cycleId, d);

        await closeBallot(cycleId);

        const rows = await standings
          .find({ cycleId: new Types.ObjectId(cycleId) })
          .sort({ rank: 1 })
          .lean<{ userId: Types.ObjectId; rank: number }[]>();
        expect(rows.map(r => [r.userId.toHexString(), r.rank])).toEqual([
          [b, 1],
          [c, 2],
          [d, 3],
        ]);
        expect(notifiedUsers().sort()).toEqual([b, c].sort());
        expect(data(await call('GET', '/voting/my-prize', c))).toMatchObject({
          isWinner: true,
          rank: 2,
        });
      },
    );
  });

  // ── L1-6, owner 2026-10-26: no claim while the account is not ACTIVE ──

  describe('a claim of a frozen season from an account no longer active', () => {
    /** Rank 1 wins the grand prize, rank 3 the discount. */
    async function closedSeason(): Promise<{ winner: string; discounter: string }> {
      const winner = await player(100);
      await player(90);
      const discounter = await player(80);
      const cycleId = await ballotSeason({ recipientCount: 2 });
      await voteFor(cycleId, discounter);
      await closeBallot(cycleId);
      return { winner, discounter };
    }

    async function claimBoth(
      winner: string,
      discounter: string,
      lang?: string,
    ): Promise<{ grand: Reply; discount: Reply }> {
      const headers = (userId: string): Record<string, string> => ({
        'Content-Type': 'application/json',
        'x-user-id': userId,
        'x-user-role': UserRole.CONSUMER,
        ...(lang ? { 'Accept-Language': lang } : {}),
      });
      const grandRes = await fetch(`${base}/voting/claim-prize`, {
        method: 'POST',
        headers: headers(winner),
      });
      const discountRes = await fetch(`${base}/loyalty/prize-claim/discount`, {
        method: 'POST',
        headers: headers(discounter),
        body: JSON.stringify({ establishmentId: await establishment() }),
      });
      return {
        grand: { status: grandRes.status, json: (await grandRes.json()) as Json },
        discount: { status: discountRes.status, json: (await discountRes.json()) as Json },
      };
    }

    // The JWT strategy already refuses these users; this is the claim's own
    // guard, for a status that changes while the request is in flight.
    it.each([
      [UserStatus.SUSPENDED],
      [UserStatus.BLOCKED],
      [UserStatus.DELETED],
      [UserStatus.ANONYMIZED],
    ])('refuses both prizes while the user is %s, and writes nothing', async status => {
      const { winner, discounter } = await closedSeason();
      await setUserStatus(winner, status);
      await setUserStatus(discounter, status);

      const { grand, discount } = await claimBoth(winner, discounter);

      expect(grand.status).toBe(403);
      expect(grand.json['code']).toBe('ACCOUNT_INACTIVE');
      expect(discount.status).toBe(403);
      expect(discount.json['code']).toBe('ACCOUNT_INACTIVE');
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('refuses both prizes while the loyalty account is switched off, in the language of the request', async () => {
      const { winner, discounter } = await closedSeason();
      await setLoyaltyActive(winner, false);
      await setLoyaltyActive(discounter, false);

      const { grand, discount } = await claimBoth(winner, discounter, 'fr');

      expect(grand.status).toBe(403);
      expect(grand.json['code']).toBe('ACCOUNT_INACTIVE');
      expect(discount.status).toBe(403);
      expect(discount.json['code']).toBe('ACCOUNT_INACTIVE');
      expect(String(discount.json['message'])).toMatch(/compte/);
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('lets a restored account claim inside the claim window', async () => {
      const { winner, discounter } = await closedSeason();
      await setUserStatus(winner, UserStatus.SUSPENDED);
      await setLoyaltyActive(discounter, false);
      expect((await claimBoth(winner, discounter)).grand.status).toBe(403);

      await setUserStatus(winner, UserStatus.ACTIVE);
      await setLoyaltyActive(discounter, true);
      const { grand, discount } = await claimBoth(winner, discounter);

      expect(grand.status).toBe(201);
      expect(data(grand)).toMatchObject({ isWinner: true, rank: 1, hasClaimed: true });
      expect(discount.status).toBe(201);
      expect(data(discount)).toMatchObject({ prizeType: 'discount', rank: 3 });
    });

    /** The discount claim of `userId`, suspended since the close. */
    async function suspendedDiscountClaim(userId: string): Promise<Reply> {
      await setUserStatus(userId, UserStatus.SUSPENDED);
      const reply = await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });
      return reply;
    }

    it('refuses the discount of an expired season (goal not met) to a suspended account', async () => {
      await player(100);
      const discounter = await player(90);
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
        recipientCount: 1,
      });
      expect(await voting.expireCycle(cycleId)).not.toBeNull();

      const reply = await suspendedDiscountClaim(discounter);

      expect(reply.status).toBe(403);
      expect(reply.json['code']).toBe('ACCOUNT_INACTIVE');
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('refuses the discount of a completed season nobody voted in to a suspended account', async () => {
      const top = await player(100);
      const cycleId = await ballotSeason({ recipientCount: 1 });
      await closeBallot(cycleId);

      const reply = await suspendedDiscountClaim(top);

      expect(reply.status).toBe(403);
      expect(reply.json['code']).toBe('ACCOUNT_INACTIVE');
      expect(await claims.countDocuments({})).toBe(0);
    });
  });

  // ── L1-8: a freeze too long for one transaction ───────────────────────

  describe('a freeze longer than one transaction may live', () => {
    it("closes a season whose freeze outlasts MongoDB's transaction lifetime", async () => {
      const admin = connection.getClient().db('admin');
      const before = (await admin.command({
        getParameter: 1,
        transactionLifetimeLimitSeconds: 1,
      })) as { transactionLifetimeLimitSeconds: number };
      const players = await manyPlayers(FREEZE_BATCH_SIZE * 3);
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      // Every read of the accounts takes a while (awaited or as a cursor), so
      // the freeze takes seconds whatever way it reads them.
      const slow = async (): Promise<void> => {
        await new Promise<void>(resolve => setTimeout(resolve, 3000));
      };
      const original = accounts.find.bind(accounts);
      jest.spyOn(accounts, 'find').mockImplementation(((...args: unknown[]) => {
        const query = (original as (...a: unknown[]) => mongoose.Query<unknown, unknown>)(...args);
        const exec = query.exec.bind(query);
        const cursor = query.cursor.bind(query);
        Object.assign(query, {
          exec: async (...a: unknown[]) => {
            await slow();
            return (exec as (...b: unknown[]) => Promise<unknown>)(...a);
          },
          cursor: (...a: unknown[]) => {
            const inner = (cursor as (...b: unknown[]) => AsyncIterable<unknown>)(...a);
            return (async function* delayed() {
              await slow();
              yield* inner;
            })();
          },
        });
        return query;
      }) as never);

      await admin.command({ setParameter: 1, transactionLifetimeLimitSeconds: 1 });
      try {
        expect(await voting.expireCycle(cycleId)).not.toBeNull();
      } finally {
        await admin.command({
          setParameter: 1,
          transactionLifetimeLimitSeconds: before.transactionLifetimeLimitSeconds,
        });
        jest.restoreAllMocks();
      }

      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(
        players.length,
      );
      // Past the 120 s the driver retries an aborted transaction for, so the
      // old single-transaction freeze fails here instead of timing out.
    }, 180_000);

    it('a freeze that fails part way leaves the season open and unclaimed; the next run resumes it, keeping what it had read', async () => {
      const players = await manyPlayers(FREEZE_BATCH_SIZE * 2 + 1);
      const first = (players[0] as Types.ObjectId).toHexString();
      const last = (players[players.length - 1] as Types.ObjectId).toHexString();
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      const original = accounts.find.bind(accounts);
      let reads = 0;
      jest.spyOn(accounts, 'find').mockImplementation(((...args: unknown[]) => {
        reads += 1;
        if (reads === 2) {
          throw new Error('lost the database part way');
        }
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as never);

      try {
        await expect(voting.expireCycle(cycleId)).rejects.toThrow('lost the database part way');
      } finally {
        jest.restoreAllMocks();
      }

      // Not over: nobody claims a season whose ranking is half written.
      const open = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(open?.['status']).toBe(CycleStatus.ACTIVE);
      expect(open?.['standingsFrozenAt'] ?? null).toBeNull();
      expect(data(await call('GET', '/loyalty/prize-claim/status', last))).toMatchObject({
        rank: null,
        eligiblePrizeType: null,
      });
      const early = await call('POST', '/loyalty/prize-claim/discount', last, {
        establishmentId: await establishment(),
      });
      expect(early.json['code']).toBe('CHALLENGE_NOT_ENDED');

      // Points earned while it was down do not move what the first batch read.
      await earn(first, 1_000_000);
      expect(await voting.expireCycle(cycleId)).not.toBeNull();

      const firstRow = await standings.collection.findOne({
        cycleId: new Types.ObjectId(cycleId),
        userId: new Types.ObjectId(first),
      });
      expect(firstRow).toMatchObject({ rank: 1, totalPoints: players.length });
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(
        players.length,
      );
      const lastRow = await standings.collection.findOne({ userId: new Types.ObjectId(last) });
      expect(lastRow).toMatchObject({ rank: players.length, totalPoints: 1 });
    }, 60_000);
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
        // No closed season: no count to draw a cutoff at, so the app keeps its
        // own default ("Top 0" otherwise).
        recipientCount: null,
        discountPercent: 10,
        bagsShort: null,
        grandPrizeMiss: null,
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
    it('a completed season nobody voted in elects its first prize: its winners claim it, not an older season', async () => {
      const top = await player(100);
      await player(90);
      const older = await ballotSeason();
      await voteFor(older, top);
      await closeBallot(older);
      const latest = await ballotSeason();
      await closeBallot(latest);

      const myPrize = data(await call('GET', '/voting/my-prize', top));
      const status = data(await call('GET', '/loyalty/prize-claim/status', top));
      const grand = await call('POST', '/voting/claim-prize', top);
      const discount = await call('POST', '/loyalty/prize-claim/discount', top, {
        establishmentId: await establishment(),
      });

      expect(myPrize).toMatchObject({
        isWinner: true,
        rank: 1,
        cycleId: latest,
        prizeName: 'Electric Scooter',
      });
      expect(status).toMatchObject({ rank: 1, eligiblePrizeType: 'grand_prize' });
      expect(grand.status).toBe(201);
      expect(data(grand)).toMatchObject({ isWinner: true, rank: 1, hasClaimed: true });
      // The grand prize winner is steered away from the discount.
      expect(discount.status).toBe(400);
      expect(discount.json['code']).toBe('LEADERBOARD_CLAIM_GRAND_PRIZE');
      // One claim, the grand prize of the latest season; the discount stored nothing.
      expect(await claims.countDocuments({})).toBe(1);
      expect(
        await claims.countDocuments({
          source: 'voting',
          votingCycleId: new Types.ObjectId(latest),
        }),
      ).toBe(1);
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
      const frozen = await cycles.findById(cycleId).lean();
      for (const count of [0, -1]) {
        const live = { ...(await liveSeason(cycleId)), recipientCount: count };
        expect(await seasonStandings.winners(live)).toEqual([]);
        expect(
          await seasonStandings.winners({
            ...(frozen as never as RankedSeason),
            recipientCount: count,
          }),
        ).toEqual([]);
      }
    });

    it(`freezes a leaderboard longer than one batch (${FREEZE_BATCH_SIZE}) whole, in rank order`, async () => {
      const players = await manyPlayers(FREEZE_BATCH_SIZE + 1);
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });

      expect(await voting.expireCycle(cycleId)).not.toBeNull();

      const rows = await standings
        .find({ cycleId: new Types.ObjectId(cycleId) })
        .sort({ rank: 1 })
        .lean<{ userId: Types.ObjectId; rank: number; totalPoints: number }[]>();
      expect(rows).toHaveLength(players.length);
      expect(
        rows.every(
          (row, i) =>
            row.rank === i + 1 &&
            row.totalPoints === players.length - i &&
            row.userId.equals(players[i] as Types.ObjectId),
        ),
      ).toBe(true);
      // The working rows are gone once the season is closed.
      expect(await drafts.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(0);
    }, 60_000);
  });

  // ── closeSeason, called directly ────────────────────────────────────────

  describe('closeSeason', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const activeSeason = async (): Promise<string> => {
      const cycleId = await ballotSeason({
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 10,
        ballotOpensAt: null,
        ballotClosesAt: null,
      });
      return cycleId;
    };

    const expire = async (cycleId: string): Promise<VotingCycleDocument | null> => {
      const closed = await seasonStandings.closeSeason({
        cycleId,
        from: CycleStatus.ACTIVE,
        set: { status: CycleStatus.EXPIRED, isLive: null },
        prizeElected: false,
      });
      return closed;
    };

    it('returns null and freezes nothing when the season is not in the state the close expects', async () => {
      await player(100);
      const cycleId = await ballotSeason({ status: CycleStatus.BALLOT_OPEN });

      expect(await expire(cycleId)).toBeNull();

      expect(await standings.countDocuments({})).toBe(0);
      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['standingsFreeze'] ?? null).toBeNull();
    });

    it('leaves a freeze another run is still writing to it', async () => {
      await player(100);
      const cycleId = await activeSeason();
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        {
          $set: {
            standingsFreeze: {
              from: CycleStatus.ACTIVE,
              runId: 'another-run',
              startedAt: new Date(),
              heartbeatAt: new Date(),
              lastAccountId: null,
            },
          },
        },
      );

      expect(await expire(cycleId)).toBeNull();

      const cycle = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(cycle?.['status']).toBe(CycleStatus.ACTIVE);
      expect(cycle?.['standingsFreeze']).toMatchObject({ runId: 'another-run' });
    });

    it(`takes over a freeze whose run went silent past the lease, after the last account it read`, async () => {
      const players = await manyPlayers(3);
      const cycleId = await activeSeason();
      const firstAccount = await accounts.collection.findOne({ userId: players[0] });
      // The dead run had read the first account, at the points it then had.
      await drafts.collection.insertOne({
        cycleId: new Types.ObjectId(cycleId),
        userId: players[0],
        accountId: firstAccount?.['_id'],
        totalPoints: 7,
        totalBagsSaved: 1,
        createdAt: new Date(),
      });
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        {
          $set: {
            standingsFreeze: {
              from: CycleStatus.ACTIVE,
              runId: 'dead-run',
              startedAt: new Date(Date.now() - 2 * FREEZE_LEASE_MS),
              heartbeatAt: new Date(Date.now() - FREEZE_LEASE_MS - 1000),
              lastAccountId: firstAccount?.['_id'],
            },
          },
        },
      );

      const reads = jest.spyOn(accounts, 'find');

      let firstRead: { _id: { $gt: Types.ObjectId } } | undefined;
      let closed: VotingCycleDocument | null;
      try {
        closed = await expire(cycleId);
        [firstRead] = reads.mock.calls[0] as unknown as [{ _id: { $gt: Types.ObjectId } }];
      } finally {
        reads.mockRestore();
      }

      expect(closed?.status).toBe(CycleStatus.EXPIRED);
      // It reads on from the marker; the accounts before it are not read again.
      expect(firstRead?._id.$gt.toHexString()).toBe(
        (firstAccount?.['_id'] as Types.ObjectId).toHexString(),
      );
      const rows = await standings
        .find({ cycleId: new Types.ObjectId(cycleId) })
        .sort({ rank: 1 })
        .lean<{ userId: Types.ObjectId; totalPoints: number }[]>();
      // The first account kept what the dead run read (7, not 3).
      expect(rows.map(r => [r.userId.toHexString(), r.totalPoints])).toEqual(
        [
          [(players[0] as Types.ObjectId).toHexString(), 7],
          [(players[1] as Types.ObjectId).toHexString(), 2],
          [(players[2] as Types.ObjectId).toHexString(), 1],
        ].sort((x, y) => (y[1] as number) - (x[1] as number)),
      );
      const after = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(after?.['standingsFreeze'] ?? null).toBeNull();
    });

    it('starts over when the freeze it finds was for another close, clearing what it left', async () => {
      await player(100);
      const cycleId = await ballotSeason({ status: CycleStatus.TALLYING });
      const stale = { cycleId: new Types.ObjectId(cycleId), userId: nextId() };
      // An expiry overtaken by the goal being met left its rows behind.
      await standings.collection.insertOne({ ...stale, rank: 1, totalPoints: 1 });
      await drafts.collection.insertOne({
        ...stale,
        accountId: nextId(),
        totalPoints: 1,
        totalBagsSaved: 1,
        createdAt: new Date(),
      });
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        {
          $set: {
            standingsFreeze: {
              from: CycleStatus.ACTIVE,
              runId: 'expiry-run',
              startedAt: new Date(),
              heartbeatAt: new Date(),
              lastAccountId: null,
            },
          },
        },
      );

      const closed = await seasonStandings.closeSeason({
        cycleId,
        from: CycleStatus.TALLYING,
        set: { status: CycleStatus.COMPLETED, isLive: null },
        prizeElected: false,
      });

      expect(closed?.status).toBe(CycleStatus.COMPLETED);
      expect(await standings.countDocuments({ userId: stale.userId })).toBe(0);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
    });

    it('releases the freeze when it fails, so the next run resumes it at once', async () => {
      await manyPlayers(FREEZE_BATCH_SIZE + 1);
      const cycleId = await activeSeason();
      failAccountsRead(2);

      await expect(expire(cycleId)).rejects.toThrow('lost the database part way');
      jest.restoreAllMocks();

      const held = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect((held?.['standingsFreeze'] as Json)['heartbeatAt']).toEqual(new Date(0));
      expect((held?.['standingsFreeze'] as Json)['lastAccountId']).toBeInstanceOf(Types.ObjectId);
      expect((await expire(cycleId))?.status).toBe(CycleStatus.EXPIRED);
    });

    // ── W2-A: a retry or a takeover never mixes two rankings ──────────────

    /** The close's last write (the one that sets standingsFrozenAt) fails once. */
    function failCloseWrite(): void {
      const original = cycles.findOneAndUpdate.bind(cycles);
      let failed = false;
      jest.spyOn(cycles, 'findOneAndUpdate').mockImplementation(((...args: unknown[]) => {
        const update = args[1] as { $set?: Json } | undefined;
        if (!failed && update?.$set && 'standingsFrozenAt' in update.$set) {
          failed = true;
          return Promise.reject(new Error('lost the close write'));
        }
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as never);
    }

    /** Runs `during` once, as the freeze's next read of the accounts is sent. */
    function duringAccountsRead(during: () => Promise<unknown>): void {
      const original = accounts.find.bind(accounts);
      jest.spyOn(accounts, 'find').mockImplementationOnce(((...args: unknown[]) => {
        const query = (original as (...a: unknown[]) => mongoose.Query<unknown, unknown>)(...args);
        const exec = query.exec.bind(query);
        Object.assign(query, {
          exec: async (...a: unknown[]) => {
            await during();
            return (exec as (...b: unknown[]) => Promise<unknown>)(...a);
          },
        });
        return query;
      }) as never);
    }

    const rankedUsers = async (cycleId: string): Promise<[string, number][]> => {
      const rows = await standings
        .find({ cycleId: new Types.ObjectId(cycleId) })
        .sort({ rank: 1 })
        .lean<{ userId: Types.ObjectId; rank: number }[]>();
      return rows.map(r => [r.userId.toHexString(), r.rank]);
    };

    const stored = async (cycleId: string): Promise<Json | null> => {
      const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      return doc as Json | null;
    };

    it('re-ranks the whole set after a run that ranked but did not close, a newcomer included', async () => {
      const a = await player(100);
      const b = await player(90);
      const c = await player(80);
      const cycleId = await activeSeason();
      failCloseWrite();
      await expect(expire(cycleId)).rejects.toThrow('lost the close write');
      jest.restoreAllMocks();

      // A newer account earns its first points before the retry.
      const newcomer = await player(95);
      const closed = await expire(cycleId);

      expect(closed?.status).toBe(CycleStatus.EXPIRED);
      expect(await rankedUsers(cycleId)).toEqual([
        [a, 1],
        [newcomer, 2],
        [b, 3],
        [c, 4],
      ]);
    });

    it('renews its lease while the ranking runs, so a live run is never taken over', async () => {
      await player(100);
      const cycleId = await activeSeason();
      Object.assign(seasonStandings, { rankHeartbeatMs: 50 });
      const beats: unknown[] = [];
      const original = drafts.aggregate.bind(drafts);
      jest.spyOn(drafts, 'aggregate').mockImplementation(((...args: unknown[]) => {
        const aggregation = (original as (...a: unknown[]) => mongoose.Aggregate<unknown>)(...args);
        const exec = aggregation.exec.bind(aggregation);
        Object.assign(aggregation, {
          exec: async () => {
            beats.push(((await stored(cycleId))?.['standingsFreeze'] as Json)['heartbeatAt']);
            await new Promise<void>(resolve => setTimeout(resolve, 400));
            beats.push(((await stored(cycleId))?.['standingsFreeze'] as Json)['heartbeatAt']);
            const ranked: unknown = await exec();
            return ranked;
          },
        });
        return aggregation;
      }) as never);

      try {
        expect((await expire(cycleId))?.status).toBe(CycleStatus.EXPIRED);
      } finally {
        Object.assign(seasonStandings, { rankHeartbeatMs: FREEZE_LEASE_MS / 5 });
      }

      const [atStart, later] = beats as [Date, Date];
      expect(later.getTime()).toBeGreaterThan(atStart.getTime());
    });

    it('ranks nothing when its freeze was taken over before the ranking', async () => {
      await manyPlayers(2);
      const cycleId = await activeSeason();
      const accountRows = await accounts.collection.find({}).sort({ _id: 1 }).toArray();
      // Every account was already read; this run only has the ranking left.
      await drafts.collection.insertMany(
        accountRows.map(row => ({
          cycleId: new Types.ObjectId(cycleId),
          userId: row['userId'] as Types.ObjectId,
          accountId: row['_id'] as Types.ObjectId,
          totalPoints: row['totalPoints'] as number,
          totalBagsSaved: 1,
          createdAt: new Date(),
        })),
      );
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        {
          $set: {
            standingsFreeze: {
              from: CycleStatus.ACTIVE,
              runId: 'dead-run',
              startedAt: new Date(Date.now() - 2 * FREEZE_LEASE_MS),
              heartbeatAt: new Date(Date.now() - FREEZE_LEASE_MS - 1000),
              lastAccountId: accountRows[accountRows.length - 1]?.['_id'],
            },
          },
        },
      );
      // Another run takes the freeze while this one reads the (empty) rest.
      duringAccountsRead(async () => {
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          {
            $set: {
              'standingsFreeze.runId': 'another-run',
              'standingsFreeze.heartbeatAt': new Date(),
            },
          },
        );
      });

      expect(await expire(cycleId)).toBeNull();

      expect(await standings.countDocuments({})).toBe(0);
      expect((await stored(cycleId))?.['standingsFreeze']).toMatchObject({ runId: 'another-run' });
    });

    it('starts over a freeze resumed past its drafts TTL, ranking every account', async () => {
      const players = await manyPlayers(3);
      const cycleId = await activeSeason();
      const firstAccount = await accounts.collection.findOne({ userId: players[0] });
      // A freeze stalled 31 days ago after its first account; the TTL took its drafts.
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        {
          $set: {
            standingsFreeze: {
              from: CycleStatus.ACTIVE,
              runId: 'stalled-run',
              startedAt: new Date(Date.now() - 31 * 24 * HOUR_MS),
              heartbeatAt: new Date(Date.now() - 31 * 24 * HOUR_MS),
              lastAccountId: firstAccount?.['_id'],
            },
          },
        },
      );

      expect((await expire(cycleId))?.status).toBe(CycleStatus.EXPIRED);

      expect((await rankedUsers(cycleId)).map(([userId]) => userId)).toEqual(
        players.map(id => id.toHexString()),
      );
    });

    it('releases a fresh freeze whose cleanup fails; the next run clears what the old freeze left', async () => {
      const ranked = await player(100);
      const cycleId = await ballotSeason({ status: CycleStatus.TALLYING });
      const stale = { cycleId: new Types.ObjectId(cycleId), userId: nextId() };
      await standings.collection.insertOne({ ...stale, rank: 1, totalPoints: 1 });
      // The old freeze read this account at 1 point; this close must read it again.
      await drafts.collection.insertOne({
        cycleId: new Types.ObjectId(cycleId),
        userId: new Types.ObjectId(ranked),
        accountId: nextId(),
        totalPoints: 1,
        totalBagsSaved: 1,
        createdAt: new Date(),
      });
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        {
          $set: {
            standingsFreeze: {
              from: CycleStatus.ACTIVE,
              runId: 'expiry-run',
              startedAt: new Date(),
              heartbeatAt: new Date(),
              lastAccountId: null,
            },
          },
        },
      );
      const tally = async (): Promise<VotingCycleDocument | null> => {
        const closed = await seasonStandings.closeSeason({
          cycleId,
          from: CycleStatus.TALLYING,
          set: { status: CycleStatus.COMPLETED, isLive: null },
          prizeElected: false,
        });
        return closed;
      };
      jest.spyOn(drafts, 'deleteMany').mockRejectedValueOnce(new Error('cleanup failed') as never);

      await expect(tally()).rejects.toThrow('cleanup failed');
      jest.restoreAllMocks();

      expect(((await stored(cycleId))?.['standingsFreeze'] as Json)['heartbeatAt']).toEqual(
        new Date(0),
      );
      expect((await tally())?.status).toBe(CycleStatus.COMPLETED);
      expect(await standings.countDocuments({ userId: stale.userId })).toBe(0);
      expect(await standings.countDocuments({ cycleId: new Types.ObjectId(cycleId) })).toBe(1);
      expect(
        await standings.collection.findOne({ userId: new Types.ObjectId(ranked) }),
      ).toMatchObject({ rank: 1, totalPoints: 100 });
    });

    it('leaves no freeze, draft or standing when the goal is met during an expiry freeze', async () => {
      await player(100);
      await player(90);
      const cycleId = await activeSeason();
      duringAccountsRead(async () => {
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          { $set: { seasonBagProgress: 100 } },
        );
      });

      expect(await voting.expireCycle(cycleId)).toBeNull();

      const cycle = await stored(cycleId);
      expect(cycle?.['status']).toBe(CycleStatus.ACTIVE);
      expect(cycle?.['standingsFreeze'] ?? null).toBeNull();
      expect(cycle?.['standingsFrozenAt'] ?? null).toBeNull();
      expect(await standings.countDocuments({})).toBe(0);
      expect(await drafts.countDocuments({})).toBe(0);
    });

    it('does not expire a season whose end date was moved later during the freeze', async () => {
      await player(100);
      const cycleId = await activeSeason();
      duringAccountsRead(async () => {
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          { $set: { cycleEndDate: new Date(Date.now() + 30 * 24 * HOUR_MS) } },
        );
      });

      expect(await voting.expireCycle(cycleId)).toBeNull();

      const cycle = await stored(cycleId);
      expect(cycle?.['status']).toBe(CycleStatus.ACTIVE);
      expect(cycle?.['standingsFreeze'] ?? null).toBeNull();
      expect(await standings.countDocuments({})).toBe(0);
    });

    it('leaves out an account suspended after its batch was read; the next rank moves up', async () => {
      const a = await player(100);
      const b = await player(90);
      const c = await player(80);
      const cycleId = await activeSeason();
      const original = drafts.bulkWrite.bind(drafts);
      jest.spyOn(drafts, 'bulkWrite').mockImplementationOnce((async (...args: unknown[]) => {
        const written: unknown = await (original as (...x: unknown[]) => Promise<unknown>)(...args);
        await setUserStatus(a, UserStatus.SUSPENDED);
        return written;
      }) as never);

      expect((await expire(cycleId))?.status).toBe(CycleStatus.EXPIRED);

      expect(await rankedUsers(cycleId)).toEqual([
        [b, 1],
        [c, 2],
      ]);
    });

    it('keeps the drafts TTL index on the live collection, at 30 days', async () => {
      const ttl = (await drafts.collection.indexes()).find(
        ix => JSON.stringify(ix.key) === JSON.stringify({ createdAt: 1 }),
      );

      expect(ttl?.expireAfterSeconds).toBe(30 * 24 * 60 * 60);
    });
  });

  // ── a tally that loses the race to close ────────────────────────────────

  describe('a tally that loses the race to close', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Another writer closes the season once this tally counted the votes, before its close. */
    function closedByAnotherWriterFirst(cycleId: string): void {
      const original = votes.aggregate.bind(votes);
      jest.spyOn(votes, 'aggregate').mockImplementationOnce((async (...args: unknown[]) => {
        const counted: unknown = await (original as (...a: unknown[]) => Promise<unknown>)(...args);
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          { $set: { status: CycleStatus.COMPLETED } },
        );
        return counted;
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
      failAccountsRead();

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
    it('queues a winner push for a season nobody voted in, as for one with votes; none without a prize', async () => {
      await player(100);
      const unvoted = await ballotSeason();

      await closeBallot(unvoted);

      // Nobody voted: the first prize is elected, its winners are told.
      expect(notifications).toHaveLength(1);

      const voted = await ballotSeason();
      await voteFor(voted, await player(90));
      await closeBallot(voted);

      expect(notifications).toHaveLength(2);

      const noPrize = await ballotSeason({ prizes: [] });
      await closeBallot(noPrize);

      expect(notifications).toHaveLength(2);
    });
  });
});
