/**
 * The big prize on fixed half-year seasons (owner, 2026-11-18;
 * `.claude/work/big-prize-half-year-seasons.md`), against a real MongoDB
 * replica set, over HTTP, every 2xx body held to `packages/shared/openapi.json`.
 *
 * - A season is 1 January - 30 June or 1 July - 31 December, Tunis midnights.
 * - Voting opens when the community reaches the target and stays open until
 *   the season ends; a vote at 23:59:59 on 30 June counts, at 00:00 it does not.
 * - Whoever has the minimum bags at the moment they vote may vote, once.
 * - One person, one vote; nobody voted: the first prize.
 * - Target missed: everyone at the discount bar gets the season's discount.
 * - Auto mode: the next half-year starts by itself as a copy of the last one.
 *
 * Real: VotingController, VotingAdminController, LoyaltyController (its prize
 * routes), VotingCron, VotingService, VotingPrizeService,
 * VotingPrizeAdminService, PrizeClaimService, SeasonStandingsService, every
 * model, RolesGuard, the production exception filter, envelope interceptor and
 * validation pipe. Stubbed: sign-in (a header names the user), the throttler,
 * the cron lock (runs the task), push and email delivery, and the loyalty
 * services the prize routes never call. The clock is the fake Date only.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import {
  CycleStatus,
  PointReasonCode,
  PrizeCategory,
  UserRole,
  UserStatus,
} from '@foodwaste/shared';
import {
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
import { assertFetchContract, type HttpMethod } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ownStorageUrl, useOwnStorageEnv } from '../../../test/helpers/own-storage';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CronLockService } from '../../common/services/cron-lock.service';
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
import {
  SeasonStandingDraft,
  SeasonStandingDraftSchema,
} from '../schemas/season-standing-draft.schema';
import { SeasonStanding, SeasonStandingSchema } from '../schemas/season-standing.schema';
import { Vote, VoteSchema } from '../schemas/vote.schema';
import { VotingAuditLog, VotingAuditLogSchema } from '../schemas/voting-audit-log.schema';
import { VotingCycle, VotingCycleSchema } from '../schemas/voting-cycle.schema';
import { VotingEligibility, VotingEligibilitySchema } from '../schemas/voting-eligibility.schema';
import { SeasonProgressService } from '../services/season-progress.service';
import { SeasonRolloverService } from '../services/season-rollover.service';
import { SeasonStandingsService } from '../services/season-standings.service';
import { SeasonWinnerNotifier } from '../services/season-winner-notifier.service';
import { VotingPrizeAdminService } from '../services/voting-prize-admin.service';
import { VotingPrizeService } from '../services/voting-prize.service';
import { VotingAdminController } from '../voting-admin.controller';
import { VotingController } from '../voting.controller';
import { VotingCron } from '../voting.cron';
import { SEASON_DATES_LOCK_COLLECTION } from '../utils/season-dates-lock.util';
import { VotingService } from '../voting.service';

const MONGO_URI = requireMongoTestUri();
const ADMIN_ID = new Types.ObjectId().toHexString();

/** Tunis is UTC+1 all year: its midnight on 1 July is 23:00 UTC on 30 June. */
const H2_2026 = { start: '2026-06-30T23:00:00.000Z', end: '2026-12-31T23:00:00.000Z' };
const H1_2027 = { start: '2026-12-31T23:00:00.000Z', end: '2027-06-30T23:00:00.000Z' };
const H2_2027 = { start: '2027-06-30T23:00:00.000Z', end: '2027-12-31T23:00:00.000Z' };
/** 30 June 23:59:59 in Tunis, the season's last second. */
const LAST_SECOND_H1 = '2027-06-30T22:59:59.000Z';

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  json: Json;
}

/** Only `Date` is faked: the driver, the HTTP server and fetch keep real timers. */
function setClock(at: string): void {
  jest.useFakeTimers({
    now: new Date(at),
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

describe('Big prize half-year seasons (real MongoDB, HTTP)', () => {
  useOwnStorageEnv();

  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let cycles: Model<Json>;
  let accounts: Model<Json>;
  let establishments: Model<Json>;
  let users: Model<Json>;
  let cron: VotingCron;
  let voting: VotingService;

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
      dbName: `season_half_year_${process.pid}_${Date.now()}`,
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
    establishments = model(Establishment.name);
    users = model(User.name);

    const moduleRef = await Test.createTestingModule({
      controllers: [VotingController, VotingAdminController, LoyaltyController],
      providers: [
        VotingCron,
        SeasonRolloverService,
        VotingService,
        prizeImageCleanupStub(),
        VotingPrizeService,
        VotingPrizeAdminService,
        PrizeClaimService,
        SeasonStandingsService,
        SeasonWinnerNotifier,
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: { add: jest.fn() } },
        ...schemas.map(([name]) => ({ provide: getModelToken(name), useValue: model(name) })),
        {
          provide: CronLockService,
          useValue: {
            runExclusive: async (_name: string, _ttl: number, task: () => Promise<void>) => {
              await task();
              return true;
            },
          },
        },
        { provide: NotificationService, useValue: sideChannel() },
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

    cron = moduleRef.get(VotingCron);
    voting = moduleRef.get(VotingService);

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    jest.useRealTimers();
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    jest.useRealTimers();
    for (const m of Object.values(connection.models)) {
      await m.deleteMany({});
    }
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function call(
    method: HttpMethod,
    path: string,
    userId: string,
    body?: unknown,
    over: { role?: UserRole; lang?: string } = {},
  ): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': userId,
        'x-user-role': over.role ?? UserRole.CONSUMER,
        ...(over.lang ? { 'Accept-Language': over.lang } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    await assertFetchContract(method, path, res);
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Json;
    return { status: res.status, json };
  }

  async function asAdmin(
    method: HttpMethod,
    path: string,
    body?: unknown,
    lang?: string,
  ): Promise<Reply> {
    const reply = await call(method, path, ADMIN_ID, body, {
      role: UserRole.ADMIN,
      ...(lang ? { lang } : {}),
    });
    return reply;
  }

  const data = (reply: Reply): Json => reply.json['data'] as Json;

  const PRIZES = [
    {
      name: 'Electric Scooter',
      description: 'A scooter',
      category: PrizeCategory.ELECTRIC_SCOOTER,
      value: '2000 DT',
      imageUrl: ownStorageUrl(),
      nameI18n: { fr: 'Trottinette électrique', ar: 'دراجة كهربائية' },
      descriptionI18n: { fr: 'Une trottinette', ar: 'دراجة' },
    },
    { name: 'Phone', description: 'A phone', category: PrizeCategory.PHONE, value: '1500 DT' },
    {
      name: 'Hotel stay',
      description: 'Five days',
      category: PrizeCategory.HOTEL_STAY,
      value: '1200 DT',
    },
  ];

  /** The body the admin form sends to create a season. */
  function seasonBody(over: Json = {}): Json {
    return {
      name: 'Big Prize',
      cycleStartDate: H1_2027.start,
      cycleEndDate: H1_2027.end,
      seasonBagTarget: 10,
      minimumBags: 18,
      recipientCount: 3,
      discountPercent: 15,
      prizes: PRIZES,
      ...over,
    };
  }

  /** The admin creates and activates the H1 2027 season (clock inside it). */
  async function liveSeason(over: Json = {}): Promise<string> {
    const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody(over));
    expect(created.status).toBe(201);
    const cycleId = data(created)['_id'] as string;
    const activated = await asAdmin('POST', `/voting/admin/cycles/${cycleId}/activate`);
    expect(activated.status).toBe(200);
    return cycleId;
  }

  async function season(cycleId: string): Promise<Json> {
    const found = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
    if (!found) {
      throw new Error(`No season ${cycleId}`);
    }
    return found as Json;
  }

  /** One order-completion row of `pointsHistory`: one bag saved at `at`. */
  const bagRow = (at: string): Json => ({
    points: 10,
    reason: 'Bag saved',
    reasonCode: PointReasonCode.ORDER_PICKUP,
    orderId: new Types.ObjectId(),
    bagCount: 1,
    createdAt: new Date(at),
  });

  /** `count` bags, one a day from `from`. */
  const bagsFrom = (from: string, count: number): Json[] =>
    Array.from({ length: count }, (_v, i) =>
      bagRow(new Date(new Date(from).getTime() + i * 86_400_000).toISOString()),
    );

  /** A consumer with an active account: `points` rank them, `rows` are their bags. */
  async function player(points: number, rows: Json[]): Promise<string> {
    const userId = new Types.ObjectId();
    await accounts.collection.insertOne({
      userId,
      totalPoints: points,
      availablePoints: points,
      lifetimePointsEarned: points,
      totalBagsSaved: rows.length,
      totalOrdersCount: rows.length,
      pointsHistory: rows,
      isActive: true,
    });
    await users.collection.insertOne({
      _id: userId,
      email: `player-${userId.toHexString()}@test.tn`,
      status: UserStatus.ACTIVE,
      preferences: { language: 'en' },
    });
    return userId.toHexString();
  }

  /** A player with `bags` bags in H1 2027, saved in January. */
  const qualified = async (points: number, bags = 18): Promise<string> => {
    const id = await player(points, bagsFrom('2027-01-02T10:00:00.000Z', bags));
    return id;
  };

  /** The community reaches the target: the goal check opens the vote. */
  async function reachTarget(cycleId: string): Promise<void> {
    await cycles.collection.updateOne(
      { _id: new Types.ObjectId(cycleId) },
      { $set: { seasonBagProgress: 10_000 } },
    );
    await cron.checkCommunityGoal();
    expect((await season(cycleId))['status']).toBe(CycleStatus.BALLOT_OPEN);
  }

  /** Both season crons, as one tick runs them. */
  async function tick(): Promise<void> {
    await cron.checkBallotClose();
    await cron.checkCommunityGoal();
  }

  const vote = async (userId: string, prizeId: string): Promise<Reply> => {
    const reply = await call('POST', '/voting/vote', userId, { prizeId });
    return reply;
  };

  const prizeIds = async (cycleId: string): Promise<string[]> =>
    ((await season(cycleId))['prizes'] as Json[]).map(p => String(p['_id']));

  async function establishment(): Promise<string> {
    const _id = new Types.ObjectId();
    await establishments.collection.insertOne({ _id, name: 'Boulangerie du Lac' });
    return _id.toHexString();
  }

  const liveSeasons = () => cycles.find({ isLive: true }).lean();

  // ── voting stays open until the season ends ─────────────────────────────

  describe('voting opens at the target and closes at the season end', () => {
    it('opens on 10 May until 1 July 00:00 Tunis; a vote at 23:59:59 counts, at 00:00 it is refused', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const early = await qualified(100);
      const late = await qualified(90);

      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      expect(new Date((await season(cycleId))['ballotClosesAt'] as Date).toISOString()).toBe(
        H1_2027.end,
      );
      const active = data(await call('GET', '/voting/active', early));
      expect((active['cycle'] as Json)['ballotClosesAt']).toBe(H1_2027.end);

      // Two days later, where the 48 h ballot used to end, nothing closes.
      setClock('2027-05-12T10:00:00.000Z');
      await tick();
      expect((await season(cycleId))['status']).toBe(CycleStatus.BALLOT_OPEN);

      const [first] = await prizeIds(cycleId);
      setClock(LAST_SECOND_H1);
      await tick();
      expect((await vote(early, first as string)).status).toBe(201);

      setClock(H1_2027.end);
      const refused = await vote(late, first as string);
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.json)).toContain('BALLOT_CLOSED');

      await tick();
      expect((await season(cycleId))['status']).toBe(CycleStatus.COMPLETED);
    });
  });

  // ── who may vote ───────────────────────────────────────────────────────

  describe('eligibility is checked when the player votes', () => {
    it('a player at 17 bags when voting opens votes once after reaching 18', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const rows = bagsFrom('2027-01-02T10:00:00.000Z', 17);
      const userId = await player(100, rows);
      await qualified(50);

      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      const [prize] = await prizeIds(cycleId);

      setClock('2027-05-12T09:00:00.000Z');
      const notYet = data(await call('GET', '/voting/active', userId));
      expect((notYet['eligibility'] as Json)['canVote']).toBe(false);
      expect((notYet['eligibility'] as Json)['userBagsInCycle']).toBe(17);
      const tooFew = await vote(userId, prize as string);
      expect(tooFew.status).toBe(403);
      expect(JSON.stringify(tooFew.json)).toContain('NOT_ELIGIBLE');

      // The 18th bag, a week after voting opened.
      await accounts.collection.updateOne({ userId: new Types.ObjectId(userId) }, {
        $push: { pointsHistory: bagRow('2027-05-16T12:00:00.000Z') },
      } as Json);
      setClock('2027-05-17T09:00:00.000Z');
      const now = data(await call('GET', '/voting/active', userId));
      expect((now['eligibility'] as Json)['canVote']).toBe(true);
      expect((now['eligibility'] as Json)['userBagsInCycle']).toBe(18);

      expect((await vote(userId, prize as string)).status).toBe(201);
      const again = await vote(userId, prize as string);
      expect(again.status).toBe(409);
      expect(JSON.stringify(again.json)).toContain('ALREADY_VOTED');

      // The late voter is counted among the eligible.
      const results = data(await call('GET', '/voting/results', userId));
      expect(results['totalVoters']).toBe(1);
      expect(results['totalEligible'] as number).toBeGreaterThanOrEqual(2);
    });

    it('a bag saved after the vote closed does not qualify anyone', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const userId = await player(100, bagsFrom('2027-01-02T10:00:00.000Z', 17));
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      await accounts.collection.updateOne({ userId: new Types.ObjectId(userId) }, {
        $push: { pointsHistory: bagRow('2027-06-30T23:00:30.000Z') },
      } as Json);

      setClock(LAST_SECOND_H1);
      const active = data(await call('GET', '/voting/active', userId));
      expect((active['eligibility'] as Json)['userBagsInCycle']).toBe(17);
      expect((active['eligibility'] as Json)['canVote']).toBe(false);
    });
  });

  // ── one person, one vote ───────────────────────────────────────────────

  describe('the tally counts people, not points', () => {
    it('three low-point votes for A beat two high-point votes for B', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const low = await Promise.all([qualified(10), qualified(11), qualified(12)]);
      const high = await Promise.all([qualified(10_000), qualified(9_000)]);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      const [a, b] = (await prizeIds(cycleId)) as [string, string];

      setClock('2027-05-11T09:00:00.000Z');
      for (const id of low) {
        expect((await vote(id, a)).status).toBe(201);
      }
      for (const id of high) {
        expect((await vote(id, b)).status).toBe(201);
      }

      const results = data(await call('GET', '/voting/results', low[0] as string));
      const rows = results['results'] as Json[];
      expect(rows.map(r => [r['prizeId'], r['voterCount'], r['totalWeightedVotes']])).toEqual([
        [a, 3, 3],
        [b, 2, 2],
      ]);

      setClock(H1_2027.end);
      await tick();
      const closed = await season(cycleId);
      expect(closed['status']).toBe(CycleStatus.COMPLETED);
      expect(String(closed['winnerPrizeId'])).toBe(a);
      expect((closed['winner'] as Json)['voterCount']).toBe(3);
    });

    it('a tie goes to the prize listed first', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const [x, y] = await Promise.all([qualified(10), qualified(20)]);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      const [first, second] = (await prizeIds(cycleId)) as [string, string];

      setClock('2027-05-11T09:00:00.000Z');
      await vote(x as string, second);
      await vote(y as string, first);
      setClock(H1_2027.end);
      await tick();

      expect(String((await season(cycleId))['winnerPrizeId'])).toBe(first);
    });

    it('nobody voted: the first prize goes to the top three qualified players', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const top = await qualified(500);
      const second = await qualified(400);
      const short = await qualified(350, 17);
      const third = await qualified(300);
      const fourth = await qualified(200);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      const [first] = await prizeIds(cycleId);

      setClock(H1_2027.end);
      await tick();

      const closed = await season(cycleId);
      expect(closed['status']).toBe(CycleStatus.COMPLETED);
      expect(String(closed['winnerPrizeId'])).toBe(first);
      expect(closed['winner']).toEqual(expect.objectContaining({ name: 'Electric Scooter' }));
      const winners = data(await asAdmin('GET', `/voting/admin/cycles/${cycleId}/winners`));
      const ids = (winners as unknown as Json[]).map(w => w['userId']);
      expect(ids).toEqual([top, second, third]);
      expect(ids).not.toContain(short);
      expect(ids).not.toContain(fourth);
    });

    it('a bag saved after the season ended does not make a winner of its own close', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason({ recipientCount: 1 });
      const lateBag = await player(900, [
        ...bagsFrom('2027-01-02T10:00:00.000Z', 17),
        bagRow('2027-06-30T23:00:30.000Z'),
      ]);
      const onTime = await qualified(100);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);

      // The close runs a minute after the end.
      setClock('2027-06-30T23:01:00.000Z');
      await tick();

      const winners = data(await asAdmin('GET', `/voting/admin/cycles/${cycleId}/winners`));
      const ids = (winners as unknown as Json[]).map(w => w['userId']);
      expect(ids).toEqual([onTime]);
      expect(ids).not.toContain(lateBag);
    });
  });

  // ── discounts ───────────────────────────────────────────────────────────

  describe('the discount', () => {
    it('target missed: no vote, and every consumer at the bar claims the season discount', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason({ discountPercent: 20 });
      const top = await qualified(900);
      const oneBag = await player(10, [bagRow('2027-02-01T10:00:00.000Z')]);
      const shop = await establishment();

      setClock(H1_2027.end);
      await tick();

      const expired = await season(cycleId);
      expect(expired['status']).toBe(CycleStatus.EXPIRED);
      expect(expired['winnerPrizeId'] ?? null).toBeNull();
      for (const userId of [top, oneBag]) {
        const claim = await call('POST', '/loyalty/prize-claim/discount', userId, {
          establishmentId: shop,
        });
        expect(claim.status).toBe(201);
        expect(data(claim)['discountPercent']).toBe(20);
        expect(data(claim)['voucherCode']).toEqual(expect.any(String));
      }
    });

    it('everyone ranked below the top three gets the percent the admin set', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason({ discountPercent: 15 });
      const ranked = [];
      for (const points of [500, 400, 300, 200, 100]) {
        ranked.push(await qualified(points));
      }
      const shop = await establishment();
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      setClock(H1_2027.end);
      await tick();
      expect((await season(cycleId))['status']).toBe(CycleStatus.COMPLETED);

      const winner = await call('POST', '/loyalty/prize-claim/discount', ranked[0] as string, {
        establishmentId: shop,
      });
      expect(winner.status).toBe(400);
      expect(JSON.stringify(winner.json)).toContain('LEADERBOARD_CLAIM_GRAND_PRIZE');
      for (const userId of ranked.slice(3)) {
        const claim = await call('POST', '/loyalty/prize-claim/discount', userId, {
          establishmentId: shop,
        });
        expect(claim.status).toBe(201);
        expect(data(claim)['discountPercent']).toBe(15);
      }
    });
  });

  // ── fixed calendar ──────────────────────────────────────────────────────

  describe('a season is one half-year, Tunis midnights', () => {
    it.each([
      ['UTC midnights', '2027-01-01T00:00:00.000Z', '2027-07-01T00:00:00.000Z'],
      ['three months', H1_2027.start, '2027-03-31T23:00:00.000Z'],
      ['a whole year', H1_2027.start, H2_2027.end],
      ['an end one second short', H1_2027.start, LAST_SECOND_H1],
    ])('refuses %s, in the caller language', async (_label, start, end) => {
      setClock('2027-01-05T09:00:00.000Z');
      const refused = await asAdmin(
        'POST',
        '/voting/admin/cycles',
        seasonBody({ cycleStartDate: start, cycleEndDate: end }),
        'fr',
      );

      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('VOTING_SEASON_NOT_HALF_YEAR');
      expect(String(refused.json['message'])).toMatch(/semestre/);
      expect(await cycles.countDocuments({})).toBe(0);
    });

    it('accepts the half-year already under way, dated from its start', async () => {
      setClock('2027-03-15T09:00:00.000Z');
      const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody());

      expect(created.status).toBe(201);
      expect(data(created)['cycleStartDate']).toBe(H1_2027.start);
      expect(data(created)['cycleEndDate']).toBe(H1_2027.end);
      expect(data(created)['autoNextSeason']).toBe(true);
    });

    it('refuses a half-year that is over', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const refused = await asAdmin(
        'POST',
        '/voting/admin/cycles',
        seasonBody({ cycleStartDate: H2_2026.start, cycleEndDate: H2_2026.end }),
      );

      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('VOTING_SEASON_STARTS_IN_PAST');
    });

    it('refuses an edit to dates that are not a half-year, accepts the next half-year', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody());
      const cycleId = data(created)['_id'] as string;

      const bad = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        cycleEndDate: '2027-05-31T23:00:00.000Z',
      });
      expect(bad.status).toBe(400);
      expect(bad.json['code']).toBe('VOTING_SEASON_NOT_HALF_YEAR');

      const moved = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        cycleStartDate: H2_2027.start,
        cycleEndDate: H2_2027.end,
      });
      expect(moved.status).toBe(200);
      expect(data(moved)['cycleStartDate']).toBe(H2_2027.start);
    });

    it('a season stored with other dates keeps them: its name still saves with its dates sent back', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const _id = new Types.ObjectId();
      await cycles.collection.insertOne({
        _id,
        name: 'Old season',
        cycleNumber: 77,
        status: CycleStatus.ACTIVE,
        isLive: true,
        cycleStartDate: new Date('2026-12-01T00:00:00.000Z'),
        cycleEndDate: new Date('2027-05-15T00:00:00.000Z'),
        seasonBagTarget: 10,
        seasonBagProgress: 0,
        minimumBags: 18,
        recipientCount: 3,
        discountPercent: 10,
        prizes: PRIZES,
        snapshotReady: false,
      });

      const renamed = await asAdmin('PATCH', `/voting/admin/cycles/${_id.toHexString()}`, {
        name: 'Old season renamed',
        cycleEndDate: '2027-05-15T00:00:00.000Z',
      });

      expect(renamed.status).toBe(200);
      expect(data(renamed)['name']).toBe('Old season renamed');
    });
  });

  // ── auto mode ───────────────────────────────────────────────────────────

  describe('auto mode starts the next half-year', () => {
    it('a season that ends short starts the next one as its copy', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason({ seasonBagTarget: 40_000, minimumBags: 20 });
      const ended = await season(cycleId);

      setClock(H1_2027.end);
      await tick();

      expect((await season(cycleId))['status']).toBe(CycleStatus.EXPIRED);
      const [next] = await liveSeasons();
      expect(next).toEqual(
        expect.objectContaining({
          status: CycleStatus.ACTIVE,
          name: 'Big Prize',
          seasonBagTarget: 40_000,
          minimumBags: 20,
          recipientCount: 3,
          discountPercent: 15,
          autoNextSeason: true,
          cycleNumber: (ended['cycleNumber'] as number) + 1,
        }),
      );
      expect((next?.['cycleStartDate'] as Date).toISOString()).toBe(H2_2027.start);
      expect((next?.['cycleEndDate'] as Date).toISOString()).toBe(H2_2027.end);
      const copied = (next?.['prizes'] as Json[]).map(p => ({
        name: p['name'],
        description: p['description'],
        category: p['category'],
        value: p['value'],
        ...(p['imageUrl'] ? { imageUrl: p['imageUrl'] } : {}),
        ...(p['nameI18n'] ? { nameI18n: p['nameI18n'] } : {}),
        ...(p['descriptionI18n'] ? { descriptionI18n: p['descriptionI18n'] } : {}),
      }));
      expect(copied).toEqual(PRIZES);
    });

    it('carries a prize image of our storage into the next season, and leaves a legacy link from another site behind', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      // Stored before seasons took only our storage; the API refuses it today.
      const legacy = 'https://res.cloudinary.com/demo/image/upload/phone.jpg';
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $set: { 'prizes.1.imageUrl': legacy } },
      );

      setClock(H1_2027.end);
      await tick();

      const [next] = await liveSeasons();
      const prizes = next?.['prizes'] as Json[];
      expect(prizes.map(p => p['name'])).toEqual(PRIZES.map(p => p.name));
      expect(prizes[0]?.['imageUrl']).toBe(ownStorageUrl());
      // The phone shows its fallback until the admin uploads a picture.
      expect(prizes[1]).not.toHaveProperty('imageUrl');
    });

    it('a season that ends with a vote starts the next one too, once however often the cron runs', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      await qualified(100);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);

      setClock('2027-06-30T23:00:05.000Z');
      await tick();
      await Promise.all([tick(), cron.checkCommunityGoal(), cron.checkCommunityGoal()]);

      expect((await season(cycleId))['status']).toBe(CycleStatus.COMPLETED);
      const all = await cycles.find({}).lean();
      expect(all).toHaveLength(2);
      const live = await liveSeasons();
      expect(live).toHaveLength(1);
      expect((live[0]?.['cycleStartDate'] as Date).toISOString()).toBe(H2_2027.start);
    });

    it('counts the bags saved since the half-year started when the next season starts late', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      await liveSeason();
      await player(10, [bagRow('2027-07-01T08:00:00.000Z'), bagRow('2027-07-01T09:00:00.000Z')]);

      // The first check after the end runs late, on 1 July in the afternoon.
      setClock('2027-07-01T14:00:00.000Z');
      await tick();

      const [next] = await liveSeasons();
      expect(next?.['seasonBagProgress']).toBe(2);
    });

    it('off: nothing starts at the end; turned back on, the current half-year starts', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const off = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        autoNextSeason: false,
      });
      expect(off.status).toBe(200);
      expect(data(off)['autoNextSeason']).toBe(false);

      setClock(H1_2027.end);
      await tick();
      await tick();
      expect((await season(cycleId))['status']).toBe(CycleStatus.EXPIRED);
      expect(await liveSeasons()).toHaveLength(0);
      expect(await cycles.countDocuments({})).toBe(1);

      // Weeks later the admin turns it back on, on the closed season.
      setClock('2027-08-10T09:00:00.000Z');
      const on = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        autoNextSeason: true,
      });
      expect(on.status).toBe(200);
      await tick();

      const [next] = await liveSeasons();
      expect((next?.['cycleStartDate'] as Date).toISOString()).toBe(H2_2027.start);
      expect(next?.['autoNextSeason']).toBe(true);
    });

    it('never starts a half-year that is already over', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      await cycles.collection.insertOne({
        name: 'Long ago',
        cycleNumber: 5,
        status: CycleStatus.EXPIRED,
        isLive: null,
        cycleStartDate: new Date('2025-12-31T23:00:00.000Z'),
        cycleEndDate: new Date('2026-06-30T23:00:00.000Z'),
        seasonBagTarget: 10,
        seasonBagProgress: 0,
        minimumBags: 18,
        recipientCount: 3,
        discountPercent: 10,
        prizes: PRIZES,
        autoNextSeason: true,
        standingsFrozenAt: new Date('2026-06-30T23:00:00.000Z'),
        snapshotReady: false,
      });

      await tick();

      const [next] = await liveSeasons();
      expect((next?.['cycleStartDate'] as Date).toISOString()).toBe(H1_2027.start);
    });

    it('a season stored with an end mid half-year is followed by the next full half-year, from its start', async () => {
      setClock('2027-05-15T00:00:00.000Z');
      await cycles.collection.insertOne({
        name: 'Old season',
        cycleNumber: 6,
        status: CycleStatus.ACTIVE,
        isLive: true,
        cycleStartDate: new Date('2026-12-01T00:00:00.000Z'),
        cycleEndDate: new Date('2027-05-15T00:00:00.000Z'),
        seasonBagTarget: 10,
        seasonBagProgress: 0,
        minimumBags: 18,
        recipientCount: 3,
        discountPercent: 10,
        prizes: PRIZES,
        snapshotReady: false,
      });

      await tick();

      // Nothing is live until the next half-year begins: a season live before
      // its start would show progress that counts nothing.
      expect(await liveSeasons()).toHaveLength(0);
      setClock('2027-06-30T22:59:59.000Z');
      await tick();
      expect(await liveSeasons()).toHaveLength(0);

      setClock(H2_2027.start);
      await tick();
      const [next] = await liveSeasons();
      expect((next?.['cycleStartDate'] as Date).toISOString()).toBe(H2_2027.start);
      expect((next?.['cycleEndDate'] as Date).toISOString()).toBe(H2_2027.end);
    });

    it('a draft for the next half-year stays a draft, and cannot be activated over the copy', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      await liveSeason();
      const draft = await asAdmin(
        'POST',
        '/voting/admin/cycles',
        seasonBody({
          name: 'Prepared draft',
          cycleStartDate: H2_2027.start,
          cycleEndDate: H2_2027.end,
        }),
      );
      expect(draft.status).toBe(201);
      const draftId = data(draft)['_id'] as string;

      setClock(H1_2027.end);
      await tick();

      const [next] = await liveSeasons();
      expect(next?.['name']).toBe('Big Prize');
      expect((await season(draftId))['status']).toBe(CycleStatus.DRAFT);

      // The copy has ended its half-year too; the draft would close it twice.
      setClock('2027-12-31T23:00:05.000Z');
      await tick();
      const refused = await asAdmin('POST', `/voting/admin/cycles/${draftId}/activate`);
      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('VOTING_SEASON_OVERLAPS');
      expect((await season(draftId))['status']).toBe(CycleStatus.DRAFT);
    });
  });

  // ── review of 2026-11-22 ────────────────────────────────────────────────

  describe('auto mode, the edges', () => {
    it('a check whose bag count fails starts nothing; the next one starts the season with its bags', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      await liveSeason();
      await player(10, [bagRow('2027-07-01T08:00:00.000Z'), bagRow('2027-07-01T09:00:00.000Z')]);

      setClock('2027-07-01T14:00:00.000Z');
      // Only the season's bag count fails (one group over every account),
      // once; the close's own reads go through.
      const original = accounts.aggregate.bind(accounts);
      let failed = false;
      const failing = jest.spyOn(accounts, 'aggregate').mockImplementation(((pipeline: Json[]) => {
        const group = pipeline.find(stage => '$group' in stage)?.['$group'] as Json | undefined;
        if (!failed && group?.['_id'] === null) {
          failed = true;
          throw new Error('bag count down');
        }
        return original(pipeline as never);
      }) as never);
      await tick();
      failing.mockRestore();
      expect(failed).toBe(true);
      expect(await liveSeasons()).toHaveLength(0);

      await tick();
      const [next] = await liveSeasons();
      expect(next?.['seasonBagProgress']).toBe(2);
    });

    it('an admin switching auto mode waits for a season-dates write under way', async () => {
      // Real clock: the lock's wait is measured on it.
      const cycleId = await liveSeason();
      const heldFor = 1_500;
      await connection.db
        ?.collection(SEASON_DATES_LOCK_COLLECTION)
        .updateOne(
          { _id: 'season-dates' as never },
          { $set: { owner: 'roll-over', lockedUntil: new Date(Date.now() + heldFor) } },
          { upsert: true },
        );

      const startedAt = Date.now();
      const off = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        autoNextSeason: false,
      });

      expect(off.status).toBe(200);
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(heldFor - 100);
      expect((await season(cycleId))['autoNextSeason']).toBe(false);
    });

    it('a draft in a half-year already over is refused activation, and stays a draft', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const { insertedId } = await cycles.collection.insertOne({
        name: 'Forgotten draft',
        cycleNumber: 7,
        status: CycleStatus.DRAFT,
        isLive: null,
        // Stored before half-years: its dates are its own.
        cycleStartDate: new Date('2026-09-01T00:00:00.000Z'),
        cycleEndDate: new Date('2026-12-15T00:00:00.000Z'),
        seasonBagTarget: 10,
        seasonBagProgress: 0,
        minimumBags: 18,
        recipientCount: 3,
        discountPercent: 10,
        prizes: PRIZES,
        snapshotReady: false,
      });

      const refused = await asAdmin(
        'POST',
        `/voting/admin/cycles/${insertedId.toHexString()}/activate`,
        undefined,
        'fr',
      );

      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('VOTING_SEASON_STARTS_IN_PAST');
      expect(String(refused.json['message'])).toMatch(/terminé/);
      expect((await season(insertedId.toHexString()))['status']).toBe(CycleStatus.DRAFT);
      expect(await liveSeasons()).toHaveLength(0);
    });

    it('a draft stored before half-years whose end is still ahead activates on its own dates', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const { insertedId } = await cycles.collection.insertOne({
        name: 'Old draft',
        cycleNumber: 8,
        status: CycleStatus.DRAFT,
        isLive: null,
        cycleStartDate: new Date('2027-01-02T00:00:00.000Z'),
        cycleEndDate: new Date('2027-05-15T00:00:00.000Z'),
        seasonBagTarget: 10,
        seasonBagProgress: 0,
        minimumBags: 18,
        recipientCount: 3,
        discountPercent: 10,
        prizes: PRIZES,
        snapshotReady: false,
      });
      await player(10, [bagRow('2027-01-03T08:00:00.000Z')]);

      const activated = await asAdmin(
        'POST',
        `/voting/admin/cycles/${insertedId.toHexString()}/activate`,
      );

      expect(activated.status).toBe(200);
      expect(data(activated)).toMatchObject({ status: CycleStatus.ACTIVE, seasonBagProgress: 1 });
    });
  });

  describe('the eligible count', () => {
    it('counts, within the hour, a player who qualifies after voting opened and never votes', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      await qualified(100);
      const late = await player(90, bagsFrom('2027-01-02T10:00:00.000Z', 17));
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      const eligible = async (): Promise<unknown> =>
        data(await asAdmin('GET', `/voting/admin/cycles/${cycleId}/stats`))['totalEligible'];
      expect(await eligible()).toBe(1);

      await accounts.collection.updateOne({ userId: new Types.ObjectId(late) }, {
        $push: { pointsHistory: bagRow('2027-05-10T09:10:00.000Z') },
      } as Json);
      // Within the hour the list is fresh: nothing to refresh yet.
      setClock('2027-05-10T09:40:00.000Z');
      await cron.retryFailedSnapshots();
      expect(await eligible()).toBe(1);

      setClock('2027-05-10T10:01:00.000Z');
      await cron.retryFailedSnapshots();
      expect(await eligible()).toBe(2);
    });

    it('after the end, before the close: the season counts bags up to its end only', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      await qualified(100);
      const late = await player(90, bagsFrom('2027-01-02T10:00:00.000Z', 17));
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      await accounts.collection.updateOne({ userId: new Types.ObjectId(late) }, {
        $push: { pointsHistory: bagRow('2027-06-30T23:00:02.000Z') },
      } as Json);

      // The close cron has not run yet.
      setClock('2027-06-30T23:00:30.000Z');
      const active = data(await call('GET', '/voting/active', late));
      expect((active['eligibility'] as Json)['userBagsInCycle']).toBe(17);
      expect((active['eligibility'] as Json)['canVote']).toBe(false);
      await cron.retryFailedSnapshots();
      const stats = data(await asAdmin('GET', `/voting/admin/cycles/${cycleId}/stats`));
      expect(stats['totalEligible']).toBe(1);
    });

    it('a refresh that reaches a season already closed leaves it as the close left it', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      await qualified(100);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      setClock('2027-06-30T23:00:05.000Z');
      await tick();
      const closed = await season(cycleId);
      expect(closed['status']).toBe(CycleStatus.COMPLETED);
      await qualified(80);

      // The hourly refresh read the season while it was open, then the close ran.
      await voting.createEligibilitySnapshots(cycleId);

      const after = await season(cycleId);
      expect(after['eligibilityRefreshedAt']).toEqual(closed['eligibilityRefreshedAt']);
      const stats = data(await asAdmin('GET', `/voting/admin/cycles/${cycleId}/stats`));
      expect(stats['totalEligible']).toBe(1);
    });
  });

  describe('the admin routes answer in their documented shape', () => {
    it('tally, stats and archive', async () => {
      setClock('2027-01-05T09:00:00.000Z');
      const cycleId = await liveSeason();
      const voter = await qualified(100);
      setClock('2027-05-10T09:00:00.000Z');
      await reachTarget(cycleId);
      const [, second] = await prizeIds(cycleId);
      expect((await vote(voter, second as string)).status).toBe(201);
      // The close cron stopped part way: the season waits in TALLYING.
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $set: { status: CycleStatus.TALLYING, tallyStartedAt: new Date() } },
      );

      setClock('2027-07-01T09:00:00.000Z');
      const tallied = await asAdmin('POST', `/voting/admin/cycles/${cycleId}/tally`);
      expect(tallied.status).toBe(200);
      expect(data(tallied)).toMatchObject({ status: CycleStatus.COMPLETED });
      const stats = await asAdmin('GET', `/voting/admin/cycles/${cycleId}/stats`);
      expect(data(stats)).toMatchObject({ totalVoters: 1, totalEligible: 1 });
      const archived = await asAdmin('POST', `/voting/admin/cycles/${cycleId}/archive`);
      expect(archived.status).toBe(200);
      expect(data(archived)).toMatchObject({ status: CycleStatus.ARCHIVED });
    });
  });
});
