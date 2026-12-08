/**
 * The Heroes Wall - against a real MongoDB replica set and a real Redis, over HTTP.
 *
 * `GET /heroes` is a public page about people, so the two things that matter
 * most are who appears (only people who chose to, and only while their
 * account is a live consumer account) and what a visitor learns about them
 * (seven keys, never an id or contact detail). `PATCH /loyalty/hero-wall` is
 * the consent that controls it, and its removal path must take effect on the
 * next request, which is why the cache here is a real Redis: an in-memory
 * stand-in could not show a stale shared entry surviving an opt-out.
 *
 * Real: the global ValidationPipe, LoyaltyController, HeroWallController,
 * HeroWallService, LoyaltyService (GET /loyalty/account), CacheService on
 * Redis, JwtStrategy, JwtAuthGuard, RolesGuard, UsersService, TokenService,
 * SessionRevocationService and the loyalty AdminUserEventsListener. Stubbed:
 * side channels only (SMS, events, password history, donations, leaderboard
 * cache and notifications, gamification and prize claims, none of which the
 * routes under test call).
 *
 * Needs REDIS_HOST / REDIS_PORT / REDIS_PASSWORD (the local docker Redis, or
 * CI's redis service), as access-token-revocation.integration.spec.ts does.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   MONGO_TEST_URI="..." REDIS_PASSWORD="..." pnpm --filter @foodwaste/backend test:db
 */

import { randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

import { FULFILLED_ORDER_STATUSES, OrderStatus, UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { Connection, Model, Types } from 'mongoose';

import { assertResponseContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { LINE_WITHOUT_IMPACT } from '../../analytics/utils/order-line-impact.pipeline';
import { RefreshToken, RefreshTokenSchema } from '../../auth/schemas/refresh-token.schema';
import { PasswordHistoryService } from '../../auth/services/password-history.service';
import { PasswordPolicyService } from '../../auth/services/password-policy.service';
import { SessionRevocationService } from '../../auth/services/session-revocation.service';
import { TokenService } from '../../auth/services/token.service';
import { JwtStrategy } from '../../auth/strategies/jwt.strategie';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CacheService } from '../../common/services/cache.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { DonationsService } from '../../donations/donations.service';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { Order, OrderSchema } from '../../orders/schemas/order.schema';
import { RedisService } from '../../redis/redis.service';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { HERO_WALL_CACHE_KEY, HERO_WALL_MAX_HEROES } from '../constants/hero-wall.constants';
import { HeroWallController } from '../hero-wall.controller';
import { AdminUserEventsListener } from '../listeners/admin-user-events.listener';
import { LoyaltyController } from '../loyalty.controller';
import { LoyaltyService } from '../loyalty.service';
import {
  LoyaltyAccount,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import { GamificationService } from '../services/gamification.service';
import { HeroWallService, type HeroWall, type PublicHero } from '../services/hero-wall.service';
import { LeaderboardNotificationService } from '../services/leaderboard-notification.service';
import { PrizeClaimService } from '../services/prize-claim.service';
import { SeasonProgressService } from '../../voting/services/season-progress.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `hero_wall_it_${process.pid}_${Date.now()}`;

/** The whole public contract of one hero. Anything else is a leak. */
const PUBLIC_HERO_KEYS = [
  'bagsSaved',
  'carbonAvoidedKg',
  'city',
  'displayName',
  'heroSince',
  'photoUrl',
  'rank',
];

/**
 * Stub for a collaborator outside the routes under test: every method is a
 * no-op mock. Never looks like a promise or a lifecycle hook to Nest.
 */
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

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  body: Json;
}

interface HeroSeed {
  /** `undefined` stores no `firstName` field at all. */
  firstName?: unknown;
  lastName?: unknown;
  role?: UserRole;
  status?: UserStatus;
  deletedAt?: Date;
  profileImage?: unknown;
  avatar?: unknown;
  bags?: number;
  isActive?: boolean;
  /** The stored consent, verbatim. `null` stores no `heroWall` field at all. */
  heroWall?: Json | null;
  loyaltyId?: Types.ObjectId;
}

interface Seeded {
  userId: Types.ObjectId;
  email: string;
}

const OPTED_IN_AT = new Date('2026-03-04T22:30:00.000Z');

describe('Heroes Wall - consent and the public wall', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let loyaltyModel: Model<LoyaltyAccountDocument>;
  let tokenService: TokenService;
  let redisService: RedisService;
  let listener: AdminUserEventsListener;

  let seq = 0;
  const nextEmail = (): string => `hero-it-${process.pid}-${++seq}@example.test`;

  const users = () => connection.collection('users');
  const accounts = () => connection.collection('loyaltyaccounts');
  const orders = () => connection.collection('orders');
  const establishments = () => connection.collection('establishments');

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    accessToken?: string,
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Json) : {};
    return { status: res.status, body: parsed };
  };

  const getWall = async (): Promise<HeroWall> => {
    const reply = await call('GET', '/heroes');
    expect(reply.status).toBe(200);
    const wall = reply.body['data'] as HeroWall;
    return wall;
  };

  const namesOn = (wall: HeroWall): string[] => wall.heroes.map(hero => hero.displayName);

  /**
   * A name field as stored: the default when the seed does not mention it, no
   * field at all when the seed sets it to `undefined`, otherwise verbatim.
   */
  const nameField = (seed: HeroSeed, key: 'firstName' | 'lastName', fallback: string): Json => {
    if (!(key in seed)) {
      return { [key]: fallback };
    }
    return seed[key] === undefined ? {} : { [key]: seed[key] };
  };

  /** A user and their loyalty account, written raw: no schema defaults are applied. */
  const userDoc = (seed: HeroSeed, userId: Types.ObjectId, email: string): Json => ({
    _id: userId,
    email,
    role: seed.role ?? UserRole.CONSUMER,
    status: seed.status ?? UserStatus.ACTIVE,
    tokenRevocationVersion: 0,
    ...nameField(seed, 'firstName', 'Hero'),
    ...nameField(seed, 'lastName', 'Tester'),
    ...(seed.deletedAt ? { deletedAt: seed.deletedAt } : {}),
    ...('profileImage' in seed ? { profileImage: seed.profileImage } : {}),
    ...('avatar' in seed ? { avatar: seed.avatar } : {}),
  });

  const accountDoc = (seed: HeroSeed, userId: Types.ObjectId): Json => ({
    _id: seed.loyaltyId ?? new Types.ObjectId(),
    userId,
    totalPoints: 0,
    availablePoints: 0,
    lifetimePointsEarned: 0,
    totalOrdersCount: 0,
    totalBagsSaved: seed.bags ?? 3,
    totalAmountSpent: 0,
    currentTier: 'Bronze',
    isActive: seed.isActive ?? true,
    ...(seed.heroWall === null
      ? {}
      : {
          heroWall: seed.heroWall ?? {
            optedIn: true,
            showPhoto: false,
            optedInAt: OPTED_IN_AT,
            updatedAt: OPTED_IN_AT,
          },
        }),
  });

  const seedHero = async (seed: HeroSeed = {}): Promise<Seeded> => {
    const userId = new Types.ObjectId();
    const email = nextEmail();
    await users().insertOne(userDoc(seed, userId, email));
    await accounts().insertOne(accountDoc(seed, userId));
    return { userId, email };
  };

  /** A token for a seeded account, minted the way sign-in mints one. */
  const tokenFor = async (seeded: Seeded, role: UserRole = UserRole.CONSUMER): Promise<string> => {
    const pair = await tokenService.generateTokenPair(String(seeded.userId), seeded.email, role);
    return pair.accessToken;
  };

  const storedConsent = async (userId: Types.ObjectId): Promise<Json | undefined> => {
    const doc = await accounts().findOne({ userId });
    return doc?.['heroWall'] as Json | undefined;
  };

  const aShop = async (city: string | null): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await establishments().insertOne({ _id: id, address: city === null ? {} : { city } });
    return id;
  };

  const anOrder = (
    customerId: Types.ObjectId,
    establishmentId: Types.ObjectId,
    status: OrderStatus = OrderStatus.PICKED_UP,
    impact?: Json,
  ): Json => ({
    _id: new Types.ObjectId(),
    // Both unique in the schema; the indexes exist here because the model is registered.
    orderNumber: `HW-${process.pid}-${++seq}`,
    pickupDetails: { qrCode: `HW-QR-${process.pid}-${seq}` },
    customerId,
    establishmentId,
    status,
    items: [{ offerId: new Types.ObjectId(), quantity: 1, ...(impact ? { impact } : {}) }],
  });

  /**
   * A hero's orders for the CO2 figures: one line of a stated 3 kg (7.5 kg of
   * CO2e), one with no stored impact (`LINE_WITHOUT_IMPACT`, 0.4 kg: 1 kg of
   * CO2e), and what must not count: a cancelled order, a deleted one, and
   * someone else's.
   */
  const seedImpactOrders = async (customerId: Types.ObjectId): Promise<void> => {
    const shop = await aShop('Tunis');
    const stated = { ...LINE_WITHOUT_IMPACT, kgPerUnit: 3, multiplier: 1 };
    await orders().insertMany([
      anOrder(customerId, shop, OrderStatus.PICKED_UP, stated),
      anOrder(customerId, shop, OrderStatus.DELIVERED),
      anOrder(customerId, shop, OrderStatus.CANCELLED, stated),
      { ...anOrder(customerId, shop, OrderStatus.PICKED_UP, stated), isDeleted: true },
      anOrder(new Types.ObjectId(), shop, OrderStatus.PICKED_UP, stated),
    ]);
  };

  beforeAll(async () => {
    const config = {
      NODE_ENV: 'test',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      JWT_EXPIRES_IN: '15m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: '365d',
      REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
      REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
      REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
        MongooseModule.forRoot(MONGO_URI, { dbName: DB_NAME }),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: RefreshToken.name, schema: RefreshTokenSchema },
          { name: LoyaltyAccount.name, schema: LoyaltyAccountSchema },
          { name: Order.name, schema: OrderSchema },
          { name: Establishment.name, schema: EstablishmentSchema },
        ]),
        PassportModule,
        JwtModule.register({ secret: config.JWT_SECRET }),
      ],
      controllers: [LoyaltyController, HeroWallController],
      providers: [
        HeroWallService,
        LoyaltyService,
        AdminUserEventsListener,
        // Real, on a real Redis: the shared wall entry under test.
        CacheService,
        RedisService,
        JwtStrategy,
        UsersService,
        TokenService,
        SessionRevocationService,
        PasswordPolicyService,
        PhoneNumberService,
        RegexSecurityUtil,
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: EventBusService, useValue: sideChannel() },
        { provide: DonationsService, useValue: sideChannel() },
        { provide: LeaderboardCacheService, useValue: sideChannel() },
        { provide: LeaderboardNotificationService, useValue: sideChannel() },
        { provide: GamificationService, useValue: sideChannel() },
        { provide: PrizeClaimService, useValue: sideChannel() },
        { provide: SeasonProgressService, useValue: sideChannel() },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(createAppValidationPipe());
    // The production envelope, which the contract check holds GET /loyalty/account to.
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    connection = moduleRef.get<Connection>(getConnectionToken());
    loyaltyModel = moduleRef.get<Model<LoyaltyAccountDocument>>(getModelToken(LoyaltyAccount.name));
    tokenService = moduleRef.get(TokenService);
    redisService = moduleRef.get(RedisService);
    listener = moduleRef.get(AdminUserEventsListener);

    // The schema's indexes, built on a real server: the partial wall index
    // must be one MongoDB accepts.
    await loyaltyModel.syncIndexes();
    // The order indexes too, before any seed, so a unique index cannot start
    // rejecting rows half way through the run.
    await moduleRef.get<Model<unknown>>(getModelToken(Order.name)).init();

    // CacheService fails silent, so without Redis every "cache deleted" test
    // below would pass for the wrong reason. Fail instead.
    expect(redisService.isConnected()).toBe(true);
  });

  beforeEach(async () => {
    await Promise.all([
      users().deleteMany({}),
      accounts().deleteMany({}),
      orders().deleteMany({}),
      establishments().deleteMany({}),
    ]);
    const redis = await redisService.getClient();
    await redis.del(HERO_WALL_CACHE_KEY);
  });

  afterAll(async () => {
    if (redisService?.isConnected()) {
      const redis = await redisService.getClient();
      await redis.del(HERO_WALL_CACHE_KEY);
    }
    await connection?.dropDatabase();
    await app?.close();
  });

  // ─── Defaults ──────────────────────────────────────────────────────────────

  describe('an account that never answered', () => {
    it('is off: GET /loyalty/account reports heroWall off and the wall leaves it out', async () => {
      const seeded = await seedHero({ heroWall: null });
      // Absent in storage: what follows is hydration, not a stored value.
      expect(await storedConsent(seeded.userId)).toBeUndefined();

      const reply = await call('GET', '/loyalty/account', undefined, await tokenFor(seeded));
      expect(reply.status).toBe(200);
      const account = reply.body['data'] as Json;
      expect(account['heroWall']).toEqual({
        optedIn: false,
        showPhoto: false,
        optedInAt: null,
        updatedAt: null,
      });

      const wall = await getWall();
      expect(wall).toEqual({ heroes: [], total: 0 });
    });

    it('GET /loyalty/account carries the impact of their own fulfilled orders, from the stored lines', async () => {
      const seeded = await seedHero({ heroWall: null, bags: 4 });
      await seedImpactOrders(seeded.userId);

      const reply = await call('GET', '/loyalty/account', undefined, await tokenFor(seeded));

      expect(reply.status).toBe(200);
      assertResponseContract({ method: 'GET', path: '/loyalty/account', ...reply });
      const account = reply.body['data'] as Json;
      // 3 + 0.4 kg of food: 8.5 kg of CO2e, 646 L of water (190 L/kg).
      expect(account['impact']).toEqual({ foodKg: 3.4, co2Kg: 8.5, waterLitres: 646 });
      expect(account['totalBagsSaved']).toBe(4);
    });

    it('GET /loyalty/account reads zero impact for an account with no fulfilled order', async () => {
      const seeded = await seedHero({ heroWall: null, bags: 0 });

      const reply = await call('GET', '/loyalty/account', undefined, await tokenFor(seeded));
      assertResponseContract({ method: 'GET', path: '/loyalty/account', ...reply });

      expect((reply.body['data'] as Json)['impact']).toEqual({
        foodKg: 0,
        co2Kg: 0,
        waterLitres: 0,
      });
    });

    it('stored as explicitly off is left out too', async () => {
      await seedHero({
        heroWall: { optedIn: false, showPhoto: false, optedInAt: null, updatedAt: OPTED_IN_AT },
      });
      const wall = await getWall();
      expect(wall.total).toBe(0);
    });

    it('off is off, even with a date and a photo flag left behind', async () => {
      // Not a state the consent endpoint writes; the switch alone must decide.
      await seedHero({
        heroWall: { optedIn: false, showPhoto: true, optedInAt: OPTED_IN_AT, updatedAt: null },
      });
      const wall = await getWall();
      expect(wall).toEqual({ heroes: [], total: 0 });
    });
  });

  // ─── What a visitor sees ───────────────────────────────────────────────────

  describe('a hero on the wall', () => {
    it('carries exactly the seven public keys, and nothing that identifies the account', async () => {
      const seeded = await seedHero({
        firstName: 'Yassine',
        lastName: 'Bouazizi',
        bags: 4,
        profileImage: 'https://cdn.example.test/yassine.jpg',
      });

      const reply = await call('GET', '/heroes');
      expect(reply.status).toBe(200);
      const wall = reply.body['data'] as HeroWall;

      expect(wall.total).toBe(1);
      expect(wall.heroes).toHaveLength(1);
      const [hero] = wall.heroes as [PublicHero];
      expect(Object.keys(hero).sort()).toEqual(PUBLIC_HERO_KEYS);
      expect(hero).toEqual({
        rank: 1,
        displayName: 'Yassine B.',
        photoUrl: null,
        city: null,
        bagsSaved: 4,
        // No orders seeded here: the CO2 comes from orders (see "CO2" below).
        carbonAvoidedKg: 0,
        // 22:30 UTC on the 4th: the UTC date, whatever the server's zone.
        heroSince: '2026-03-04',
      });

      const raw = JSON.stringify(reply.body);
      expect(raw).not.toContain(String(seeded.userId));
      expect(raw).not.toContain(seeded.email);
      expect(raw).not.toContain('Bouazizi');
      expect(Object.keys(wall).sort()).toEqual(['heroes', 'total']);
    });

    it("counts CO2 from the stored lines of the hero's own fulfilled orders, not bags x an average bag", async () => {
      const seeded = await seedHero({ firstName: 'Amira', lastName: 'Ben Salah', bags: 4 });
      await seedImpactOrders(seeded.userId);

      const [hero] = (await getWall()).heroes as [PublicHero];

      // 7.5 + 1 kg of CO2e; 4 average bags would read 10.
      expect(hero.carbonAvoidedKg).toBe(8.5);
      expect(hero.bagsSaved).toBe(4);
    });

    it('shows no photo without photo consent, even when the profile has one', async () => {
      await seedHero({
        profileImage: 'https://cdn.example.test/a.jpg',
        avatar: 'https://cdn.example.test/b.jpg',
        heroWall: { optedIn: true, showPhoto: false, optedInAt: OPTED_IN_AT, updatedAt: null },
      });
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.photoUrl).toBeNull();
    });

    const withPhoto = { optedIn: true, showPhoto: true, optedInAt: OPTED_IN_AT, updatedAt: null };

    it('prefers profileImage over avatar', async () => {
      await seedHero({
        profileImage: 'https://cdn.example.test/profile.jpg',
        avatar: 'https://cdn.example.test/avatar.jpg',
        heroWall: withPhoto,
      });
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.photoUrl).toBe('https://cdn.example.test/profile.jpg');
    });

    it.each([null, '', '   '])(
      'falls back to avatar when profileImage is %j',
      async profileImage => {
        await seedHero({
          profileImage,
          avatar: 'https://cdn.example.test/avatar.jpg',
          heroWall: withPhoto,
        });
        const [hero] = (await getWall()).heroes as [PublicHero];
        expect(hero.photoUrl).toBe('https://cdn.example.test/avatar.jpg');
      },
    );

    it('has no photo when neither field is set', async () => {
      await seedHero({ heroWall: withPhoto });
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.photoUrl).toBeNull();
    });

    it.each([
      'http://cdn.example.test/a.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '//cdn.example.test/a.jpg',
      'not a url',
      'ftp://cdn.example.test/a.jpg',
    ])('drops a photo that is not https: %s', async url => {
      await seedHero({ profileImage: url, heroWall: withPhoto });
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.photoUrl).toBeNull();
    });

    it('falls back to an https avatar when profileImage is not https', async () => {
      await seedHero({
        profileImage: 'http://cdn.example.test/a.jpg',
        avatar: 'https://cdn.example.test/b.jpg',
        heroWall: withPhoto,
      });
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.photoUrl).toBe('https://cdn.example.test/b.jpg');
    });

    it.each([
      ['no last name (field absent)', 'Amira', undefined, 'Amira'],
      ['an empty last name', 'Amira', '', 'Amira'],
      ['a whitespace-only last name', 'Amira', '   ', 'Amira'],
      ['a lower-case last name', 'Amira', 'ben salah', 'Amira B.'],
      ['whitespace around both names', '  Amira  ', '  ben  ', 'Amira B.'],
      ['an Arabic last name', 'Amira', 'بن علي', 'Amira ب.'],
      ['Arabic first and last names', 'ياسين', 'بوعزيزي', 'ياسين ب.'],
      ['a last name starting with an astral code point', 'Amira', '𝒜lami', 'Amira 𝒜.'],
      ['a decomposed accented last name', 'Amira', 'Élise', 'Amira É.'],
      ['a whole name typed into the first-name field', 'Amira Ben Salah', '', 'Amira'],
      ['a compound first name', 'Mohamed Amine', 'Trabelsi', 'Mohamed T.'],
      ['a last name starting with punctuation', 'Amira', '-Ben Salah', 'Amira B.'],
      ['a last name with no letter in it', 'Amira', '(42)', 'Amira'],
    ])('displayName with %s', async (_case, firstName, lastName, expected) => {
      await seedHero({ firstName, lastName });
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.displayName).toBe(expected);
    });

    it('lists two people with the same display name as two heroes', async () => {
      await seedHero({ firstName: 'Sami', lastName: 'Ben', bags: 3 });
      await seedHero({ firstName: 'Sami', lastName: 'Bakir', bags: 2 });
      const wall = await getWall();
      expect(namesOn(wall)).toEqual(['Sami B.', 'Sami B.']);
      expect(wall.heroes.map(hero => hero.rank)).toEqual([1, 2]);
    });
  });

  // ─── Who appears ───────────────────────────────────────────────────────────

  describe('eligibility', () => {
    /** One hero who qualifies, so an exclusion cannot pass on an empty wall. */
    const control = async (): Promise<void> => {
      await seedHero({ firstName: 'Control', lastName: '', bags: 1 });
    };

    it.each([
      UserStatus.SUSPENDED,
      UserStatus.BLOCKED,
      UserStatus.DELETED,
      UserStatus.ANONYMIZED,
      UserStatus.PENDING,
    ])('leaves out a %s account, consent untouched', async status => {
      await control();
      const seeded = await seedHero({ firstName: 'Hidden', status });
      const wall = await getWall();
      expect(namesOn(wall)).toEqual(['Control']);
      expect(wall.total).toBe(1);
      expect((await storedConsent(seeded.userId))?.['optedIn']).toBe(true);
    });

    it('leaves out a soft-deleted account even if its status still reads active', async () => {
      await control();
      await seedHero({ firstName: 'Hidden', deletedAt: new Date() });
      expect(namesOn(await getWall())).toEqual(['Control']);
    });

    it.each(Object.values(UserRole).filter(role => role !== UserRole.CONSUMER))(
      'leaves out a %s',
      async role => {
        await control();
        await seedHero({ firstName: 'Hidden', role });
        expect(namesOn(await getWall())).toEqual(['Control']);
      },
    );

    it('leaves out an account with no bags saved, and keeps one with exactly one', async () => {
      await seedHero({ firstName: 'Zero', lastName: '', bags: 0 });
      await seedHero({ firstName: 'One', lastName: '', bags: 1 });
      const wall = await getWall();
      expect(namesOn(wall)).toEqual(['One']);
      expect(wall.total).toBe(1);
    });

    it('leaves out an inactive loyalty account', async () => {
      await control();
      await seedHero({ firstName: 'Hidden', isActive: false });
      expect(namesOn(await getWall())).toEqual(['Control']);
    });

    it.each([
      ['absent', undefined],
      ['null', null],
      ['empty', ''],
      ['spaces', '   '],
      ['tabs and newlines', '\t\n '],
      ['not a string', 42],
    ])('leaves out an account whose first name is %s', async (_case, firstName) => {
      await control();
      await seedHero({ firstName, lastName: 'Hidden' });
      const wall = await getWall();
      expect(namesOn(wall)).toEqual(['Control']);
      expect(wall.total).toBe(1);
    });

    it.each([
      ['an email address', 'amira@example.com'],
      ['a phone number', '+216 20 123 456'],
      ['a name with a digit', 'Amira2'],
    ])('leaves out an account whose first-name field holds %s', async (_case, firstName) => {
      await control();
      await seedHero({ firstName, lastName: 'Hidden' });
      const wall = await getWall();
      expect(namesOn(wall)).toEqual(['Control']);
      expect(wall.total).toBe(1);
    });

    it('leaves out an opted-in account with no optedInAt (not written by the consent endpoint)', async () => {
      await control();
      await seedHero({
        firstName: 'Hidden',
        heroWall: { optedIn: true, showPhoto: false, optedInAt: null, updatedAt: null },
      });
      expect(namesOn(await getWall())).toEqual(['Control']);
    });
  });

  // ─── City ──────────────────────────────────────────────────────────────────

  describe('city', () => {
    const cityOf = async (): Promise<string | null> => {
      const [hero] = (await getWall()).heroes as [PublicHero];
      return hero.city;
    };

    it("is the shop city of most of their fulfilled orders, not anyone else's", async () => {
      const hero = await seedHero();
      const sousse = await aShop('Sousse');
      const tunis = await aShop('Tunis');
      const bystander = new Types.ObjectId();
      await orders().insertMany([
        anOrder(hero.userId, sousse),
        anOrder(hero.userId, sousse),
        anOrder(hero.userId, tunis),
        // Someone else's orders do not move this hero's city.
        anOrder(bystander, tunis),
        anOrder(bystander, tunis),
        anOrder(bystander, tunis),
      ]);
      expect(await cityOf()).toBe('Sousse');
    });

    it('breaks a tie by city name', async () => {
      const hero = await seedHero();
      const sousse = await aShop('Sousse');
      const monastir = await aShop('Monastir');
      await orders().insertMany([anOrder(hero.userId, sousse), anOrder(hero.userId, monastir)]);
      expect(await cityOf()).toBe('Monastir');
    });

    it('ignores orders at shops that no longer exist', async () => {
      const hero = await seedHero();
      const tunis = await aShop('Tunis');
      const gone = new Types.ObjectId();
      await orders().insertMany([
        anOrder(hero.userId, gone),
        anOrder(hero.userId, gone),
        anOrder(hero.userId, gone),
        anOrder(hero.userId, tunis),
      ]);
      expect(await cityOf()).toBe('Tunis');
    });

    it('ignores orders at a soft-deleted shop, whose document still exists', async () => {
      const hero = await seedHero();
      const closed = new Types.ObjectId();
      await establishments().insertOne({
        _id: closed,
        address: { city: 'Sfax' },
        isDeleted: true,
        deletedAt: new Date(),
      });
      const tunis = await aShop('Tunis');
      await orders().insertMany([
        anOrder(hero.userId, closed),
        anOrder(hero.userId, closed),
        anOrder(hero.userId, tunis),
      ]);
      expect(await cityOf()).toBe('Tunis');
    });

    it('is null when every order was at a deleted shop', async () => {
      const hero = await seedHero();
      await orders().insertMany([
        anOrder(hero.userId, new Types.ObjectId()),
        anOrder(hero.userId, new Types.ObjectId()),
      ]);
      const wall = await getWall();
      expect(wall.total).toBe(1);
      expect(wall.heroes[0]?.city).toBeNull();
    });

    it('is null when the shop has no city', async () => {
      const hero = await seedHero();
      const blank = await aShop(null);
      const spaces = await aShop('   ');
      await orders().insertMany([anOrder(hero.userId, blank), anOrder(hero.userId, spaces)]);
      expect(await cityOf()).toBeNull();
    });

    it('counts only fulfilled orders', async () => {
      const hero = await seedHero();
      const sousse = await aShop('Sousse');
      const tunis = await aShop('Tunis');
      const notFulfilled = Object.values(OrderStatus).filter(
        status => !FULFILLED_ORDER_STATUSES.includes(status),
      );
      expect(notFulfilled.length).toBeGreaterThan(0);
      await orders().insertMany([
        ...notFulfilled.map(status => anOrder(hero.userId, sousse, status)),
        anOrder(hero.userId, tunis, OrderStatus.PICKED_UP),
      ]);
      expect(await cityOf()).toBe('Tunis');
    });

    it.each(FULFILLED_ORDER_STATUSES)('counts a %s order', async status => {
      const hero = await seedHero();
      const sousse = await aShop('Sousse');
      await orders().insertMany([anOrder(hero.userId, sousse, status)]);
      expect(await cityOf()).toBe('Sousse');
    });

    it('merges spellings that differ only in case or spacing, and shows each word capitalised', async () => {
      const hero = await seedHero();
      const upper = await aShop('TUNIS');
      const lower = await aShop('tunis');
      const sousse = await aShop('Sousse');
      await orders().insertMany([
        anOrder(hero.userId, upper),
        anOrder(hero.userId, lower),
        anOrder(hero.userId, sousse),
      ]);
      // Two "Tunis" orders under two spellings beat one Sousse order.
      expect(await cityOf()).toBe('Tunis');
    });

    it.each([
      ['la  marsa', 'La Marsa'],
      ['hammam-sousse', 'Hammam-Sousse'],
      ['sidi bou saïd', 'Sidi Bou Saïd'],
      ['تونس', 'تونس'],
    ])('shows %j as %j', async (stored, shown) => {
      const hero = await seedHero();
      const shop = await aShop(stored);
      await orders().insertMany([anOrder(hero.userId, shop)]);
      expect(await cityOf()).toBe(shown);
    });

    it('treats a city with stray whitespace as the same city', async () => {
      const hero = await seedHero();
      const a = await aShop(' Sousse ');
      const b = await aShop('Sousse');
      const tunis = await aShop('Tunis');
      await orders().insertMany([
        anOrder(hero.userId, a),
        anOrder(hero.userId, b),
        anOrder(hero.userId, tunis),
      ]);
      expect(await cityOf()).toBe('Sousse');
    });
  });

  // ─── Ranking and the cap ───────────────────────────────────────────────────

  describe('ranking', () => {
    it('orders by bags, then who joined the wall first, then a stable id', async () => {
      const at = (iso: string): Json => ({
        optedIn: true,
        showPhoto: false,
        optedInAt: new Date(iso),
        updatedAt: null,
      });
      // Inserted out of order, so insertion order cannot pass for the sort.
      await seedHero({
        firstName: 'Dora',
        lastName: '',
        bags: 5,
        heroWall: at('2026-02-01T00:00:00Z'),
        loyaltyId: new Types.ObjectId('0000000000000000000000d2'),
      });
      await seedHero({
        firstName: 'Bilel',
        lastName: '',
        bags: 5,
        heroWall: at('2026-01-01T00:00:00Z'),
      });
      await seedHero({
        firstName: 'Chams',
        lastName: '',
        bags: 5,
        heroWall: at('2026-02-01T00:00:00Z'),
        loyaltyId: new Types.ObjectId('0000000000000000000000d1'),
      });
      await seedHero({
        firstName: 'Aya',
        lastName: '',
        bags: 10,
        heroWall: at('2026-03-01T00:00:00Z'),
      });

      const wall = await getWall();
      expect(namesOn(wall)).toEqual(['Aya', 'Bilel', 'Chams', 'Dora']);
      expect(wall.heroes.map(hero => hero.rank)).toEqual([1, 2, 3, 4]);
      expect(wall.total).toBe(4);
    });

    it(`shows the top ${HERO_WALL_MAX_HEROES} and counts everyone`, async () => {
      const extra = 5;
      const count = HERO_WALL_MAX_HEROES + extra;
      const seeds = Array.from({ length: count }, (_, i) => {
        const userId = new Types.ObjectId();
        // Letters only: a first name with a digit is not a name the wall publishes.
        const letters = `${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
        const seed: HeroSeed = { firstName: `Hero${letters}`, lastName: '', bags: i + 1 };
        return { user: userDoc(seed, userId, nextEmail()), account: accountDoc(seed, userId) };
      });
      await users().insertMany(seeds.map(s => s.user));
      await accounts().insertMany(seeds.map(s => s.account));

      const wall = await getWall();
      expect(wall.total).toBe(count);
      expect(wall.heroes).toHaveLength(HERO_WALL_MAX_HEROES);
      expect(wall.heroes.map(hero => hero.rank)).toEqual(
        Array.from({ length: HERO_WALL_MAX_HEROES }, (_, i) => i + 1),
      );
      // The most bags first, and the five with the fewest are the ones left out.
      expect(wall.heroes[0]?.bagsSaved).toBe(count);
      expect(wall.heroes[HERO_WALL_MAX_HEROES - 1]?.bagsSaved).toBe(extra + 1);
    });
  });

  // ─── PATCH /loyalty/hero-wall ──────────────────────────────────────────────

  describe('PATCH /loyalty/hero-wall', () => {
    const patch = async (token: string | undefined, body: unknown): Promise<Reply> => {
      const reply = await call('PATCH', '/loyalty/hero-wall', body, token);
      return reply;
    };

    it('refuses an unauthenticated caller and stores nothing', async () => {
      const seeded = await seedHero({ heroWall: null });
      const reply = await patch(undefined, { optedIn: true, showPhoto: true });
      expect(reply.status).toBe(401);
      const forged = await patch('not-a-token', { optedIn: true, showPhoto: true });
      expect(forged.status).toBe(401);
      expect(await storedConsent(seeded.userId)).toBeUndefined();
    });

    it.each([
      ['an empty body', {}],
      ['optedIn missing', { showPhoto: false }],
      ['showPhoto missing', { optedIn: true }],
      ['a string boolean', { optedIn: 'true', showPhoto: false }],
      ['numbers', { optedIn: 1, showPhoto: 0 }],
      ['null', { optedIn: null, showPhoto: false }],
      ['an unknown field', { optedIn: true, showPhoto: false, optedInAt: '2020-01-01' }],
    ])('rejects %s with 400 and stores nothing', async (_case, body) => {
      const seeded = await seedHero({ heroWall: null });
      const reply = await patch(await tokenFor(seeded), body);
      expect(reply.status).toBe(400);
      expect(await storedConsent(seeded.userId)).toBeUndefined();
    });

    it.each([UserRole.MERCHANT, UserRole.ADMIN])(
      'refuses a %s with 403: only consumers can be on the wall',
      async role => {
        const seeded = await seedHero({ role, heroWall: null });
        const reply = await patch(await tokenFor(seeded, role), { optedIn: true, showPhoto: true });
        expect(reply.status).toBe(403);
        expect(await storedConsent(seeded.userId)).toBeUndefined();
      },
    );

    it('answers 404 when the consumer has no loyalty account', async () => {
      const userId = new Types.ObjectId();
      const email = nextEmail();
      await users().insertOne(userDoc({}, userId, email));
      const reply = await patch(await tokenFor({ userId, email }), {
        optedIn: true,
        showPhoto: false,
      });
      expect(reply.status).toBe(404);
      expect(await accounts().countDocuments({ userId })).toBe(0);
    });

    it('turns the wall on: optedInAt starts now and the reply is the stored consent', async () => {
      const seeded = await seedHero({ heroWall: null });
      const before = Date.now();
      const reply = await patch(await tokenFor(seeded), { optedIn: true, showPhoto: true });
      const after = Date.now();

      expect(reply.status).toBe(200);
      const data = reply.body['data'] as Json;
      expect(Object.keys(data).sort()).toEqual(['optedIn', 'optedInAt', 'showPhoto']);
      expect(data['optedIn']).toBe(true);
      expect(data['showPhoto']).toBe(true);

      const stored = await storedConsent(seeded.userId);
      const optedInAt = (stored?.['optedInAt'] as Date).getTime();
      expect(optedInAt).toBeGreaterThanOrEqual(before);
      expect(optedInAt).toBeLessThanOrEqual(after);
      expect(new Date(data['optedInAt'] as string).getTime()).toBe(optedInAt);
      expect((stored?.['updatedAt'] as Date).getTime()).toBe(optedInAt);
    });

    it('turning off clears showPhoto and optedInAt', async () => {
      const seeded = await seedHero({
        heroWall: { optedIn: true, showPhoto: true, optedInAt: OPTED_IN_AT, updatedAt: null },
      });
      const reply = await patch(await tokenFor(seeded), { optedIn: false, showPhoto: false });
      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({ optedIn: false, showPhoto: false, optedInAt: null });

      const stored = await storedConsent(seeded.userId);
      expect(stored).toMatchObject({ optedIn: false, showPhoto: false, optedInAt: null });
      expect(stored?.['updatedAt']).toBeInstanceOf(Date);
    });

    it('stores "off with photo" as off without photo', async () => {
      const seeded = await seedHero({ heroWall: null });
      const reply = await patch(await tokenFor(seeded), { optedIn: false, showPhoto: true });
      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({ optedIn: false, showPhoto: false, optedInAt: null });
      expect(await storedConsent(seeded.userId)).toMatchObject({
        optedIn: false,
        showPhoto: false,
        optedInAt: null,
      });
    });

    it('staying on keeps optedInAt while the photo switch moves', async () => {
      const seeded = await seedHero({
        heroWall: { optedIn: true, showPhoto: false, optedInAt: OPTED_IN_AT, updatedAt: null },
      });
      const token = await tokenFor(seeded);

      const on = await patch(token, { optedIn: true, showPhoto: true });
      expect(on.status).toBe(200);
      expect(await storedConsent(seeded.userId)).toMatchObject({
        optedIn: true,
        showPhoto: true,
        optedInAt: OPTED_IN_AT,
      });

      const off = await patch(token, { optedIn: true, showPhoto: false });
      expect(off.status).toBe(200);
      const stored = await storedConsent(seeded.userId);
      expect(stored).toMatchObject({ optedIn: true, showPhoto: false, optedInAt: OPTED_IN_AT });
      expect((stored?.['updatedAt'] as Date).getTime()).toBeGreaterThan(OPTED_IN_AT.getTime());
    });

    it('opting out and in again restarts optedInAt, and with it heroSince', async () => {
      const seeded = await seedHero({ firstName: 'Rim', lastName: '' });
      const token = await tokenFor(seeded);
      expect((await getWall()).heroes[0]?.heroSince).toBe('2026-03-04');

      expect((await patch(token, { optedIn: false, showPhoto: false })).status).toBe(200);
      const before = Date.now();
      expect((await patch(token, { optedIn: true, showPhoto: false })).status).toBe(200);

      const stored = await storedConsent(seeded.userId);
      expect((stored?.['optedInAt'] as Date).getTime()).toBeGreaterThanOrEqual(before);
      const [hero] = (await getWall()).heroes as [PublicHero];
      expect(hero.heroSince).toBe(
        new Date(stored?.['optedInAt'] as Date).toISOString().slice(0, 10),
      );
    });

    it('deletes the shared cache entry, so the next GET reflects an opt-out and an opt-in at once', async () => {
      const seeded = await seedHero({ firstName: 'Nour', lastName: '' });
      const token = await tokenFor(seeded);
      const redis = await redisService.getClient();

      expect(namesOn(await getWall())).toEqual(['Nour']);
      expect(await redis.exists(HERO_WALL_CACHE_KEY)).toBe(1);

      expect((await patch(token, { optedIn: false, showPhoto: false })).status).toBe(200);
      expect(await redis.exists(HERO_WALL_CACHE_KEY)).toBe(0);
      expect(await getWall()).toEqual({ heroes: [], total: 0 });

      expect((await patch(token, { optedIn: true, showPhoto: false })).status).toBe(200);
      expect(namesOn(await getWall())).toEqual(['Nour']);
    });

    it('a request that fails changes nothing, cached or stored', async () => {
      const seeded = await seedHero({ firstName: 'Nour', lastName: '' });
      const redis = await redisService.getClient();
      expect(namesOn(await getWall())).toEqual(['Nour']);

      const reply = await patch(await tokenFor(seeded), { optedIn: 'false', showPhoto: false });
      expect(reply.status).toBe(400);
      expect(await redis.exists(HERO_WALL_CACHE_KEY)).toBe(1);
      expect((await storedConsent(seeded.userId))?.['optedIn']).toBe(true);
    });

    it('concurrent switches never leave the forbidden "off with photo" state', async () => {
      const seeded = await seedHero({ heroWall: null });
      const token = await tokenFor(seeded);
      const bodies = Array.from({ length: 24 }, (_, i) =>
        i % 2 === 0 ? { optedIn: true, showPhoto: true } : { optedIn: false, showPhoto: true },
      );

      const replies = await Promise.all(
        bodies.map(async body => {
          const reply = await patch(token, body);
          return reply;
        }),
      );
      expect(replies.every(reply => reply.status === 200)).toBe(true);

      const stored = await storedConsent(seeded.userId);
      const optedIn = stored?.['optedIn'] === true;
      expect(stored?.['showPhoto'] === true && !optedIn).toBe(false);
      if (optedIn) {
        expect(stored?.['optedInAt']).toBeInstanceOf(Date);
      } else {
        expect(stored?.['optedInAt']).toBeNull();
        expect(stored?.['showPhoto']).toBe(false);
      }
    });
  });

  // ─── Removal by an administrator ───────────────────────────────────────────

  describe('admin deletion and restore', () => {
    it('drops a deleted account from the cached wall at once, and brings it back on restore', async () => {
      const seeded = await seedHero({ firstName: 'Lina', lastName: '' });
      await seedHero({ firstName: 'Other', lastName: '', bags: 1 });
      expect(namesOn(await getWall())).toEqual(['Lina', 'Other']);

      // What admin deletion does to the user, then the event it emits.
      await users().updateOne({ _id: seeded.userId }, { $set: { status: UserStatus.DELETED } });
      await listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent(
          String(seeded.userId),
          'admin',
          'admin@example.test',
          false,
          'it',
        ),
      );
      expect(namesOn(await getWall())).toEqual(['Other']);
      // Consent is left as the person set it.
      expect((await storedConsent(seeded.userId))?.['optedIn']).toBe(true);

      await users().updateOne({ _id: seeded.userId }, { $set: { status: UserStatus.ACTIVE } });
      await listener.handleUserRestoredLegacy(
        new AdminUserRestoredEvent(String(seeded.userId), 'admin', 'admin@example.test'),
      );
      expect(namesOn(await getWall())).toEqual(['Lina', 'Other']);
    });
  });

  // The old POST /loyalty/account paid 200 points to any id its caller named
  // (`referredBy`) and a 100-point welcome bonus, outside the referral rules.
  // No app called it; an account is created at sign-up. Removed 2026-12-08.
  describe('points come only from the paths that check them', () => {
    const pointsOf = async (userId: Types.ObjectId): Promise<number | undefined> => {
      const doc = await accounts().findOne({ userId });
      return doc?.['totalPoints'] as number | undefined;
    };

    it('POST /loyalty/account is gone: a merchant naming anyone pays nobody and opens no account', async () => {
      const named = await seedHero();
      const merchant = { userId: new Types.ObjectId(), email: nextEmail() };
      await users().insertOne(
        userDoc({ role: UserRole.MERCHANT }, merchant.userId, merchant.email),
      );
      const token = await tokenFor(merchant, UserRole.MERCHANT);

      const reply = await call(
        'POST',
        '/loyalty/account',
        { userId: String(merchant.userId), referredBy: String(named.userId) },
        token,
      );

      expect(reply.status).toBe(404);
      expect(await pointsOf(named.userId)).toBe(0);
      expect(await accounts().findOne({ userId: merchant.userId })).toBeNull();
    });

    it('an admin still adds points by hand, with the reason they typed', async () => {
      const customer = await seedHero();
      const admin = await seedHero({ role: UserRole.ADMIN });

      const reply = await call(
        'POST',
        `/loyalty/points/add/${String(customer.userId)}`,
        { amount: 75, reason: 'Goodwill for a late pickup' },
        await tokenFor(admin, UserRole.ADMIN),
      );

      expect(reply.status).toBe(200);
      expect(await pointsOf(customer.userId)).toBe(75);
      const doc = await accounts().findOne({ userId: customer.userId });
      expect(doc?.['pointsHistory']).toEqual([
        expect.objectContaining({
          amount: 75,
          type: 'earned',
          reason: 'Goodwill for a late pickup',
          reasonCode: 'ADMIN_ADJUSTMENT',
        }),
      ]);
    });

    it.each([UserRole.CONSUMER, UserRole.MERCHANT, UserRole.MODERATOR])(
      'a %s cannot add points, to anyone',
      async role => {
        const customer = await seedHero();
        const caller = await seedHero({ role });

        const reply = await call(
          'POST',
          `/loyalty/points/add/${String(customer.userId)}`,
          { amount: 75, reason: 'Free points' },
          await tokenFor(caller, role),
        );

        expect(reply.status).toBe(403);
        expect(await pointsOf(customer.userId)).toBe(0);
      },
    );

    it('nobody signed out can add points', async () => {
      const customer = await seedHero();

      const reply = await call('POST', `/loyalty/points/add/${String(customer.userId)}`, {
        amount: 75,
        reason: 'Free points',
      });

      expect(reply.status).toBe(401);
      expect(await pointsOf(customer.userId)).toBe(0);
    });
  });
});
