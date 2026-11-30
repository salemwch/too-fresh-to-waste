/**
 * Which season fields an admin may still change, by season status, against a
 * real MongoDB replica set, over HTTP.
 *
 * Players work toward the goal, the threshold and the prizes from the day a
 * season starts, so `PATCH /voting/admin/cycles/:id` refuses those once the
 * season is ACTIVE, and the end date and number of winners too once voting has
 * opened: 400 `FIELD_LOCKED_AFTER_ACTIVATION`, naming the field, nothing
 * stored. The server reads the rule from the shared `seasonFieldsLockedIn`
 * table, which the admin form also uses. The expected values below are a
 * literal table on purpose: computed from `seasonFieldsLockedIn`, this spec
 * would agree with the shared table even when it is wrong.
 *
 * Real: VotingAdminController, VotingService, SeasonStandingsService,
 * SeasonWinnerNotifier, every model, RolesGuard, the
 * production exception filter, envelope interceptor and validation pipe.
 * Stubbed: sign-in (a header names the user), the throttler, push and email,
 * and the prize admin service (its routes are not called).
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import {
  CycleStatus,
  halfYearContaining,
  halfYearStartingAtOrAfter,
  PrizeCategory,
  UserRole,
  type HalfYear,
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
import { ownStorageUrl, useOwnStorageEnv } from '../../../test/helpers/own-storage';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { LoyaltyAccount, LoyaltyAccountSchema } from '../../loyalty/schemas/loyalty-account.schema';
import { PrizeClaim, PrizeClaimSchema } from '../../loyalty/schemas/prize-claim.schema';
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
import { VotingAdminController } from '../voting-admin.controller';
import { VotingService } from '../voting.service';

const MONGO_URI = requireMongoTestUri();
const ADMIN_ID = new Types.ObjectId().toHexString();

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  json: Json;
}

type LockableField =
  | 'prizes'
  | 'minimumBags'
  | 'seasonBagTarget'
  | 'cycleStartDate'
  | 'cycleEndDate'
  | 'recipientCount';

const LOCKABLE_FIELDS: readonly LockableField[] = [
  'prizes',
  'minimumBags',
  'seasonBagTarget',
  'cycleStartDate',
  'cycleEndDate',
  'recipientCount',
];

const FROM_ACTIVE: readonly LockableField[] = [
  'prizes',
  'minimumBags',
  'seasonBagTarget',
  'cycleStartDate',
];

/** The product rule, written out by hand. One row per `CycleStatus` value. */
const EXPECTED_LOCKED: Readonly<Record<string, readonly LockableField[]>> = {
  DRAFT: [],
  ACTIVE: FROM_ACTIVE,
  BALLOT_OPEN: LOCKABLE_FIELDS,
  TALLYING: LOCKABLE_FIELDS,
  COMPLETED: LOCKABLE_FIELDS,
  EXPIRED: LOCKABLE_FIELDS,
  ARCHIVED: LOCKABLE_FIELDS,
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** The half-year `n` after the current one: 0 the current one, -1 the one before. */
const halfYear = (n: number): HalfYear => {
  let h = halfYearContaining(new Date());
  for (let i = 0; i < n; i += 1) {
    h = halfYearStartingAtOrAfter(h.end);
  }
  for (let i = 0; i > n; i -= 1) {
    h = halfYearContaining(new Date(h.start.getTime() - 1));
  }
  return h;
};
// Seasons are half-years (owner, 2026-11-18). The stored season spans the
// current and the next half-year, as a season stored before that may, so
// moving either date alone lands on a half-year: these tests are about the
// locks, not the calendar.
const STORED_START = halfYear(0).start;
const STORED_END = halfYear(1).end;
const STORED_PRIZES = [
  {
    name: 'Electric Scooter',
    description: 'A scooter',
    category: PrizeCategory.ELECTRIC_SCOOTER,
    value: '2000 DT',
  },
  { name: 'Phone', description: 'A phone', category: PrizeCategory.PHONE, value: '1500 DT' },
];

/** A valid new value for each field, different from what the season stores. */
const NEW_VALUE: Readonly<Record<LockableField, unknown>> = {
  prizes: [
    {
      name: 'Hotel Stay',
      description: 'Two nights',
      category: PrizeCategory.HOTEL_STAY,
      value: '800 DT',
    },
    {
      name: 'Phone',
      description: 'A newer phone',
      category: PrizeCategory.PHONE,
      value: '1800 DT',
    },
  ],
  minimumBags: 40,
  seasonBagTarget: 45000,
  // The next half-year alone, and the current one alone.
  cycleStartDate: halfYear(1).start.toISOString(),
  cycleEndDate: halfYear(0).end.toISOString(),
  recipientCount: 7,
};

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

describe('Season fields locked by status - admin PATCH (real MongoDB, HTTP)', () => {
  useOwnStorageEnv();

  let connection: Connection;
  let app: INestApplication | undefined;
  let base: string;
  let cycles: Model<Json>;
  let counters: Model<Json>;
  let cycleNumber = 2000;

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
        email: 'admin@test.tn',
        role: req.headers['x-user-role'] ?? UserRole.CONSUMER,
      };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `season_field_locks_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const schemas: [string, mongoose.Schema][] = [
      [VotingCycle.name, VotingCycleSchema],
      [Vote.name, VoteSchema],
      [VotingEligibility.name, VotingEligibilitySchema],
      [VotingAuditLog.name, VotingAuditLogSchema],
      [Counter.name, CounterSchema],
      [PrizeClaim.name, PrizeClaimSchema],
      [LoyaltyAccount.name, LoyaltyAccountSchema],
      [User.name, UserSchema],
      [SeasonStanding.name, SeasonStandingSchema],
      [SeasonStandingDraft.name, SeasonStandingDraftSchema],
    ];
    const models = new Map<string, Model<Json>>();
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
    counters = model(Counter.name);

    const moduleRef = await Test.createTestingModule({
      controllers: [VotingAdminController],
      providers: [
        VotingService,
        prizeImageCleanupStub(),
        SeasonStandingsService,
        SeasonWinnerNotifier,
        { provide: getQueueToken(NOTIFICATION_QUEUE), useValue: { add: jest.fn() } },
        ...schemas.map(([name]) => ({ provide: getModelToken(name), useValue: model(name) })),
        { provide: NotificationService, useValue: sideChannel() },
        { provide: EmailNotificationService, useValue: sideChannel() },
        { provide: ConfigService, useValue: { get: () => undefined } },
        // The prize routes are not called here.
        { provide: VotingPrizeAdminService, useValue: sideChannel() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    // A failed bootstrap leaves the app unset; closing it must not hide that error.
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    for (const m of Object.values(connection.models)) {
      await m.deleteMany({});
    }
  });

  // ── helpers ─────────────────────────────────────────────────────────────

  async function patch(cycleId: string, body: unknown, lang?: string): Promise<Reply> {
    const res = await fetch(`${base}/voting/admin/cycles/${cycleId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': ADMIN_ID,
        'x-user-role': UserRole.ADMIN,
        ...(lang ? { 'Accept-Language': lang } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Json;
    return { status: res.status, json };
  }

  /** A season stored in this status, as the admin created and moved it. */
  async function seasonIn(status: string): Promise<string> {
    const _id = new Types.ObjectId();
    cycleNumber += 1;
    await cycles.collection.insertOne({
      _id,
      name: `Season ${cycleNumber}`,
      cycleNumber,
      status,
      isLive: status === CycleStatus.ACTIVE || status === CycleStatus.BALLOT_OPEN ? true : null,
      cycleStartDate: STORED_START,
      cycleEndDate: STORED_END,
      seasonBagTarget: 30000,
      seasonBagProgress: 0,
      minimumBags: 25,
      recipientCount: 3,
      discountPercent: 10,
      snapshotReady: false,
      prizes: STORED_PRIZES,
    });
    return _id.toHexString();
  }

  const stored = async (cycleId: string): Promise<Json | null> => {
    const doc = await cycles.collection.findOne({ _id: new Types.ObjectId(cycleId) });
    return doc as Json | null;
  };

  /** How the stored season must read once `field` took `NEW_VALUE[field]`. */
  function storedShape(field: LockableField): Json {
    const value = NEW_VALUE[field];
    if (field === 'cycleStartDate' || field === 'cycleEndDate') {
      return { [field]: new Date(value as string) };
    }
    return { [field]: value };
  }

  // ── tests ───────────────────────────────────────────────────────────────

  it('the expected table covers every season status, and nothing else', () => {
    expect(Object.keys(EXPECTED_LOCKED).sort()).toEqual(Object.values(CycleStatus).sort());
  });

  describe.each(Object.values(CycleStatus))('a season in %s', status => {
    const locked = EXPECTED_LOCKED[status] ?? LOCKABLE_FIELDS;
    const cases = LOCKABLE_FIELDS.map(field => [field, locked.includes(field)] as const);

    it.each(cases)('%s - locked: %s', async (field, isLocked) => {
      const cycleId = await seasonIn(status);
      const before = await stored(cycleId);

      const reply = await patch(cycleId, { [field]: NEW_VALUE[field] });

      if (isLocked) {
        expect(reply.status).toBe(400);
        expect(reply.json['code']).toBe('FIELD_LOCKED_AFTER_ACTIVATION');
        expect(reply.json['details']).toMatchObject({ field });
        expect(await stored(cycleId)).toEqual(before);
      } else {
        expect(reply.status).toBe(200);
        expect(await stored(cycleId)).toMatchObject(storedShape(field));
      }
    });

    it('accepts a new name', async () => {
      const cycleId = await seasonIn(status);

      const reply = await patch(cycleId, { name: 'Renamed season' });

      expect(reply.status).toBe(200);
      expect(await stored(cycleId)).toMatchObject({ name: 'Renamed season', status });
    });

    it('accepts a new discount percent while nobody has claimed', async () => {
      const cycleId = await seasonIn(status);

      const reply = await patch(cycleId, { discountPercent: 20 });

      expect(reply.status).toBe(200);
      expect(await stored(cycleId)).toMatchObject({ discountPercent: 20, status });
    });
  });

  /** What the season stores for each field, as the admin form sends it back. */
  const CURRENT_VALUE: Readonly<Record<LockableField, unknown>> = {
    prizes: STORED_PRIZES,
    minimumBags: 25,
    seasonBagTarget: 30000,
    cycleStartDate: STORED_START.toISOString(),
    cycleEndDate: STORED_END.toISOString(),
    recipientCount: 3,
  };

  /*
   * Owner decision 2026-11-14: a locked field sent with the value it holds is
   * not a change, so it is accepted and nothing is written for it. (An
   * unchanged start date and discount percent were already accepted; those are
   * still written back.)
   */
  describe.each([CycleStatus.ACTIVE, CycleStatus.BALLOT_OPEN])(
    'a locked field sent unchanged to a season in %s',
    status => {
      const locked = EXPECTED_LOCKED[status] ?? LOCKABLE_FIELDS;

      it.each(locked)('%s is accepted and the season is left as stored', async field => {
        const cycleId = await seasonIn(status);
        const before = await stored(cycleId);

        const reply = await patch(cycleId, { [field]: CURRENT_VALUE[field] });

        expect(reply.status).toBe(200);
        expect(await stored(cycleId)).toEqual(before);
      });

      it('an unchanged locked field beside a new name: the name is written', async () => {
        const cycleId = await seasonIn(status);

        const reply = await patch(cycleId, { name: 'Renamed season', ...CURRENT_VALUE });

        expect(reply.status).toBe(200);
        expect(await stored(cycleId)).toMatchObject({
          name: 'Renamed season',
          prizes: STORED_PRIZES,
          minimumBags: 25,
          cycleStartDate: STORED_START,
        });
      });
    },
  );

  it('keeps the prize ids when the same prizes are sent back', async () => {
    const cycleId = await seasonIn(CycleStatus.ACTIVE);
    const prizeIds = [new Types.ObjectId(), new Types.ObjectId()];
    await cycles.collection.updateOne(
      { _id: new Types.ObjectId(cycleId) },
      { $set: { prizes: STORED_PRIZES.map((p, i) => ({ ...p, _id: prizeIds[i] })) } },
    );

    const reply = await patch(cycleId, { prizes: STORED_PRIZES });

    expect(reply.status).toBe(200);
    const after = (await stored(cycleId))?.['prizes'] as Array<{ _id: Types.ObjectId }>;
    expect(after.map(p => p._id.toHexString())).toEqual(prizeIds.map(id => id.toHexString()));
  });

  /** The first stored prize with `change` applied, the second as stored. */
  const firstPrize = (change: Json): unknown => [
    { ...STORED_PRIZES[0], ...change },
    STORED_PRIZES[1],
  ];

  // One row per field the comparison reads, each changed alone, so dropping
  // any one of them from the comparison turns its row red.
  it.each<[string, unknown]>([
    ['a prize value', firstPrize({ value: '2100 DT' })],
    ['a prize name', firstPrize({ name: 'Electric Bike' })],
    ['a prize description', firstPrize({ description: 'A faster scooter' })],
    ['a prize category', firstPrize({ category: PrizeCategory.PHONE })],
    ['a prize image', firstPrize({ imageUrl: ownStorageUrl() })],
    ['a prize translation', firstPrize({ nameI18n: { fr: 'Trottinette' } })],
    ['a prize translation in Arabic', firstPrize({ nameI18n: { ar: 'سكوتر كهربائي' } })],
    ['a prize description translation', firstPrize({ descriptionI18n: { ar: 'سكوتر' } })],
    ['the prize order', [STORED_PRIZES[1], STORED_PRIZES[0]]],
    ['the start by one second', new Date(STORED_START.getTime() + 1000).toISOString()],
  ])('still refuses %s changed on a running season', async (what, value) => {
    const cycleId = await seasonIn(CycleStatus.ACTIVE);
    const before = await stored(cycleId);
    const field = what.startsWith('the start') ? 'cycleStartDate' : 'prizes';

    const reply = await patch(cycleId, { [field]: value });

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('FIELD_LOCKED_AFTER_ACTIVATION');
    expect(await stored(cycleId)).toEqual(before);
  });

  // The form clears an optional text by sending '': for a prize that has none
  // stored, that is the same prize, not a change.
  it('accepts blank optional prize texts for a prize that has none, and writes nothing', async () => {
    const cycleId = await seasonIn(CycleStatus.ACTIVE);
    const before = await stored(cycleId);

    const reply = await patch(cycleId, {
      prizes: firstPrize({ imageUrl: '', nameI18n: { fr: '', ar: '' } }),
    });

    expect(reply.status).toBe(200);
    expect(await stored(cycleId)).toEqual(before);
  });

  it('refuses the whole request when a locked field rides along with an allowed one', async () => {
    const cycleId = await seasonIn(CycleStatus.ACTIVE);
    const before = await stored(cycleId);

    const reply = await patch(cycleId, {
      name: 'Renamed season',
      discountPercent: 20,
      minimumBags: NEW_VALUE.minimumBags,
    });

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('FIELD_LOCKED_AFTER_ACTIVATION');
    expect(reply.json['details']).toMatchObject({ field: 'minimumBags' });
    expect(await stored(cycleId)).toEqual(before);
  });

  it.each([
    ['fr', /la saison a commencé/],
    ['ar', /بدأ الموسم/],
  ])('says the season has started, in %s', async (lang, startedPattern) => {
    const cycleId = await seasonIn(CycleStatus.ACTIVE);

    const reply = await patch(cycleId, { prizes: NEW_VALUE.prizes }, lang);

    expect(reply.status).toBe(400);
    expect(reply.json['code']).toBe('FIELD_LOCKED_AFTER_ACTIVATION');
    expect(String(reply.json['message'])).toMatch(startedPattern);
    expect(String(reply.json['message'])).not.toMatch(/season has started/);
  });

  /**
   * The locks are checked against the status the service read; the write must
   * only land if the season is still in that status. Each test runs `race`
   * against the database between that read and the write, by letting it go
   * first inside the service's next `findOneAndUpdate`.
   */
  describe('a change that lands between the read and the write', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    function raceBeforeWrite(race: () => Promise<unknown>): void {
      const original = cycles.findOneAndUpdate.bind(cycles);
      jest.spyOn(cycles, 'findOneAndUpdate').mockImplementationOnce((async (...args: unknown[]) => {
        await race();
        const result: unknown = await (original as (...a: unknown[]) => Promise<unknown>)(...args);
        return result;
      }) as never);
    }

    it('refuses an edit the new status locks, in the caller language, and stores nothing', async () => {
      const cycleId = await seasonIn(CycleStatus.ACTIVE);
      raceBeforeWrite(async () => {
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          { $set: { status: CycleStatus.BALLOT_OPEN } },
        );
      });

      // cycleEndDate is open while ACTIVE and locked once the ballot opens.
      const reply = await patch(cycleId, { cycleEndDate: NEW_VALUE.cycleEndDate }, 'fr');

      expect(reply.status).toBe(409);
      expect(reply.json['code']).toBe('VOTING_CYCLE_CHANGED');
      expect(String(reply.json['message'])).toMatch(/a changé/);
      expect(await stored(cycleId)).toMatchObject({
        status: CycleStatus.BALLOT_OPEN,
        cycleEndDate: STORED_END,
      });
    });

    it('still applies the edit when the change left the status alone', async () => {
      const cycleId = await seasonIn(CycleStatus.ACTIVE);
      raceBeforeWrite(async () => {
        await cycles.collection.updateOne(
          { _id: new Types.ObjectId(cycleId) },
          { $inc: { seasonBagProgress: 5 } },
        );
      });

      const reply = await patch(cycleId, { cycleEndDate: NEW_VALUE.cycleEndDate });

      expect(reply.status).toBe(200);
      expect(await stored(cycleId)).toMatchObject({
        status: CycleStatus.ACTIVE,
        cycleEndDate: new Date(NEW_VALUE.cycleEndDate as string),
        seasonBagProgress: 5,
      });
    });

    it('answers not found when the season was deleted meanwhile, while other seasons remain', async () => {
      // Another season stays: "not found" is about this one, not any season.
      await seasonIn(CycleStatus.COMPLETED);
      const cycleId = await seasonIn(CycleStatus.DRAFT);
      raceBeforeWrite(async () => {
        await cycles.collection.deleteOne({ _id: new Types.ObjectId(cycleId) });
      });

      const reply = await patch(cycleId, { name: 'Renamed season' });

      expect(reply.status).toBe(404);
      expect(reply.json['code']).toBe('VOTING_CYCLE_NOT_FOUND');
      expect(await stored(cycleId)).toBeNull();
    });
  });

  // ── season dates: one half-year, not one already over, after the one before ──

  describe('season dates', () => {
    async function create(body: Json, lang?: string): Promise<Reply> {
      const res = await fetch(`${base}/voting/admin/cycles`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-id': ADMIN_ID,
          'x-user-role': UserRole.ADMIN,
          ...(lang ? { 'Accept-Language': lang } : {}),
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, json: (text ? JSON.parse(text) : {}) as Json };
    }

    /** What the admin form sends for the season over [start, end). */
    const seasonOver = (start: Date, end: Date): Json => ({
      name: 'Next season',
      cycleStartDate: start.toISOString(),
      cycleEndDate: end.toISOString(),
      seasonBagTarget: 30000,
      minimumBags: 25,
      recipientCount: 3,
      prizes: STORED_PRIZES,
    });
    /** What the admin form sends for the half-year `n` after the current one. */
    const halfYearBody = (n: number): Json => seasonOver(halfYear(n).start, halfYear(n).end);

    /** A stored season over [start, end), in `status`. */
    async function storedSeason(
      status: string,
      start: Date,
      end: Date,
      over: Json = {},
    ): Promise<string> {
      const cycleId = await seasonIn(status);
      await cycles.collection.updateOne(
        { _id: new Types.ObjectId(cycleId) },
        { $set: { cycleStartDate: start, cycleEndDate: end, ...over } },
      );
      return cycleId;
    }
    const days = (at: Date, n: number): Date => new Date(at.getTime() + n * DAY_MS);

    // Owner, 2026-10-26: a season created without a bag bar stores 18; one
    // the admin sets is kept as sent.
    it.each([
      ['left out', undefined, 18],
      ['set by the admin', 5, 5],
    ])('stores the bag bar of a new season %s', async (_label, sent, stored) => {
      const { minimumBags: _default, ...body } = halfYearBody(1);
      const reply = await create(sent === undefined ? body : { ...body, minimumBags: sent });

      expect(reply.status).toBe(201);
      const season = await cycles.findOne({}).lean();
      expect(season?.['minimumBags']).toBe(stored);
    });

    it.each([0, 2.5])('refuses a bag bar of %s', async minimumBags => {
      const reply = await create({ ...halfYearBody(1), minimumBags });

      expect(reply.status).toBe(400);
      expect(await cycles.countDocuments({})).toBe(0);
    });

    it('accepts the current half-year, though it has started', async () => {
      const reply = await create(halfYearBody(0));

      expect(reply.status).toBe(201);
    });

    it.each([
      ['en', /over/],
      ['fr', /terminé/],
      ['ar', /[؀-ۿ]/u],
    ])('refuses a half-year already over, in %s, and stores nothing', async (lang, pattern) => {
      const reply = await create(halfYearBody(-1), lang);

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VOTING_SEASON_STARTS_IN_PAST');
      expect(String(reply.json['message'])).toMatch(pattern);
      expect(await cycles.countDocuments({})).toBe(0);
    });

    it.each([CycleStatus.DRAFT, CycleStatus.ACTIVE, CycleStatus.BALLOT_OPEN])(
      'refuses a half-year a %s season already holds, and stores nothing',
      async status => {
        await storedSeason(status, halfYear(0).start, halfYear(0).end);

        const reply = await create(halfYearBody(0), 'fr');

        expect(reply.status).toBe(400);
        expect(reply.json['code']).toBe('VOTING_SEASON_OVERLAPS');
        expect(String(reply.json['message'])).toMatch(/saison/);
        expect(await cycles.countDocuments({})).toBe(1);
      },
    );

    it('accepts the half-year that starts when the one before ends', async () => {
      await storedSeason(CycleStatus.ACTIVE, halfYear(0).start, halfYear(0).end);

      expect((await create(halfYearBody(1))).status).toBe(201);
    });

    it('accepts the current half-year after a season that closed before it began', async () => {
      // Stored before half-years, it ran into this one, and its goal closed it
      // the day before this half-year began.
      await storedSeason(CycleStatus.COMPLETED, halfYear(-1).start, halfYear(0).end, {
        standingsFrozenAt: days(halfYear(0).start, -1),
      });

      expect((await create(halfYearBody(0))).status).toBe(201);
    });

    it('refuses moving a draft into a half-year already over, and keeps its dates', async () => {
      // A draft stored before half-years, a few days into the half-year before.
      const before = halfYear(-1);
      const cycleId = await storedSeason(CycleStatus.DRAFT, days(before.start, 5), before.end);
      const stored0 = await stored(cycleId);

      const reply = await patch(cycleId, { cycleStartDate: before.start.toISOString() });

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VOTING_SEASON_STARTS_IN_PAST');
      expect(await stored(cycleId)).toEqual(stored0);
    });

    it('refuses an end date that runs into the next season, and keeps the dates', async () => {
      // Both stored before half-years: the running one ends early, the draft
      // starts before the current half-year ends.
      const running = await storedSeason(
        CycleStatus.ACTIVE,
        halfYear(0).start,
        days(halfYear(0).end, -20),
      );
      await storedSeason(CycleStatus.DRAFT, days(halfYear(0).end, -20), halfYear(1).end);
      const before = await stored(running);

      const reply = await patch(running, { cycleEndDate: halfYear(0).end.toISOString() });

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VOTING_SEASON_OVERLAPS');
      expect(await stored(running)).toEqual(before);
    });

    it('still lets the admin rename a draft whose start has passed, and move its end', async () => {
      const cycleId = await storedSeason(CycleStatus.DRAFT, halfYear(0).start, halfYear(1).end);

      expect((await patch(cycleId, { name: 'Renamed' })).status).toBe(200);
      expect((await patch(cycleId, { cycleEndDate: halfYear(0).end.toISOString() })).status).toBe(
        200,
      );
    });

    it('accepts the start date of a draft in a half-year already over, sent again unchanged', async () => {
      const start = halfYear(-1).start;
      const cycleId = await storedSeason(CycleStatus.DRAFT, start, halfYear(0).end);

      const reply = await patch(cycleId, { name: 'Renamed', cycleStartDate: start.toISOString() });

      expect(reply.status).toBe(200);
      expect(await stored(cycleId)).toMatchObject({ name: 'Renamed', cycleStartDate: start });
    });

    // ── L9: a season ends after it starts ──────────────────────────────────

    it.each([
      ['en', 'on its start day', 0, /after/],
      ['fr', 'before its start', -1, /après/],
      ['ar', 'before its start', -1, /[؀-ۿ]/u],
    ])(
      'refuses, in %s, a season that ends %s, and stores nothing',
      async (lang, _label, endShift, pattern) => {
        const start = halfYear(1).start;
        const reply = await create(seasonOver(start, days(start, endShift)), lang);

        expect(reply.status).toBe(400);
        expect(reply.json['code']).toBe('VOTING_SEASON_ENDS_BEFORE_START');
        expect(String(reply.json['message'])).toMatch(pattern);
        expect(await cycles.countDocuments({})).toBe(0);
      },
    );

    it('refuses moving the end of a running season before its start, and keeps the dates', async () => {
      const running = await storedSeason(CycleStatus.ACTIVE, halfYear(1).start, halfYear(1).end);
      const before = await stored(running);

      const reply = await patch(running, { cycleEndDate: halfYear(0).start.toISOString() });

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VOTING_SEASON_ENDS_BEFORE_START');
      expect(await stored(running)).toEqual(before);
    });

    it('refuses moving the start of a draft past its end, and keeps the dates', async () => {
      const draft = await storedSeason(CycleStatus.DRAFT, halfYear(1).start, halfYear(1).end);
      const before = await stored(draft);

      const reply = await patch(draft, { cycleStartDate: halfYear(3).start.toISOString() });

      expect(reply.status).toBe(400);
      expect(reply.json['code']).toBe('VOTING_SEASON_ENDS_BEFORE_START');
      expect(await stored(draft)).toEqual(before);
    });

    // ── L10: two writes of season dates at once ────────────────────────────

    describe('two date writes at once', () => {
      afterEach(() => {
        jest.restoreAllMocks();
      });

      /** Holds `model.findOneAndUpdate` calls for a while: after the date check, before the write. */
      function slowWrite(model: Model<Json>): void {
        const original = model.findOneAndUpdate.bind(model);
        jest.spyOn(model, 'findOneAndUpdate').mockImplementation((async (...args: unknown[]) => {
          await new Promise<void>(resolve => setTimeout(resolve, 300));
          const written: unknown = await (original as (...a: unknown[]) => Promise<unknown>)(
            ...args,
          );
          return written;
        }) as never);
      }

      it('stores one of two seasons created at once for the same half-year; the other is refused', async () => {
        slowWrite(counters);

        const replies = await Promise.all([create(halfYearBody(1)), create(halfYearBody(1))]);

        expect(replies.map(r => r.status).sort()).toEqual([201, 400]);
        expect(replies.find(r => r.status === 400)?.json['code']).toBe('VOTING_SEASON_OVERLAPS');
        expect(await cycles.countDocuments({})).toBe(1);
      });

      it('never stores a new season over a draft whose dates move into it at the same time', async () => {
        const draft = await storedSeason(CycleStatus.DRAFT, halfYear(2).start, halfYear(2).end);
        slowWrite(cycles);
        slowWrite(counters);

        const replies = await Promise.all([
          patch(draft, {
            cycleStartDate: halfYear(1).start.toISOString(),
            cycleEndDate: halfYear(1).end.toISOString(),
          }),
          create(halfYearBody(1)),
        ]);

        // Whichever writes first wins; the other is checked against it.
        const refused = replies.filter(r => r.status === 400);
        expect(refused.map(r => r.json['code'])).toEqual(['VOTING_SEASON_OVERLAPS']);
        expect(replies.filter(r => r.status === 200 || r.status === 201)).toHaveLength(1);
        const seasons = await cycles
          .find({})
          .sort({ cycleStartDate: 1 })
          .lean<{ cycleStartDate: Date; cycleEndDate: Date }[]>();
        for (let i = 1; i < seasons.length; i += 1) {
          const prev = seasons[i - 1] as { cycleEndDate: Date };
          expect(
            (seasons[i] as { cycleStartDate: Date }).cycleStartDate.getTime(),
          ).toBeGreaterThanOrEqual(prev.cycleEndDate.getTime());
        }
      });
    });
  });
});
