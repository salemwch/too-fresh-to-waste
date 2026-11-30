/**
 * The season's discount percentage, against a real MongoDB replica set, over
 * HTTP.
 *
 * "10%" used to exist only as copy in the apps: the server stored no percent,
 * so an admin could not run a season at 15% and a claimed voucher did not say
 * what it was worth. The percent is now `VotingCycle.discountPercent`, set by
 * the admin per season, returned on every response the prize screens read, and
 * copied onto the claim when it is made, so a voucher keeps the percent it was
 * claimed at. Once a season has a discount claim its percent is frozen.
 *
 * Real: VotingController, VotingAdminController, LoyaltyController (its prize
 * routes), VotingService, VotingPrizeService, VotingPrizeAdminService,
 * PrizeClaimService, SeasonStandingsService, every model, RolesGuard, the
 * production exception filter, envelope interceptor and validation pipe.
 * Stubbed: sign-in (a header names the user), the throttler, push and email
 * delivery, and the loyalty services the prize routes never call.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import {
  CycleStatus,
  halfYearStartingAtOrAfter,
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
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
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
import { VotingCycle, VotingCycleSchema } from '../schemas/voting-cycle.schema';
import { VotingEligibility, VotingEligibilitySchema } from '../schemas/voting-eligibility.schema';
import { SeasonStandingsService } from '../services/season-standings.service';
import { SeasonWinnerNotifier } from '../services/season-winner-notifier.service';
import { VotingPrizeAdminService } from '../services/voting-prize-admin.service';
import { VotingPrizeService } from '../services/voting-prize.service';
import { VotingAdminController } from '../voting-admin.controller';
import { VotingController } from '../voting.controller';
import { VotingService } from '../voting.service';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const ADMIN_ID = new Types.ObjectId().toHexString();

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

describe('Season discount percent - admin-set, shown, frozen on the claim (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let cycles: Model<Json>;
  let accounts: Model<Json>;
  let claims: Model<Json>;
  let establishments: Model<Json>;
  let users: Model<Json>;
  let voting: VotingService;
  let cycleNumber = 1000;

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
      dbName: `season_discount_${process.pid}_${Date.now()}`,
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
    claims = model(PrizeClaim.name);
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
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: { add: jest.fn() } },
        ...schemas.map(([name]) => ({ provide: getModelToken(name), useValue: model(name) })),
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

    voting = moduleRef.get(VotingService);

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
    for (const m of Object.values(connection.models)) {
      await m.deleteMany({});
    }
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function call(
    method: 'GET' | 'POST' | 'PATCH',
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
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Json;
    return { status: res.status, json };
  }

  async function asAdmin(
    method: 'POST' | 'PATCH',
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

  /** The translated message of the first error on the percent field. */
  const fieldMessage = (reply: Reply): string => {
    const errors = (reply.json['errors'] ?? []) as Json[];
    return String(errors.find(e => e['field'] === 'discountPercent')?.['message'] ?? '');
  };

  /** A ranked player: an active loyalty account that has saved a bag. */
  async function player(points: number): Promise<string> {
    const userId = new Types.ObjectId();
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
      email: `player-${userId.toHexString()}@test.tn`,
      status: UserStatus.ACTIVE,
    });
    return userId.toHexString();
  }

  async function establishment(): Promise<string> {
    const _id = new Types.ObjectId();
    await establishments.collection.insertOne({ _id, name: 'Boulangerie du Lac' });
    return _id.toHexString();
  }

  /** The body the admin form sends to create a season. */
  function seasonBody(over: Json = {}): Json {
    // A season is one half-year (Tunis midnights): the next one to start.
    const halfYear = halfYearStartingAtOrAfter(new Date());
    return {
      name: 'Summer 2026',
      cycleStartDate: halfYear.start.toISOString(),
      cycleEndDate: halfYear.end.toISOString(),
      seasonBagTarget: 30000,
      minimumBags: 25,
      recipientCount: 3,
      prizes: [
        {
          name: 'Electric Scooter',
          description: 'A scooter',
          category: PrizeCategory.ELECTRIC_SCOOTER,
          value: '2000 DT',
        },
        { name: 'Phone', description: 'A phone', category: PrizeCategory.PHONE, value: '1500 DT' },
      ],
      ...over,
    };
  }

  /** Admin creates the season, activates it, and the cron expires it short of its goal. */
  async function playedAndExpired(over: Json = {}): Promise<string> {
    const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody(over));
    expect(created.status).toBe(201);
    const cycleId = data(created)['_id'] as string;
    expect((await asAdmin('POST', `/voting/admin/cycles/${cycleId}/activate`)).status).toBe(200);
    // Its end date passes (expiry re-checks it, L8).
    await cycles.collection.updateOne(
      { _id: new Types.ObjectId(cycleId) },
      { $set: { cycleEndDate: new Date(Date.now() - 60 * 1000) } },
    );
    expect(await voting.expireCycle(cycleId)).not.toBeNull();
    return cycleId;
  }

  /** A season stored before the field existed: no `discountPercent` key at all. */
  async function legacyExpiredSeason(): Promise<string> {
    const _id = new Types.ObjectId();
    cycleNumber += 1;
    const now = Date.now();
    await cycles.collection.insertOne({
      _id,
      name: `Legacy ${cycleNumber}`,
      cycleNumber,
      status: CycleStatus.EXPIRED,
      isLive: null,
      cycleStartDate: new Date(now - 90 * DAY_MS),
      cycleEndDate: new Date(now - DAY_MS),
      seasonBagTarget: 100,
      seasonBagProgress: 10,
      minimumBags: 1,
      recipientCount: 3,
      snapshotReady: false,
      prizes: [],
    });
    return _id.toHexString();
  }

  // ── tests ───────────────────────────────────────────────────────────────

  describe('the admin sets it', () => {
    it('stores the percent the admin creates a season with, and the consumer sees it', async () => {
      const created = await asAdmin(
        'POST',
        '/voting/admin/cycles',
        seasonBody({ discountPercent: 15 }),
      );
      expect(created.status).toBe(201);
      expect(data(created)['discountPercent']).toBe(15);
      const cycleId = data(created)['_id'] as string;
      await asAdmin('POST', `/voting/admin/cycles/${cycleId}/activate`);

      const active = data(await call('GET', '/voting/active', await player(10)));

      expect((active['cycle'] as Json)['discountPercent']).toBe(15);
    });

    it('defaults to 10 when the admin leaves it out', async () => {
      const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody());

      expect(created.status).toBe(201);
      expect(data(created)['discountPercent']).toBe(10);
      const stored = await cycles.collection.findOne({
        _id: new Types.ObjectId(data(created)['_id'] as string),
      });
      expect(stored?.['discountPercent']).toBe(10);
    });

    it('lets the admin change it on a season in play, and the consumer sees the change', async () => {
      const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody());
      const cycleId = data(created)['_id'] as string;
      await asAdmin('POST', `/voting/admin/cycles/${cycleId}/activate`);

      const updated = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        discountPercent: 15,
      });

      expect(updated.status).toBe(200);
      expect(data(updated)['discountPercent']).toBe(15);
      const active = data(await call('GET', '/voting/active', await player(10)));
      expect((active['cycle'] as Json)['discountPercent']).toBe(15);
    });

    it.each([
      ['zero', 0, 'VALIDATION_MIN'],
      ['below the 10% floor', 9, 'VALIDATION_MIN'],
      ['over 100', 101, 'VALIDATION_MAX'],
      ['a fraction', 12.5, 'VALIDATION_INTEGER'],
      ['a string', '15', 'VALIDATION_INTEGER'],
    ])('refuses %s on create and on update, in the caller language', async (_l, bad, code) => {
      const created = await asAdmin(
        'POST',
        '/voting/admin/cycles',
        seasonBody({ discountPercent: bad }),
        'fr',
      );
      expect(created.status).toBe(400);
      expect(created.json['code']).toBe('VALIDATION_FAILED');
      const createErrors = created.json['errors'] as Json[];
      expect(createErrors).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'discountPercent', code })]),
      );
      // French, not the English the DTO was written in.
      expect(fieldMessage(created)).toMatch(/Saisissez/);
      expect(await cycles.countDocuments({})).toBe(0);

      const ok = await asAdmin('POST', '/voting/admin/cycles', seasonBody());
      const cycleId = data(ok)['_id'] as string;
      const updated = await asAdmin(
        'PATCH',
        `/voting/admin/cycles/${cycleId}`,
        { discountPercent: bad },
        'ar',
      );
      expect(updated.status).toBe(400);
      expect(updated.json['errors']).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'discountPercent', code })]),
      );
      // Arabic: a message, and not a word of it in Latin script.
      expect(fieldMessage(updated)).not.toBe('');
      expect(fieldMessage(updated)).not.toMatch(/[A-Za-z]/);
      const stored = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(stored?.['discountPercent']).toBe(10);
    });

    it.each([10, 100])('accepts the boundary %i', async percent => {
      const created = await asAdmin(
        'POST',
        '/voting/admin/cycles',
        seasonBody({ discountPercent: percent }),
      );

      expect(created.status).toBe(201);
      expect(data(created)['discountPercent']).toBe(percent);
    });
  });

  describe('the claim of an ended season', () => {
    it('shows the season percent on the claim status and the voting prize status', async () => {
      const userId = await player(50);
      await playedAndExpired({ discountPercent: 15 });

      const status = data(await call('GET', '/loyalty/prize-claim/status', userId));
      const prize = data(await call('GET', '/voting/my-prize', userId));

      expect(status).toMatchObject({ eligiblePrizeType: 'discount', discountPercent: 15 });
      expect(prize['discountPercent']).toBe(15);
    });

    it('stores the percent on the claim, and returns it on the claim', async () => {
      const userId = await player(50);
      await playedAndExpired({ discountPercent: 15 });

      const reply = await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });

      expect(reply.status).toBe(201);
      expect(data(reply)).toMatchObject({ prizeType: 'discount', discountPercent: 15 });
      const stored = await claims.collection.findOne({ userId: new Types.ObjectId(userId) });
      expect(stored?.['discountPercent']).toBe(15);
      const status = data(await call('GET', '/loyalty/prize-claim/status', userId));
      expect((status['claim'] as Json)['discountPercent']).toBe(15);
    });

    it('reads 10 for a season stored before the field existed, and claims at 10', async () => {
      const userId = await player(50);
      await legacyExpiredSeason();

      const status = data(await call('GET', '/loyalty/prize-claim/status', userId));
      const reply = await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });

      expect(status['discountPercent']).toBe(10);
      expect(reply.status).toBe(201);
      expect(data(reply)['discountPercent']).toBe(10);
      const stored = await claims.collection.findOne({ userId: new Types.ObjectId(userId) });
      expect(stored?.['discountPercent']).toBe(10);
    });

    it('answers 10 when no season has ended yet', async () => {
      const status = data(await call('GET', '/loyalty/prize-claim/status', await player(50)));

      expect(status).toMatchObject({ eligiblePrizeType: null, discountPercent: 10 });
    });
  });

  describe('changing it after the close', () => {
    it('is allowed while nobody has claimed, and the claim then takes the new percent', async () => {
      const userId = await player(50);
      const cycleId = await playedAndExpired({ discountPercent: 15 });

      const updated = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        discountPercent: 20,
      });
      const reply = await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });

      expect(updated.status).toBe(200);
      expect(data(reply)['discountPercent']).toBe(20);
    });

    it('is refused once a discount was claimed, in the caller language, and changes nothing', async () => {
      const userId = await player(50);
      const cycleId = await playedAndExpired({ discountPercent: 15 });
      await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });

      const refused = await asAdmin(
        'PATCH',
        `/voting/admin/cycles/${cycleId}`,
        { discountPercent: 25, name: 'Renamed' },
        'fr',
      );

      expect(refused.status).toBe(400);
      expect(refused.json['code']).toBe('VOTING_DISCOUNT_LOCKED_AFTER_CLAIM');
      expect(String(refused.json['message'])).toMatch(/réduction/);
      const stored = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(stored).toMatchObject({ discountPercent: 15, name: 'Summer 2026' });
      const claim = await claims.collection.findOne({ userId: new Types.ObjectId(userId) });
      expect(claim?.['discountPercent']).toBe(15);
    });

    it('still accepts the same percent sent again, as the admin form does', async () => {
      const userId = await player(50);
      const cycleId = await playedAndExpired({ discountPercent: 15 });
      await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });

      const resent = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        discountPercent: 15,
        name: 'Renamed',
      });

      expect(resent.status).toBe(200);
      expect(data(resent)).toMatchObject({ discountPercent: 15, name: 'Renamed' });
    });

    it('still lets the admin rename the season once a discount was claimed, and keeps the percent', async () => {
      const userId = await player(50);
      const cycleId = await playedAndExpired({ discountPercent: 15 });
      await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });

      const renamed = await asAdmin('PATCH', `/voting/admin/cycles/${cycleId}`, {
        name: 'Renamed',
      });

      expect(renamed.status).toBe(200);
      expect(data(renamed)).toMatchObject({ discountPercent: 15, name: 'Renamed' });
      const stored = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
      expect(stored).toMatchObject({ discountPercent: 15, name: 'Renamed' });
    });

    it('is not frozen by a claim on another season', async () => {
      const userId = await player(50);
      const older = await legacyExpiredSeason();
      await call('POST', '/loyalty/prize-claim/discount', userId, {
        establishmentId: await establishment(),
      });
      const created = await asAdmin('POST', '/voting/admin/cycles', seasonBody());
      const newer = data(created)['_id'] as string;

      const updated = await asAdmin('PATCH', `/voting/admin/cycles/${newer}`, {
        discountPercent: 30,
      });
      const refusedOld = await asAdmin('PATCH', `/voting/admin/cycles/${older}`, {
        discountPercent: 30,
      });

      expect(updated.status).toBe(200);
      expect(refusedOld.status).toBe(400);
      expect(refusedOld.json['code']).toBe('VOTING_DISCOUNT_LOCKED_AFTER_CLAIM');
    });
  });
});
