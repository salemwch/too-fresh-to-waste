/**
 * Social post points over real HTTP against a real MongoDB replica set: the
 * customer's link box, sending a link, and an admin or moderator approving
 * (points added in the same transaction) or refusing it.
 *
 * Real: the controllers, `RolesGuard`, the validation pipe, the exception
 * filter, `SocialPostsService`, `GamificationService.awardSocialPostPoints`,
 * `LoyaltyService.creditPointsInTransaction`, the partial unique indexes and
 * the transaction. Stubbed: the signed-in user (the JWT guard), the per-IP
 * rate limit (the suite sends more than its 10 a minute from one address),
 * the push provider, and what follows a committed credit outside MongoDB
 * (badges, Redis), which is asserted as called.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local src/social-posts
 */
import {
  OrderStatus,
  PointReasonCode,
  SocialPostKind,
  SocialPostRefusalReason,
  SocialPostStatus,
  UserRole,
  UserStatus,
} from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { EN } from '../../common/errors/catalog/en';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { RateLimitGuard } from '../../common/validators/RateLimitGuard';
import type { DonationsService } from '../../donations/donations.service';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { LoyaltyService } from '../../loyalty/loyalty.service';
import {
  LoyaltyAccount,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { GamificationService } from '../../loyalty/services/gamification.service';
import type { LeaderboardNotificationService } from '../../loyalty/services/leaderboard-notification.service';
import type { NotificationService } from '../../notifications/services/notification.service';
import { NotificationTrigger } from '../../notifications/types/notification.types';
import { Order, OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { SocialPostsAdminUserEventsListener } from '../listeners/admin-user-events.listener';
import { SocialPostClaim, SocialPostClaimSchema } from '../schemas/social-post-claim.schema';
import { SocialPostsController, SocialPostsModerationController } from '../social-posts.controller';
import { SocialPostsService } from '../social-posts.service';

const MONGO_URI = requireMongoTestUri();
const HOUR_MS = 60 * 60 * 1000;

type Json = Record<string, unknown>;
type Ctor<T> = new (...args: unknown[]) => T;

interface Caller {
  userId: string;
  role: UserRole;
}

interface Reply {
  status: number;
  body: { data?: Json & { [key: string]: unknown }; code?: string; message?: string; meta?: Json };
}

const sideChannel = <T>(): T =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as unknown as T;

describe('Social post points (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let users: Model<Json>;
  let orders: Model<Json>;
  let shops: Model<Json>;
  let accounts: Model<LoyaltyAccountDocument>;
  let claims: Model<Json>;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let loyalty: LoyaltyService;
  let events: EventEmitter2;
  const sendNotification = jest.fn();
  let orderSeq = 0;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `social_posts_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    users = connection.model(User.name, UserSchema) as unknown as Model<Json>;
    orders = connection.model(Order.name, OrderSchema) as unknown as Model<Json>;
    shops = connection.model(Establishment.name, EstablishmentSchema) as unknown as Model<Json>;
    accounts = connection.model(
      LoyaltyAccount.name,
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    claims = connection.model(
      SocialPostClaim.name,
      SocialPostClaimSchema,
    ) as unknown as Model<Json>;
    // The partial unique indexes are the rule; they must exist before any write.
    await Promise.all([claims.init(), orders.init(), users.init(), accounts.init()]);

    loyalty = new LoyaltyService(
      accounts,
      {} as unknown as Model<OrderDocument>,
      {} as unknown as DonationsService,
      sideChannel<LeaderboardCacheService>(),
      sideChannel<LeaderboardNotificationService>(),
    );
    const gamification = new (GamificationService as unknown as Ctor<GamificationService>)(
      accounts,
      {},
      {},
      loyalty,
      {},
      {},
    );
    const service = new (SocialPostsService as unknown as Ctor<SocialPostsService>)(
      claims,
      orders,
      shops,
      users,
      gamification,
      loyalty,
      { sendNotification } as unknown as NotificationService,
    );

    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      controllers: [SocialPostsController, SocialPostsModerationController],
      providers: [
        { provide: SocialPostsService, useValue: service },
        SocialPostsAdminUserEventsListener,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.init();
    events = app.get(EventEmitter2);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  beforeEach(async () => {
    await Promise.all(
      [users, orders, shops, accounts, claims].map(m => (m as Model<Json>).deleteMany({})),
    );
    sendNotification.mockReset().mockResolvedValue({ success: true });
    jest.spyOn(loyalty, 'afterPointsCredited').mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
    await connection.dropDatabase();
    await connection.close();
  });

  // ── helpers ────────────────────────────────────────────────────────────────

  async function call(method: string, path: string, as: Caller, body?: Json): Promise<Reply> {
    caller = as;
    const res = await fetch(`${base}/${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'accept-language': 'en' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = (await res.json()) as Reply['body'];
    return { status: res.status, body: json };
  }

  async function person(
    role: UserRole = UserRole.CONSUMER,
    language = 'en',
    firstName = 'Amira',
  ): Promise<Caller> {
    const _id = new Types.ObjectId();
    await users.collection.insertOne({
      _id,
      email: `${_id.toHexString()}@test.tn`,
      firstName,
      lastName: 'Trabelsi',
      role,
      status: UserStatus.ACTIVE,
      preferences: { language },
    });
    return { userId: _id.toHexString(), role };
  }

  async function shop(name = 'Boulangerie Ennasr'): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await shops.collection.insertOne({ _id, name });
    return _id;
  }

  /** An order of `customer` at `shopId`, received `hoursAgo` (or never, for an open status). */
  async function order(
    customer: Caller,
    shopId: Types.ObjectId,
    over: { status?: OrderStatus; hoursAgo?: number; createdHoursAgo?: number } = {},
  ): Promise<string> {
    orderSeq += 1;
    const _id = new Types.ObjectId();
    const status = over.status ?? OrderStatus.PICKED_UP;
    const at = new Date(Date.now() - (over.hoursAgo ?? 1) * HOUR_MS);
    await orders.collection.insertOne({
      _id,
      orderNumber: `ORD-${orderSeq}`,
      customerId: new Types.ObjectId(customer.userId),
      establishmentId: shopId,
      status,
      deliveryMode: status === OrderStatus.DELIVERED ? 'delivery' : 'pickup',
      pickupDetails: { qrCode: `qr-${orderSeq}-${_id.toHexString()}` },
      ...(status === OrderStatus.PICKED_UP || status === OrderStatus.COMPLETED
        ? { pickedUpAt: at }
        : {}),
      ...(status === OrderStatus.DELIVERED ? { deliveredAt: at } : {}),
      createdAt: new Date(
        Date.now() - (over.createdHoursAgo ?? (over.hoursAgo ?? 1) + 1) * HOUR_MS,
      ),
    });
    return _id.toHexString();
  }

  async function box(as: Caller): Promise<Reply> {
    const res = await call('GET', 'social-posts/me', as);
    return res;
  }

  async function send(as: Caller, orderId: string, over: Json = {}): Promise<Reply> {
    const res = await call('POST', 'social-posts', as, {
      orderId,
      kind: SocialPostKind.VIDEO,
      url: 'https://www.tiktok.com/@amira.t/video/7431234567890',
      tagsConfirmed: true,
      ...over,
    });
    return res;
  }

  async function approve(as: Caller, id: string, kind = SocialPostKind.VIDEO): Promise<Reply> {
    const res = await call('POST', `social-posts/moderation/${id}/approve`, as, { kind });
    return res;
  }

  async function refuse(
    as: Caller,
    id: string,
    reason = SocialPostRefusalReason.SHOP_NOT_TAGGED,
  ): Promise<Reply> {
    const res = await call('POST', `social-posts/moderation/${id}/refuse`, as, { reason });
    return res;
  }

  async function pointsOf(customer: Caller): Promise<{ total: number; rows: Json[] }> {
    const account = await accounts.collection.findOne({
      userId: new Types.ObjectId(customer.userId),
    });
    const rows = ((account?.['pointsHistory'] as Json[] | undefined) ?? []).filter(r =>
      [PointReasonCode.SOCIAL_VIDEO, PointReasonCode.SOCIAL_PHOTO].includes(
        r['reasonCode'] as PointReasonCode,
      ),
    );
    return { total: (account?.['totalPoints'] as number | undefined) ?? 0, rows };
  }

  // ── the link box ───────────────────────────────────────────────────────────

  describe('GET /social-posts/me', () => {
    it('is closed with no bag received yet, and still names the points', async () => {
      const amira = await person();
      await order(amira, await shop(), { status: OrderStatus.CONFIRMED });

      const res = await box(amira);

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        order: null,
        open: false,
        claim: null,
        points: { video: 30, photo: 15, review: 10 },
      });
    });

    it('opens for the latest bag picked up, naming its shop', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop('Pâtisserie Masmoudi'));

      const res = await box(amira);

      expect(res.body.data).toMatchObject({
        open: true,
        claim: null,
        order: { id: orderId, establishmentName: 'Pâtisserie Masmoudi' },
      });
    });

    it('opens for a delivered bag too', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop(), { status: OrderStatus.DELIVERED });

      expect((await box(amira)).body.data).toMatchObject({ open: true, order: { id: orderId } });
    });

    it('follows the bag received last, not the order created last', async () => {
      const amira = await person();
      const s = await shop();
      // Created first, picked up last.
      const pickedUpLast = await order(amira, s, { hoursAgo: 1, createdHoursAgo: 30 });
      await order(amira, s, { hoursAgo: 5, createdHoursAgo: 6 });

      expect((await box(amira)).body.data).toMatchObject({ order: { id: pickedUpLast } });
    });

    it.each([
      OrderStatus.REFUNDED,
      OrderStatus.CANCELLED,
      OrderStatus.EXPIRED,
      OrderStatus.PENDING,
    ])('ignores a %s order newer than the last bag received', async status => {
      const amira = await person();
      const s = await shop();
      const received = await order(amira, s, { hoursAgo: 10 });
      await order(amira, s, { status, hoursAgo: 1 });

      expect((await box(amira)).body.data).toMatchObject({ order: { id: received } });
    });

    it('moves to the next bag once it is received, even while the last link waits', async () => {
      const amira = await person();
      const s = await shop();
      const first = await order(amira, s, { hoursAgo: 10 });
      expect((await send(amira, first)).status).toBe(201);

      const next = await order(amira, s, { hoursAgo: 1 });

      expect((await box(amira)).body.data).toMatchObject({
        open: true,
        claim: null,
        order: { id: next },
      });
    });

    it('answers only for the caller: another customer sees their own box', async () => {
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      await order(amira, await shop());

      expect((await box(sami)).body.data).toMatchObject({ order: null, open: false });
    });

    it('is for customers only', async () => {
      const merchant = await person(UserRole.MERCHANT);
      expect((await box(merchant)).status).toBe(403);
    });
  });

  // ── sending a link ─────────────────────────────────────────────────────────

  describe('POST /social-posts', () => {
    it('stores the link pending and closes the box', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop());

      const res = await send(amira, orderId, {
        url: '  https://www.instagram.com/reel/C9xAbC12/?igsh=MTd2  ',
        kind: SocialPostKind.PHOTO,
      });

      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        status: SocialPostStatus.PENDING,
        kind: SocialPostKind.PHOTO,
        url: 'https://www.instagram.com/reel/C9xAbC12/?igsh=MTd2',
      });
      expect((await box(amira)).body.data).toMatchObject({
        open: false,
        claim: { status: SocialPostStatus.PENDING },
      });
      expect(await claims.collection.findOne({})).toMatchObject({
        urlKey: 'instagram/C9xAbC12',
        platform: 'instagram',
        live: true,
      });
    });

    it.each<[string, Json, string]>([
      [
        'a link that is not a post on our platforms',
        { url: 'https://snapchat.com/t/x' },
        'SOCIAL_POST_LINK_INVALID',
      ],
      ['a profile page', { url: 'https://www.instagram.com/' }, 'SOCIAL_POST_LINK_INVALID'],
      ['the tags not confirmed', { tagsConfirmed: false }, 'SOCIAL_POST_TAGS_NOT_CONFIRMED'],
    ])('refuses %s with 400 and stores nothing', async (_label, over, code) => {
      const amira = await person();
      const orderId = await order(amira, await shop());

      const res = await send(amira, orderId, over);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(code);
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('refuses an unknown kind and a missing link through validation', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop());

      expect((await send(amira, orderId, { kind: 'story' })).status).toBe(400);
      expect((await send(amira, orderId, { url: undefined })).status).toBe(400);
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('refuses an older bag: only the latest one can be shared', async () => {
      const amira = await person();
      const s = await shop();
      const older = await order(amira, s, { hoursAgo: 10 });
      await order(amira, s, { hoursAgo: 1 });

      const res = await send(amira, older);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SOCIAL_POST_NOT_OPEN');
    });

    it("refuses another customer's order", async () => {
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      const s = await shop();
      await order(sami, s);
      const amirasOrder = await order(amira, s);

      const res = await send(sami, amirasOrder);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SOCIAL_POST_NOT_OPEN');
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('refuses a second link for the same bag, video or photo', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop());
      expect((await send(amira, orderId)).status).toBe(201);

      const res = await send(amira, orderId, {
        kind: SocialPostKind.PHOTO,
        url: 'https://instagram.com/p/Other1',
      });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SOCIAL_POST_ALREADY_SENT');
    });

    it('lets only one of two links sent at once for the same bag through', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop());

      const replies = await Promise.all([
        send(amira, orderId, { url: 'https://instagram.com/p/Race1' }),
        send(amira, orderId, { url: 'https://instagram.com/p/Race2' }),
      ]);

      expect(replies.map(r => r.status).sort()).toEqual([201, 409]);
      expect(await claims.countDocuments({})).toBe(1);
    });

    it('refuses a post another customer already sent, however the link is spelled', async () => {
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      const s = await shop();
      const amirasOrder = await order(amira, s);
      const samisOrder = await order(sami, s);
      expect((await send(amira, amirasOrder, { url: 'https://youtu.be/dQw4w9WgXcQ' })).status).toBe(
        201,
      );

      const res = await send(sami, samisOrder, {
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3',
      });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SOCIAL_POST_LINK_USED');
    });

    it.each<[string, string, string]>([
      ['X and Twitter', 'https://x.com/amira/status/1844', 'https://twitter.com/amira/status/1844'],
      [
        'a post and its photo',
        'https://x.com/amira/status/1844',
        'https://x.com/amira/status/1844/photo/1',
      ],
      ['fb.com and facebook.com', 'https://fb.com/reel/987', 'https://www.facebook.com/reel/987'],
      ['a reel and a post', 'https://instagram.com/reel/C9xAb', 'https://instagram.com/p/C9xAb'],
    ])('refuses one post sent again as %s', async (_label, firstUrl, secondUrl) => {
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      const s = await shop();
      const amirasOrder = await order(amira, s);
      const samisOrder = await order(sami, s);
      expect((await send(amira, amirasOrder, { url: firstUrl })).status).toBe(201);

      const res = await send(sami, samisOrder, { url: secondUrl });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('SOCIAL_POST_LINK_USED');
      expect(await claims.countDocuments({})).toBe(1);
    });

    it.each([
      'https://www.instagram.com/toofreshtowaste',
      'https://www.tiktok.com/@amira.t',
      'https://x.com/amira',
      'https://www.facebook.com/boulangerie.ennasr',
      'https://www.linkedin.com/in/amira',
    ])('refuses the profile page %s as not a post', async url => {
      const amira = await person();
      const orderId = await order(amira, await shop());

      const res = await send(amira, orderId, { url });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SOCIAL_POST_LINK_INVALID');
      expect(await claims.countDocuments({})).toBe(0);
    });

    it('stores an upper-case scheme and host in lower case, the path as typed', async () => {
      const amira = await person();
      const orderId = await order(amira, await shop());

      const res = await send(amira, orderId, { url: 'HTTPS://WWW.Instagram.com/p/AbC' });

      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ url: 'https://www.instagram.com/p/AbC' });
      expect(await claims.collection.findOne({})).toMatchObject({
        url: 'https://www.instagram.com/p/AbC',
        urlKey: 'instagram/AbC',
      });
    });

    it('takes the same link again once it was refused (the post was fixed)', async () => {
      const amira = await person();
      const moderator = await person(UserRole.MODERATOR);
      const orderId = await order(amira, await shop());
      const first = await send(amira, orderId);
      await refuse(moderator, first.body.data?.['id'] as string);

      expect((await box(amira)).body.data).toMatchObject({
        open: true,
        claim: {
          status: SocialPostStatus.REFUSED,
          refusalReason: SocialPostRefusalReason.SHOP_NOT_TAGGED,
        },
      });
      expect((await send(amira, orderId)).status).toBe(201);
    });

    it('is for customers only', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const res = await send(moderator, new Types.ObjectId().toHexString());
      expect(res.status).toBe(403);
    });
  });

  // ── moderation ─────────────────────────────────────────────────────────────

  describe('moderation', () => {
    async function sent(
      customer: Caller,
      over: Json = {},
      shopName?: string,
    ): Promise<{ claimId: string; orderId: string }> {
      const orderId = await order(customer, await shop(shopName));
      const res = await send(customer, orderId, over);
      expect(res.status).toBe(201);
      return { claimId: res.body.data?.['id'] as string, orderId };
    }

    it.each([UserRole.CONSUMER, UserRole.MERCHANT])(
      'refuses the queue and decisions to a %s',
      async role => {
        const amira = await person();
        const { claimId } = await sent(amira);
        const other = await person(role);

        expect((await call('GET', 'social-posts/moderation', other)).status).toBe(403);
        expect((await approve(other, claimId)).status).toBe(403);
        expect((await refuse(other, claimId)).status).toBe(403);
        expect((await pointsOf(amira)).total).toBe(0);
      },
    );

    it('lists the pending links oldest first, with who, which shop and which order', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      await sent(amira, { url: 'https://instagram.com/p/First1' }, 'Boulangerie Ennasr');
      await sent(sami, { url: 'https://instagram.com/p/Second2' }, 'Pâtisserie Masmoudi');

      const res = await call('GET', 'social-posts/moderation?status=pending&limit=1', admin);

      expect(res.status).toBe(200);
      expect(res.body.data?.['points']).toEqual({ video: 30, photo: 15, review: 10 });
      expect(res.body.data?.['items']).toEqual([
        expect.objectContaining({
          customerName: 'Amira T.',
          establishmentName: 'Boulangerie Ennasr',
          url: 'https://instagram.com/p/First1',
          platform: 'instagram',
        }),
      ]);
      expect(res.body.meta).toMatchObject({
        total: 2,
        page: 1,
        limit: 1,
        totalPages: 2,
        hasNext: true,
        hasPrev: false,
      });
    });

    it('pages the queue: the last page has no next and a previous', async () => {
      const admin = await person(UserRole.ADMIN);
      for (const name of ['Amira', 'Sami', 'Lina']) {
        await sent(await person(UserRole.CONSUMER, 'en', name), {
          url: `https://instagram.com/p/${name}1`,
        });
      }

      const res = await call('GET', 'social-posts/moderation?status=pending&page=2&limit=2', admin);

      expect((res.body.data?.['items'] as Json[]).map(row => row['customerName'])).toEqual([
        'Lina T.',
      ]);
      expect(res.body.meta).toEqual({
        page: 2,
        limit: 2,
        total: 3,
        totalPages: 2,
        hasNext: false,
        hasPrev: true,
      });
    });

    it('lists decided links newest decision first, apart from the pending ones', async () => {
      const admin = await person(UserRole.ADMIN);
      const first = await sent(await person(), { url: 'https://instagram.com/p/Early1' });
      const second = await sent(await person(UserRole.CONSUMER, 'en', 'Sami'), {
        url: 'https://instagram.com/p/Later2',
      });
      await sent(await person(UserRole.CONSUMER, 'en', 'Lina'), {
        url: 'https://instagram.com/p/Waiting3',
      });
      await approve(admin, second.claimId);
      await approve(admin, first.claimId);

      const res = await call('GET', 'social-posts/moderation?status=approved', admin);

      expect((res.body.data?.['items'] as Json[]).map(row => row['id'])).toEqual([
        first.claimId,
        second.claimId,
      ]);
      expect(res.body.meta).toMatchObject({ total: 2 });
    });

    it('approves a video: 30 points, one SOCIAL_VIDEO row on the order, and a push', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const { claimId, orderId } = await sent(amira);

      const res = await approve(moderator, claimId);

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        status: SocialPostStatus.APPROVED,
        approvedKind: SocialPostKind.VIDEO,
        pointsAwarded: 30,
      });
      const points = await pointsOf(amira);
      expect(points.total).toBe(30);
      expect(points.rows).toEqual([
        expect.objectContaining({ amount: 30, reasonCode: PointReasonCode.SOCIAL_VIDEO }),
      ]);
      expect(String(points.rows[0]?.['orderId'])).toBe(orderId);
      expect(await claims.collection.findOne({})).toMatchObject({
        decidedBy: new Types.ObjectId(moderator.userId),
        live: true,
      });
      expect(loyalty.afterPointsCredited).toHaveBeenCalledTimes(1);
      expect(sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          trigger: NotificationTrigger.SOCIAL_POST_DECIDED,
          target: { userId: amira.userId },
          payload: expect.objectContaining({
            title: '+30 points added',
            body: 'Your video about Boulangerie Ennasr was approved. Thank you for sharing!',
            data: expect.objectContaining({
              type: 'social_post_decided',
              trigger: NotificationTrigger.SOCIAL_POST_DECIDED,
              claimId,
              status: SocialPostStatus.APPROVED,
            }),
          }),
        }),
      );
    });

    it('approves a video as a photo: 15 points, a SOCIAL_PHOTO row', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId } = await sent(amira);

      await approve(admin, claimId, SocialPostKind.PHOTO);

      const points = await pointsOf(amira);
      expect(points.total).toBe(15);
      expect(points.rows).toEqual([
        expect.objectContaining({ amount: 15, reasonCode: PointReasonCode.SOCIAL_PHOTO }),
      ]);
    });

    it('opens a points account for a customer who has none yet, and pays into it', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId } = await sent(amira);
      expect(await accounts.countDocuments({})).toBe(0);

      expect((await approve(admin, claimId)).status).toBe(200);
      expect((await pointsOf(amira)).total).toBe(30);
    });

    it('pays once when approved twice, one after the other or both at once', async () => {
      const admin = await person(UserRole.ADMIN);
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const { claimId } = await sent(amira);

      const together = await Promise.all([approve(admin, claimId), approve(moderator, claimId)]);
      const again = await approve(admin, claimId);

      expect(together.map(r => r.status).sort()).toEqual([200, 409]);
      expect(again.body.code).toBe('SOCIAL_POST_ALREADY_DECIDED');
      expect((await pointsOf(amira)).rows).toHaveLength(1);
      expect((await pointsOf(amira)).total).toBe(30);
    });

    it.each([OrderStatus.REFUNDED, OrderStatus.CANCELLED])(
      'pays nothing for an order %s since, and leaves the link pending (the transaction rolled back)',
      async status => {
        const admin = await person(UserRole.ADMIN);
        const amira = await person();
        const { claimId, orderId } = await sent(amira);
        await orders.collection.updateOne(
          { _id: new Types.ObjectId(orderId) },
          { $set: { status } },
        );

        const res = await approve(admin, claimId);

        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOCIAL_POST_ORDER_NOT_ELIGIBLE');
        // The moderator is told how to close it: refuse it with the reason that fits.
        expect(res.body.message).toBe(EN.SOCIAL_POST_ORDER_NOT_ELIGIBLE);
        expect(res.body.message).toContain('The order was cancelled or refunded');
        expect(await claims.collection.findOne({})).toMatchObject({
          status: SocialPostStatus.PENDING,
        });
        expect(await claims.collection.findOne({})).not.toHaveProperty('decidedBy');
        expect((await pointsOf(amira)).total).toBe(0);
        expect(sendNotification).not.toHaveBeenCalled();
      },
    );

    it('pays nothing when the order already holds a social award, and rolls the decision back', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId, orderId } = await sent(amira);
      await accounts.collection.insertOne({
        userId: new Types.ObjectId(amira.userId),
        totalPoints: 15,
        availablePoints: 15,
        lifetimePointsEarned: 15,
        pointsHistory: [
          {
            amount: 15,
            type: 'earned',
            reason: 'Photo post approved',
            reasonCode: PointReasonCode.SOCIAL_PHOTO,
            orderId: new Types.ObjectId(orderId),
            createdAt: new Date(),
          },
        ],
      });

      const res = await approve(admin, claimId);

      expect(res.body.code).toBe('SOCIAL_POST_ALREADY_PAID');
      expect((await pointsOf(amira)).total).toBe(15);
      expect(await claims.collection.findOne({})).toMatchObject({
        status: SocialPostStatus.PENDING,
      });
    });

    it('keeps the approval and the points when the push fails', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId } = await sent(amira);
      sendNotification.mockRejectedValueOnce(new Error('push provider down'));

      expect((await approve(admin, claimId)).status).toBe(200);
      expect((await pointsOf(amira)).total).toBe(30);
    });

    it('refuses with a reason, in the customer’s language, and pays nothing', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person(UserRole.CONSUMER, 'fr');
      const { claimId } = await sent(amira, {}, 'Boulangerie Ennasr');

      const res = await refuse(moderator, claimId, SocialPostRefusalReason.SHOP_NOT_TAGGED);

      expect(res.status).toBe(200);
      expect(await claims.collection.findOne({})).toMatchObject({
        status: SocialPostStatus.REFUSED,
        refusalReason: SocialPostRefusalReason.SHOP_NOT_TAGGED,
      });
      expect(await claims.collection.findOne({})).not.toHaveProperty('live');
      expect((await pointsOf(amira)).total).toBe(0);
      expect(sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            title: "Votre publication n'a pas été acceptée",
            body: "Boulangerie Ennasr n'est pas identifié sur votre publication. Vous pouvez envoyer un autre lien depuis Mes points.",
          }),
        }),
      );
    });

    it('cannot refuse an approved link, nor approve a refused one', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      const approved = await sent(amira);
      const refused = await sent(sami, { url: 'https://instagram.com/p/Sami1' });
      await approve(admin, approved.claimId);
      await refuse(admin, refused.claimId);

      expect((await refuse(admin, approved.claimId)).body.code).toBe('SOCIAL_POST_ALREADY_DECIDED');
      expect((await approve(admin, refused.claimId)).body.code).toBe('SOCIAL_POST_ALREADY_DECIDED');
      expect((await pointsOf(amira)).total).toBe(30);
      expect((await pointsOf(sami)).total).toBe(0);
    });

    it('says a decided link was already checked before judging the kind or the customer', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId } = await sent(amira, { kind: SocialPostKind.PHOTO });
      await refuse(admin, claimId, SocialPostRefusalReason.NOT_PUBLIC);
      await users.collection.updateOne(
        { _id: new Types.ObjectId(amira.userId) },
        { $set: { status: UserStatus.SUSPENDED } },
      );

      const asVideo = await approve(admin, claimId, SocialPostKind.VIDEO);
      const asPhoto = await approve(admin, claimId, SocialPostKind.PHOTO);

      expect([asVideo.status, asVideo.body.code]).toEqual([409, 'SOCIAL_POST_ALREADY_DECIDED']);
      expect([asPhoto.status, asPhoto.body.code]).toEqual([409, 'SOCIAL_POST_ALREADY_DECIDED']);
    });

    it('answers 404 for an unknown link and 400 for a malformed id', async () => {
      const admin = await person(UserRole.ADMIN);

      const unknown = await approve(admin, new Types.ObjectId().toHexString());
      const malformed = await approve(admin, 'not-an-id');

      expect(unknown.status).toBe(404);
      expect(unknown.body.code).toBe('SOCIAL_POST_NOT_FOUND');
      expect(malformed.status).toBe(400);
    });

    it('refuses a reason outside the closed set', async () => {
      const admin = await person(UserRole.ADMIN);
      const { claimId } = await sent(await person());

      const res = await call('POST', `social-posts/moderation/${claimId}/refuse`, admin, {
        reason: 'did_not_like_it',
      });

      expect(res.status).toBe(400);
      expect(await claims.collection.findOne({})).toMatchObject({
        status: SocialPostStatus.PENDING,
      });
    });

    // ── who may decide ───────────────────────────────────────────────────────

    describe.each([UserRole.MODERATOR, UserRole.ADMIN])('a %s deciding their own claim', role => {
      it('cannot approve it: 403, nothing written, nothing paid', async () => {
        const amira = await person();
        const { claimId } = await sent(amira);
        const promoted: Caller = { userId: amira.userId, role };

        const res = await approve(promoted, claimId);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('SOCIAL_POST_OWN_CLAIM');
        const row = await claims.collection.findOne({});
        expect(row).toMatchObject({ status: SocialPostStatus.PENDING, live: true });
        expect(row).not.toHaveProperty('decidedBy');
        expect(row).not.toHaveProperty('approvedKind');
        expect((await pointsOf(amira)).total).toBe(0);
        expect(sendNotification).not.toHaveBeenCalled();
      });

      it('cannot refuse it: 403, nothing written', async () => {
        const amira = await person();
        const { claimId } = await sent(amira);
        const promoted: Caller = { userId: amira.userId, role };

        const res = await refuse(promoted, claimId);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('SOCIAL_POST_OWN_CLAIM');
        const row = await claims.collection.findOne({});
        expect(row).toMatchObject({ status: SocialPostStatus.PENDING, live: true });
        expect(row).not.toHaveProperty('decidedBy');
        expect(row).not.toHaveProperty('refusalReason');
        expect(sendNotification).not.toHaveBeenCalled();
      });
    });

    it('lets another moderator decide that same claim', async () => {
      const amira = await person();
      const moderator = await person(UserRole.MODERATOR);
      const { claimId } = await sent(amira);
      expect(
        (await approve({ userId: amira.userId, role: UserRole.MODERATOR }, claimId)).status,
      ).toBe(403);

      expect((await approve(moderator, claimId)).status).toBe(200);
      expect((await pointsOf(amira)).total).toBe(30);
    });

    // ── what a claim may be approved as ──────────────────────────────────────

    it('refuses to approve a photo as a video: 400, nothing written, nothing paid', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId } = await sent(amira, { kind: SocialPostKind.PHOTO });

      const res = await approve(admin, claimId, SocialPostKind.VIDEO);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SOCIAL_POST_KIND_NOT_ALLOWED');
      const row = await claims.collection.findOne({});
      expect(row).toMatchObject({ status: SocialPostStatus.PENDING });
      expect(row).not.toHaveProperty('decidedBy');
      expect((await pointsOf(amira)).total).toBe(0);
    });

    it('approves a photo as a photo', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const { claimId } = await sent(amira, { kind: SocialPostKind.PHOTO });

      expect((await approve(admin, claimId, SocialPostKind.PHOTO)).status).toBe(200);
      expect((await pointsOf(amira)).total).toBe(15);
    });

    // ── the claimant's account ───────────────────────────────────────────────

    it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.DELETED])(
      'pays nothing to a %s claimant: 409, the link stays pending',
      async status => {
        const admin = await person(UserRole.ADMIN);
        const amira = await person();
        const { claimId } = await sent(amira);
        await users.collection.updateOne(
          { _id: new Types.ObjectId(amira.userId) },
          { $set: { status } },
        );

        const res = await approve(admin, claimId);

        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOCIAL_POST_USER_INACTIVE');
        const row = await claims.collection.findOne({});
        expect(row).toMatchObject({ status: SocialPostStatus.PENDING, live: true });
        expect(row).not.toHaveProperty('decidedBy');
        expect((await pointsOf(amira)).total).toBe(0);
        expect(await accounts.countDocuments({})).toBe(0);
        expect(sendNotification).not.toHaveBeenCalled();
      },
    );

    it('refuses an order cancelled since, with its own reason and no "send another link"', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const { claimId, orderId } = await sent(amira, {}, 'Boulangerie Ennasr');
      await orders.collection.updateOne(
        { _id: new Types.ObjectId(orderId) },
        { $set: { status: OrderStatus.CANCELLED } },
      );

      const res = await refuse(moderator, claimId, SocialPostRefusalReason.ORDER_CANCELLED);

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        status: SocialPostStatus.REFUSED,
        refusalReason: SocialPostRefusalReason.ORDER_CANCELLED,
      });
      expect(sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            body: "Your order from Boulangerie Ennasr was cancelled or refunded, so this post can't earn points.",
          }),
        }),
      );
    });

    // ── what the refusal push promises ───────────────────────────────────────

    it('says "send another link" only while the box is open for that bag', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const s = await shop('Boulangerie Ennasr');
      const first = await order(amira, s, { hoursAgo: 10 });
      const claimId = (await send(amira, first)).body.data?.['id'] as string;
      // The next bag moves the box: the refused one cannot be sent again.
      await order(amira, s, { hoursAgo: 1 });

      await refuse(moderator, claimId, SocialPostRefusalReason.SHOP_NOT_TAGGED);

      expect(sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            body: "Boulangerie Ennasr isn't tagged on your post.",
          }),
        }),
      );
    });

    it('says "send another link" when the refused bag is still the latest', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const { claimId } = await sent(amira, {}, 'Boulangerie Ennasr');

      await refuse(moderator, claimId, SocialPostRefusalReason.NOT_PUBLIC);

      expect(sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            body: 'Your post is private or was deleted. You can send another link from My Points.',
          }),
        }),
      );
    });

    it('leaves the shop out of the push when the shop no longer exists', async () => {
      const admin = await person(UserRole.ADMIN);
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      const approved = await sent(amira);
      const refused = await sent(sami, { url: 'https://instagram.com/p/Sami1' });
      await shops.deleteMany({});

      await approve(admin, approved.claimId);
      await refuse(admin, refused.claimId, SocialPostRefusalReason.SHOP_NOT_TAGGED);

      const bodies = sendNotification.mock.calls.map(
        ([n]) => (n as { payload: { body: string } }).payload.body,
      );
      expect(bodies).toEqual([
        'Your video was approved. Thank you for sharing!',
        "The shop isn't tagged on your post. You can send another link from My Points.",
      ]);
    });

    // ── what an approval touches ─────────────────────────────────────────────

    it('leaves the bags-saved and orders counters alone, and credits only the claimant', async () => {
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const { claimId } = await sent(amira);
      await accounts.collection.insertOne({
        userId: new Types.ObjectId(amira.userId),
        totalPoints: 100,
        availablePoints: 100,
        lifetimePointsEarned: 100,
        totalBagsSaved: 7,
        totalOrdersCount: 9,
        pointsHistory: [],
      });

      expect((await approve(moderator, claimId)).status).toBe(200);

      const account = await accounts.collection.findOne({
        userId: new Types.ObjectId(amira.userId),
      });
      expect(account).toMatchObject({ totalPoints: 130, totalBagsSaved: 7, totalOrdersCount: 9 });
      expect(
        await accounts.collection.findOne({ userId: new Types.ObjectId(moderator.userId) }),
      ).toBeNull();
      expect(await accounts.countDocuments({})).toBe(1);
      expect(loyalty.afterPointsCredited).toHaveBeenCalledTimes(1);
      expect(loyalty.afterPointsCredited).toHaveBeenCalledWith(
        amira.userId,
        expect.objectContaining({ totalPoints: 130 }),
      );
      expect(loyalty.afterPointsCredited).not.toHaveBeenCalledWith(
        moderator.userId,
        expect.anything(),
      );
    });

    it('ends an approve racing a refuse with one decision, paid at most once', async () => {
      const admin = await person(UserRole.ADMIN);
      const moderator = await person(UserRole.MODERATOR);
      const amira = await person();
      const { claimId } = await sent(amira);

      const replies = await Promise.all([
        approve(admin, claimId),
        refuse(moderator, claimId, SocialPostRefusalReason.NOT_PUBLIC),
      ]);

      expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
      expect(replies.find(r => r.status === 409)?.body.code).toBe('SOCIAL_POST_ALREADY_DECIDED');
      const row = await claims.collection.findOne({});
      const points = await pointsOf(amira);
      if (row?.['status'] === SocialPostStatus.APPROVED) {
        expect(replies[0]?.status).toBe(200);
        expect(row).not.toHaveProperty('refusalReason');
        expect(row).toMatchObject({ live: true });
        expect(String(row?.['decidedBy'])).toBe(admin.userId);
        expect(points.rows).toHaveLength(1);
        expect(points.total).toBe(30);
      } else {
        expect(row).toMatchObject({
          status: SocialPostStatus.REFUSED,
          refusalReason: SocialPostRefusalReason.NOT_PUBLIC,
        });
        expect(String(row?.['decidedBy'])).toBe(moderator.userId);
        expect(replies[1]?.status).toBe(200);
        expect(row).not.toHaveProperty('approvedKind');
        expect(row).not.toHaveProperty('pointsAwarded');
        expect(points.total).toBe(0);
      }
      expect(sendNotification).toHaveBeenCalledTimes(1);
    });
  });

  // ── account erasure ─────────────────────────────────────────────────────────

  describe('admin.user.deleted', () => {
    async function claimed(customer: Caller, url: string): Promise<void> {
      const orderId = await order(customer, await shop());
      expect((await send(customer, orderId, { url })).status).toBe(201);
    }

    it("erases an erased account's post links and keeps everyone else's", async () => {
      const amira = await person();
      const sami = await person(UserRole.CONSUMER, 'en', 'Sami');
      await claimed(amira, 'https://instagram.com/p/Amira1');
      await claimed(sami, 'https://instagram.com/p/Sami1');

      await events.emitAsync(
        'admin.user.deleted',
        new AdminUserDeletedEvent(amira.userId, 'system', 'system', true, 'Account anonymised'),
      );

      expect(await claims.countDocuments({ userId: new Types.ObjectId(amira.userId) })).toBe(0);
      expect(await claims.collection.find({}).toArray()).toEqual([
        expect.objectContaining({
          userId: new Types.ObjectId(sami.userId),
          url: 'https://instagram.com/p/Sami1',
        }),
      ]);
    });

    it('keeps the links of an account only closed, which can still be restored', async () => {
      const amira = await person();
      await claimed(amira, 'https://instagram.com/p/Amira1');

      await events.emitAsync(
        'admin.user.deleted',
        new AdminUserDeletedEvent(amira.userId, 'system', 'system', false, 'Closed by the user'),
      );

      expect(await claims.countDocuments({})).toBe(1);
    });

    it('never throws on an id that is not an ObjectId, and erases nothing', async () => {
      const amira = await person();
      await claimed(amira, 'https://instagram.com/p/Amira1');

      await expect(
        events.emitAsync(
          'admin.user.deleted',
          new AdminUserDeletedEvent('not-an-id', 'system', 'system', true, 'Erased'),
        ),
      ).resolves.toBeDefined();
      expect(await claims.countDocuments({})).toBe(1);
    });
  });
});
