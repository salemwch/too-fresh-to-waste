/**
 * Moderators work the admin reviews page, and the review points a customer
 * earned stay whatever moderation later decides, over real HTTP against a
 * real MongoDB replica set, through the real `RolesGuard`, exception filter,
 * validation pipe, `ReviewsService`, `GamificationService` and
 * `LoyaltyService`.
 *
 * - The admin reviews page (web `admin/reviews`, `useModerationReviews` and
 *   `useModerateReview`) calls `GET /reviews/moderation/pending`,
 *   `GET /reviews/moderation/flagged` and `PATCH /reviews/:id/moderate`. The
 *   web shell and sidebar let a moderator in, but all three were
 *   `@Roles(ADMIN)`, so a moderator saw an error on every tab (owner,
 *   2026-10-25: moderators get them). `POST /reviews/bulk/moderate` is the
 *   same job on several reviews and is granted with them. Deleting a review
 *   stays an administrator's: hiding or rejecting it is the moderator's tool.
 * - A review is stars and fixed highlights, so there is nothing to reject it
 *   for: the points are paid when it is written and never taken back (owner,
 *   2026-10-25). Nothing in moderation touches the points; these tests fail if
 *   anything starts to.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { AppLoggerService } from '../../common/services/logger.service';
import { RateLimitGuard } from '../../common/validators/RateLimitGuard';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { LoyaltyService } from '../../loyalty/loyalty.service';
import { LoyaltyAccountSchema } from '../../loyalty/schemas/loyalty-account.schema';
import { GamificationService } from '../../loyalty/services/gamification.service';
import type { LeaderboardNotificationService } from '../../loyalty/services/leaderboard-notification.service';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { VotingCycleSchema } from '../../voting/schemas/voting-cycle.schema';
import { ReviewsController } from '../reviews.controller';
import { ReviewsService } from '../reviews.service';
import { ReviewSchema, ReviewStatus } from '../schemas/review.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
}

interface Answer {
  status: number;
  code: unknown;
  json: Json;
}

/** Any call on a side channel nobody reads here is a no-op. */
const sideChannel = <T>(): T =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as unknown as T;

const someone = (role: UserRole): Caller => ({ userId: new Types.ObjectId().toHexString(), role });

describe('Moderators on the admin reviews page; review points kept (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };
  const open: CanActivate = { canActivate: () => true };

  const db = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_moderators_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      autoIndex: false,
    });
    await connection.asPromise();
    const reviewModel = connection.model('Review', ReviewSchema);
    const orderModel = connection.model('Order', OrderSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);
    const offerModel = connection.model('Offer', OfferSchema);
    const accounts = connection.model('LoyaltyAccount', LoyaltyAccountSchema);
    const seasons = connection.model('VotingCycle', VotingCycleSchema);
    // Collections exist before the first transaction writes to them.
    for (const name of [
      'reviews',
      'orders',
      'establishments',
      'users',
      'offers',
      'loyaltyaccounts',
    ]) {
      await connection.createCollection(name);
    }

    const loyalty = new LoyaltyService(
      accounts as never,
      orderModel as never,
      {} as never,
      sideChannel<LeaderboardCacheService>(),
      sideChannel<LeaderboardNotificationService>(),
    );
    const gamification = new GamificationService(
      // A model built from the schema alone; the document type is the same at run time.
      accounts as never,
      {} as never,
      {} as never,
      loyalty,
      seasons as never,
    );
    const service = new ReviewsService(
      reviewModel as never,
      orderModel as never,
      establishmentModel as never,
      userModel as never,
      offerModel as never,
      {} as ConfigService,
      sideChannel<EventBusService>(),
      { log: jest.fn(), error: jest.fn(), warn: jest.fn() } as unknown as AppLoggerService,
      {} as CronLockService,
      gamification,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [ReviewsController],
      providers: [
        { provide: ReviewsService, useValue: service },
        { provide: AppLoggerService, useValue: { error: jest.fn(), log: jest.fn() } },
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(RateLimitGuard)
      .useValue(open)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function call(method: string, path: string, as: Caller, body?: Json): Promise<Answer> {
    caller = as;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json()) as Json;
    return { status: res.status, code: json['code'], json };
  }

  interface Scene {
    reviewer: Caller;
    reviewId: string;
  }

  /**
   * A consumer with 30 points who bought a bag at a shop and reviewed it over
   * HTTP: the review is public and the account holds 40 points.
   */
  async function reviewed(): Promise<Scene> {
    const reviewer = new Types.ObjectId();
    const establishment = new Types.ObjectId();
    const order = new Types.ObjectId();
    await db()
      .collection('users')
      .insertOne({
        _id: reviewer,
        email: `rim-${reviewer.toHexString()}@lac.tn`,
        firstName: 'Rim',
        lastName: 'Ben Salah',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
      });
    await db().collection('establishments').insertOne({
      _id: establishment,
      name: 'Boulangerie Lac',
      ownerId: new Types.ObjectId(),
      status: 'active',
    });
    await db()
      .collection('orders')
      .insertOne({
        _id: order,
        orderNumber: `ORD-${order.toHexString()}`,
        customerId: reviewer,
        establishmentId: establishment,
        status: OrderStatus.PICKED_UP,
        items: [],
      });
    await db().collection('loyaltyaccounts').insertOne({
      userId: reviewer,
      totalPoints: 30,
      availablePoints: 30,
      lifetimePointsEarned: 30,
      totalOrdersCount: 1,
      currentTier: 'Bronze',
      badges: [],
      pointsHistory: [],
      isActive: true,
      joinedAt: new Date(),
    });

    const as: Caller = { userId: reviewer.toHexString(), role: UserRole.CONSUMER };
    const created = await call('POST', '/reviews', as, {
      type: 'order',
      establishmentId: establishment.toHexString(),
      orderId: order.toHexString(),
      overallRating: 2,
      tags: ['value'],
    });
    expect(created.status).toBe(201);
    const reviewId = String((created.json['data'] as Json)['_id']);
    expect(await pointsOf(as)).toEqual(PAID);
    return { reviewer: as, reviewId };
  }

  /** The figures the review points moved, and the review rows on the ledger. */
  async function pointsOf(reviewer: Caller): Promise<Json> {
    const doc = (await db()
      .collection('loyaltyaccounts')
      .findOne({ userId: new Types.ObjectId(reviewer.userId) })) as Json | null;
    const history = (doc?.['pointsHistory'] ?? []) as Json[];
    const tracking = (doc?.['reviewTracking'] ?? {}) as Json;
    return {
      availablePoints: doc?.['availablePoints'],
      totalPoints: doc?.['totalPoints'],
      lifetimePointsEarned: doc?.['lifetimePointsEarned'],
      reviewRows: history.filter(r => r['reasonCode'] === 'REVIEW_SUBMITTED').length,
      totalReviewPoints: tracking['totalReviewPoints'],
    };
  }

  const PAID = {
    availablePoints: 40,
    totalPoints: 40,
    lifetimePointsEarned: 40,
    reviewRows: 1,
    totalReviewPoints: 10,
  };

  const statusOf = async (reviewId: string): Promise<unknown> => {
    const doc = await db()
      .collection('reviews')
      .findOne({ _id: new Types.ObjectId(reviewId) });
    return doc?.['status'];
  };

  /** The four routes, as the admin reviews page (and bulk moderation) call them. */
  const ROUTES: Array<[string, (reviewId: string) => [string, string, Json | undefined]]> = [
    ['GET /reviews/moderation/pending', () => ['GET', '/reviews/moderation/pending', undefined]],
    ['GET /reviews/moderation/flagged', () => ['GET', '/reviews/moderation/flagged', undefined]],
    [
      'PATCH /reviews/:id/moderate',
      id => ['PATCH', `/reviews/${id}/moderate`, { status: ReviewStatus.FLAGGED }],
    ],
    [
      'POST /reviews/bulk/moderate',
      id => ['POST', '/reviews/bulk/moderate', { reviewIds: [id], action: 'flag' }],
    ],
  ];

  describe('the admin reviews page, as a moderator', () => {
    it.each(ROUTES)('%s: 200', async (_label, route) => {
      const { reviewId } = await reviewed();
      const [method, path, body] = route(reviewId);

      const a = await call(method, path, someone(UserRole.MODERATOR), body);

      expect(a.status).toBe(200);
    });

    it('works a flag end to end: flagged, listed under flagged, then approved', async () => {
      const { reviewId } = await reviewed();
      const moderator = someone(UserRole.MODERATOR);

      const flag = await call('PATCH', `/reviews/${reviewId}/moderate`, moderator, {
        status: ReviewStatus.FLAGGED,
        moderationReason: 'Reported by a customer',
      });
      expect(flag.status).toBe(200);
      const flagged = await call('GET', '/reviews/moderation/flagged?limit=100', moderator);
      const ids = (flagged.json['data'] as Json[]).map(r => String(r['_id']));
      expect(ids).toContain(reviewId);

      const approve = await call('PATCH', `/reviews/${reviewId}/moderate`, moderator, {
        status: ReviewStatus.APPROVED,
      });
      expect(approve.status).toBe(200);
      expect(await statusOf(reviewId)).toBe(ReviewStatus.APPROVED);
    });

    it('an administrator keeps every one of them', async () => {
      const { reviewId } = await reviewed();
      const admin = someone(UserRole.ADMIN);

      for (const [, route] of ROUTES) {
        const [method, path, body] = route(reviewId);
        expect((await call(method, path, admin, body)).status).toBe(200);
      }
    });
  });

  describe('everyone else is still refused, and nothing changes', () => {
    const OTHERS = [
      UserRole.CONSUMER,
      UserRole.MERCHANT,
      UserRole.LOCATION_MANAGER,
      UserRole.DRIVER,
    ];

    it.each(OTHERS.flatMap(role => ROUTES.map(([label, route]) => [role, label, route] as const)))(
      'a %s on %s: 403 FORBIDDEN',
      async (role, _label, route) => {
        const { reviewId } = await reviewed();
        const [method, path, body] = route(reviewId);

        const a = await call(method, path, someone(role), body);

        expect({ status: a.status, code: a.code }).toEqual({ status: 403, code: 'FORBIDDEN' });
        expect(await statusOf(reviewId)).toBe(ReviewStatus.APPROVED);
      },
    );

    it('a moderator cannot delete a review: hiding or rejecting it is their tool', async () => {
      const { reviewId } = await reviewed();

      const a = await call('DELETE', `/reviews/${reviewId}`, someone(UserRole.MODERATOR));

      expect({ status: a.status, code: a.code }).toEqual({ status: 403, code: 'FORBIDDEN' });
    });
  });

  describe('the review points stay, whatever moderation decides', () => {
    it.each([ReviewStatus.REJECTED, ReviewStatus.HIDDEN, ReviewStatus.SPAM, ReviewStatus.FLAGGED])(
      'a moderator sets the review %s: the points are kept',
      async status => {
        const { reviewer, reviewId } = await reviewed();

        const a = await call(
          'PATCH',
          `/reviews/${reviewId}/moderate`,
          someone(UserRole.MODERATOR),
          {
            status,
          },
        );

        expect(a.status).toBe(200);
        expect(await statusOf(reviewId)).toBe(status);
        expect(await pointsOf(reviewer)).toEqual(PAID);
      },
    );

    it.each(['reject', 'spam'])('bulk %s: the points are kept', async action => {
      const { reviewer, reviewId } = await reviewed();

      const a = await call('POST', '/reviews/bulk/moderate', someone(UserRole.MODERATOR), {
        reviewIds: [reviewId],
        action,
      });

      expect((a.json['data'] as Json)['processed']).toBe(1);
      expect(await pointsOf(reviewer)).toEqual(PAID);
    });

    it('an administrator deletes the review: the points are kept', async () => {
      const { reviewer, reviewId } = await reviewed();

      const a = await call('DELETE', `/reviews/${reviewId}`, someone(UserRole.ADMIN));

      expect(a.status).toBe(200);
      expect(await pointsOf(reviewer)).toEqual(PAID);
    });

    it('a review written again after a deletion is not paid a second time', async () => {
      const { reviewer, reviewId } = await reviewed();
      const review = await db()
        .collection('reviews')
        .findOne({ _id: new Types.ObjectId(reviewId) });
      expect((await call('DELETE', `/reviews/${reviewId}`, reviewer)).status).toBe(200);

      const again = await call('POST', '/reviews', reviewer, {
        type: 'order',
        establishmentId: String(review?.['establishmentId']),
        orderId: String(review?.['orderId']),
        overallRating: 5,
      });

      expect(again.status).toBe(201);
      expect(await pointsOf(reviewer)).toEqual(PAID);
    });
  });
});
