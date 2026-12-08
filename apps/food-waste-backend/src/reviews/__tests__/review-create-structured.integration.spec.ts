/**
 * A review is stars plus highlight chips, nothing else (owner, 2026-10-24),
 * over real HTTP against a real MongoDB replica set.
 *
 * Through the real validation pipe, `ReviewsController`, `ReviewsService`
 * (its transaction), `GamificationService` and `LoyaltyService` (the points
 * ledger), `ReviewEventListener` and `ReviewOwnerNotifier`. Stubbed at the
 * boundary only: the notice queue (its job runs at once) and the send (what it
 * would send is captured; the email itself is covered by
 * review-owner-notification.integration.spec.ts),
 * the leaderboard cache and the event bus transport (it hands the event to
 * the real listener, as EventEmitter2 does).
 *
 * - Old app versions still send `comment`, `detailedRatings` and
 *   `isRecommended`. They are accepted and ignored: nothing the client wrote
 *   is stored, and the derived fields follow the rating and the highlights.
 * - Highlights are a closed set; `title`, `images`, `reviewerLocation` and
 *   `metadata` are refused.
 * - No word filter: a review is public the moment it is written, the
 *   merchant is told once, in their language, and the reviewer is paid the
 *   review points whether or not any text came with it.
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
import {
  ReviewEventListener,
  type ReviewCreatedEvent,
} from '../../listeners/review-event.listener';
import { LoyaltyService } from '../../loyalty/loyalty.service';
import { LoyaltyAccountSchema } from '../../loyalty/schemas/loyalty-account.schema';
import { GamificationService } from '../../loyalty/services/gamification.service';
import type { LeaderboardNotificationService } from '../../loyalty/services/leaderboard-notification.service';
import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import type { NotificationService } from '../../notifications/services/notification.service';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { VotingCycleSchema } from '../../voting/schemas/voting-cycle.schema';
import { ReviewOwnerNotifier, type ReviewOwnerNoticeJob } from '../review-owner-notifier.service';
import { ReviewsController } from '../reviews.controller';
import { ReviewsService } from '../reviews.service';
import {
  ONE_LIVE_REVIEW_PER_ORDER_INDEX,
  ReviewSchema,
  ReviewStatus,
} from '../schemas/review.schema';

import type { Queue } from 'bull';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;
type Ctor<T> = new (...args: unknown[]) => T;

/** Any call on a side channel nobody reads here is a no-op. */
const sideChannel = <T>(): T =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as unknown as T;

/** What the mobile review sheet has always sent, old comment included. */
const OLD_APP_COMMENT = 'Delicious food and Great value! Really enjoyed this surprise bag.';

describe('Creating a review: stars and highlights only (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let callerId: string;
  let service: ReviewsService;
  const queued: ISendNotificationRequest[] = [];

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: callerId, email: 'rim@test.tn', role: UserRole.CONSUMER };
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
      dbName: `review_create_structured_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      // Fixtures are written raw; the unique order indexes would refuse them.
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
    // The one index this suite needs as production has it: one live review per order.
    await db()
      .collection('reviews')
      .createIndex(ONE_LIVE_REVIEW_PER_ORDER_INDEX.fields, ONE_LIVE_REVIEW_PER_ORDER_INDEX.options);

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
    // The notice job runs as soon as it is queued; what it would send is captured.
    const notifier: ReviewOwnerNotifier = new ReviewOwnerNotifier(
      reviewModel as never,
      establishmentModel as never,
      userModel as never,
      {
        sendNotification: async (request: ISendNotificationRequest) => {
          queued.push(request);
          await Promise.resolve();
          return { success: true };
        },
      } as unknown as NotificationService,
      { get: () => 'https://toofreshtowaste.com' } as unknown as ConfigService,
      {
        add: async (_name: string, job: { reviewId: string }) => {
          await notifier.deliver(job.reviewId);
        },
      } as unknown as Queue<ReviewOwnerNoticeJob>,
    );
    const listener = new (ReviewEventListener as unknown as Ctor<ReviewEventListener>)(notifier);
    const eventBus = {
      emit: async (name: string, payload: unknown) => {
        if (name === 'review.created') {
          await listener.handleReviewCreatedEventLegacy(payload as ReviewCreatedEvent);
        }
      },
    } as unknown as EventBusService;

    service = new ReviewsService(
      reviewModel as never,
      orderModel as never,
      establishmentModel as never,
      userModel as never,
      offerModel as never,
      {} as ConfigService,
      eventBus,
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

  interface Scene {
    establishmentId: string;
    orderId: string;
    offerId: string;
    reviewerId: string;
  }

  /**
   * A consumer with a loyalty account, an order of the shop's offer (picked up
   * unless `order_` says otherwise), the shop and its owner.
   */
  async function scene(ownerLanguage = 'fr', order_: Json = {}): Promise<Scene> {
    queued.length = 0;
    const owner = new Types.ObjectId();
    const reviewer = new Types.ObjectId();
    const establishment = new Types.ObjectId();
    const offer = new Types.ObjectId();
    const order = new Types.ObjectId();
    await db()
      .collection('users')
      .insertMany([
        {
          _id: owner,
          email: `owner-${owner.toHexString()}@lac.tn`,
          role: UserRole.MERCHANT,
          status: UserStatus.ACTIVE,
          preferences: { language: ownerLanguage },
        },
        {
          _id: reviewer,
          email: `rim-${reviewer.toHexString()}@lac.tn`,
          firstName: 'Rim',
          lastName: 'Ben Salah',
          role: UserRole.CONSUMER,
          status: UserStatus.ACTIVE,
        },
      ]);
    await db().collection('establishments').insertOne({
      _id: establishment,
      name: 'Boulangerie Lac',
      ownerId: owner,
      status: 'active',
    });
    await db().collection('offers').insertOne({ _id: offer, establishmentId: establishment });
    await db()
      .collection('orders')
      .insertOne({
        _id: order,
        orderNumber: `ORD-${order.toHexString()}`,
        customerId: reviewer,
        establishmentId: establishment,
        status: OrderStatus.PICKED_UP,
        items: [{ offerId: offer, offerTitle: 'Panier', quantity: 1 }],
        ...order_,
      });
    await db()
      .collection('loyaltyaccounts')
      .insertOne({
        userId: reviewer,
        totalPoints: 30,
        availablePoints: 30,
        lifetimePointsEarned: 30,
        totalOrdersCount: 1,
        totalBagsSaved: 1,
        currentTier: 'Bronze',
        badges: [],
        pointsHistory: [
          {
            amount: 30,
            type: 'earned',
            reason: 'Order pickup completed - 1 bag(s)',
            reasonCode: 'ORDER_PICKUP',
            orderId: order,
            bagCount: 1,
            createdAt: new Date(),
          },
        ],
        isActive: true,
        joinedAt: new Date(),
      });
    callerId = reviewer.toHexString();
    return {
      establishmentId: establishment.toHexString(),
      orderId: order.toHexString(),
      offerId: offer.toHexString(),
      reviewerId: reviewer.toHexString(),
    };
  }

  async function post(body: Json): Promise<{ status: number; code: unknown; json: Json }> {
    const res = await fetch(`${base}/reviews`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });
    const json = (await res.json()) as Json;
    return { status: res.status, code: json['code'], json };
  }

  const storedReviews = async (s: Scene): Promise<Json[]> => {
    const docs = await db()
      .collection('reviews')
      .find({ orderId: new Types.ObjectId(s.orderId) })
      .toArray();
    return docs as unknown as Json[];
  };

  const account = async (s: Scene): Promise<Json> => {
    const doc = await db()
      .collection('loyaltyaccounts')
      .findOne({ userId: new Types.ObjectId(s.reviewerId) });
    return (doc ?? {}) as Json;
  };

  const reviewRows = async (s: Scene): Promise<Json[]> => {
    const history = ((await account(s))['pointsHistory'] ?? []) as Json[];
    return history.filter(r => r['reasonCode'] === 'REVIEW_SUBMITTED');
  };

  /** The stored detailed ratings, without the `_id` Mongoose gives the sub-document. */
  const ratingsOf = (review: Json | undefined): Json => {
    const { _id: _ignored, ...ratings } = (review?.['detailedRatings'] ?? {}) as Json;
    return ratings;
  };

  const minimal = (s: Scene, over: Json = {}): Json => ({
    type: 'order',
    establishmentId: s.establishmentId,
    orderId: s.orderId,
    overallRating: 5,
    tags: ['food', 'value'],
    ...over,
  });

  describe('an old app version, sending what it always sent', () => {
    it('is accepted; the comment is not stored and the derived fields follow the rating and highlights', async () => {
      const s = await scene();
      const a = await post({
        ...minimal(s, { offerId: s.offerId, overallRating: 5 }),
        comment: OLD_APP_COMMENT,
        // A client claiming a different score and no recommendation is not believed.
        detailedRatings: { foodQuality: 1, serviceQuality: 2 },
        isRecommended: false,
      });

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['comment']).toBeUndefined();
      expect(review?.['title']).toBeUndefined();
      expect(review?.['tags']).toEqual(['food', 'value']);
      expect(ratingsOf(review)).toEqual({ foodQuality: 5, valueForMoney: 5 });
      expect(review?.['isRecommended']).toBe(true);
      expect(review?.['status']).toBe(ReviewStatus.APPROVED);
      expect(review?.['sentimentAnalysis']).toBeUndefined();
      expect((review?.['moderationInfo'] as Json)['manualModerationRequired']).toBe(false);
    });

    it('a low rating is not a recommendation, whatever the client says', async () => {
      const s = await scene();
      const a = await post({ ...minimal(s, { overallRating: 2 }), isRecommended: true });

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['isRecommended']).toBe(false);
      expect(ratingsOf(review)).toEqual({ foodQuality: 2, valueForMoney: 2 });
    });

    it('text the old word filter held back (a link, "buy") is public at once, and not stored', async () => {
      const s = await scene();
      const a = await post({
        ...minimal(s),
        comment: 'Great deal, buy here http://spam.example and call 55123456',
      });

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['status']).toBe(ReviewStatus.APPROVED);
      expect(review?.['comment']).toBeUndefined();
      expect((review?.['moderationInfo'] as Json)['autoModerationFlags'] ?? []).toEqual([]);
    });
  });

  describe('the current app: stars and highlights, no text', () => {
    it('is public, pays the review points once, and tells the merchant in their language', async () => {
      const s = await scene('fr');
      const a = await post(minimal(s));

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['status']).toBe(ReviewStatus.APPROVED);
      expect(await reviewRows(s)).toHaveLength(1);
      expect(await account(s)).toMatchObject({
        availablePoints: 40,
        lifetimePointsEarned: 40,
        totalPoints: 40,
      });
      expect(queued).toHaveLength(1);
      expect(queued[0]?.payload.title).toBe('Nouvel avis 5/5 pour « Boulangerie Lac »');
      expect(queued[0]?.payload.body).toContain(
        '« Nourriture délicieuse et Bon rapport qualité-prix ! J’ai vraiment apprécié ce panier surprise. »',
      );
    });

    it('a rating with no highlight is accepted: no detailed ratings, no tags, still paid', async () => {
      const s = await scene('ar');
      const a = await post(minimal(s, { tags: [], overallRating: 3 }));

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['tags']).toEqual([]);
      expect(ratingsOf(review)).toEqual({});
      expect(review?.['isRecommended']).toBe(false);
      expect(await reviewRows(s)).toHaveLength(1);
      expect(queued[0]?.payload.body).toContain('«تجربة مقبولة. كانت السلة جيدة إجمالًا.»');
    });

    it('a highlight picked twice counts once', async () => {
      const s = await scene();
      const a = await post(minimal(s, { tags: ['eco', 'eco', 'pickup'] }));

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['tags']).toEqual(['eco', 'pickup']);
      expect(ratingsOf(review)).toEqual({ sustainability: 5, pickupExperience: 5 });
    });

    it('a second review of the same order is refused as already reviewed, and pays nothing more', async () => {
      const s = await scene();
      const first = await post(minimal(s));
      expect(first.status).toBe(201);
      const again = await post(minimal(s, { overallRating: 1 }));

      expect({ status: again.status, code: again.code }).toEqual({
        status: 409,
        code: 'REVIEW_ALREADY_EXISTS',
      });
      expect(await storedReviews(s)).toHaveLength(1);
      expect(await reviewRows(s)).toHaveLength(1);
      expect(queued).toHaveLength(1);
    });
  });

  describe('one live review per order', () => {
    it('a live review of the order stored under another reviewer id still makes it reviewed', async () => {
      // An order has one customer, so its review is the order's, not the
      // reviewer's: a legacy row, or one written before an account merge,
      // still counts.
      const s = await scene();
      await db()
        .collection('reviews')
        .insertOne({
          reviewerId: new Types.ObjectId(),
          establishmentId: new Types.ObjectId(s.establishmentId),
          orderId: new Types.ObjectId(s.orderId),
          type: 'order',
          overallRating: 4,
          status: ReviewStatus.APPROVED,
          isDeleted: false,
        });

      const r = await post(minimal(s));

      expect({ status: r.status, code: r.code }).toEqual({
        status: 409,
        code: 'REVIEW_ALREADY_EXISTS',
      });
      expect(await storedReviews(s)).toHaveLength(1);
      expect(await reviewRows(s)).toHaveLength(0);
    });

    // Shapes every reader counts as a live review of the order, but which the
    // partial unique index does not reach until migration 20261026-01 runs:
    // the duplicate check must not let a second review in meanwhile.
    it.each([
      ['its orderId stored as a string', (s: Scene) => ({ orderId: s.orderId, isDeleted: false })],
      [
        'isDeleted stored as null',
        (s: Scene) => ({ orderId: new Types.ObjectId(s.orderId), isDeleted: null }),
      ],
      ['no isDeleted at all', (s: Scene) => ({ orderId: new Types.ObjectId(s.orderId) })],
    ])('a live review of the order with %s makes it reviewed', async (_label, shape) => {
      const s = await scene();
      await db()
        .collection('reviews')
        .insertOne({
          reviewerId: new Types.ObjectId(s.reviewerId),
          establishmentId: new Types.ObjectId(s.establishmentId),
          type: 'order',
          overallRating: 4,
          status: ReviewStatus.APPROVED,
          ...shape(s),
        });

      const r = await post(minimal(s));

      expect({ status: r.status, code: r.code }).toEqual({
        status: 409,
        code: 'REVIEW_ALREADY_EXISTS',
      });
      expect(
        await db()
          .collection('reviews')
          .countDocuments({ orderId: { $in: [s.orderId, new Types.ObjectId(s.orderId)] } }),
      ).toBe(1);
      expect(await reviewRows(s)).toHaveLength(0);
    });

    it('a deleted review of the order does not count: the order can be reviewed again', async () => {
      const s = await scene();
      await db()
        .collection('reviews')
        .insertOne({
          reviewerId: new Types.ObjectId(s.reviewerId),
          establishmentId: new Types.ObjectId(s.establishmentId),
          orderId: new Types.ObjectId(s.orderId),
          type: 'order',
          overallRating: 2,
          status: ReviewStatus.APPROVED,
          isDeleted: true,
        });

      expect((await post(minimal(s))).status).toBe(201);
    });

    it('many requests at once for one order: one is written and paid, every other one is told it is already reviewed', async () => {
      const s = await scene();

      const replies = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const reply = await post(minimal(s));
          return reply;
        }),
      );

      const outcomes = replies.map(r =>
        r.status === 201 ? '201' : `${r.status} ${String(r.code)}`,
      );
      expect(outcomes.sort()).toEqual(['201', ...Array(5).fill('409 REVIEW_ALREADY_EXISTS')]);
      expect(await storedReviews(s)).toHaveLength(1);
      expect(await reviewRows(s)).toHaveLength(1);
      expect(queued).toHaveLength(1);
    });
  });

  describe('what the product does not offer is refused, and nothing is written', () => {
    it.each([
      ['a highlight outside the set', { tags: ['delicious'] }],
      ['a free-text title', { title: 'Outstanding experience' }],
      ['images', { images: ['https://cdn.example/a.jpg'] }],
      ['a reviewer location', { reviewerLocation: 'Tunis' }],
      ['free metadata', { metadata: { deviceType: 'mobile' } }],
      ['a half star', { overallRating: 4.5 }],
      ['no rating', { overallRating: undefined }],
    ])('%s', async (_label, over) => {
      const s = await scene();
      const a = await post(minimal(s, over));

      expect(a.status).toBe(400);
      expect(await storedReviews(s)).toHaveLength(0);
      expect(await reviewRows(s)).toHaveLength(0);
      expect(queued).toHaveLength(0);
    });
  });

  it('the order of someone else cannot be reviewed', async () => {
    const s = await scene();
    const mine = await scene();
    const a = await post(minimal(mine, { orderId: s.orderId }));

    expect({ status: a.status, code: a.code }).toEqual({
      status: 403,
      code: 'REVIEW_ORDER_NOT_YOURS',
    });
  });

  const establishmentOf = async (s: Scene): Promise<Json> => {
    const doc = await db()
      .collection('establishments')
      .findOne({ _id: new Types.ObjectId(s.establishmentId) });
    return (doc ?? {}) as Json;
  };

  describe("the establishment's rating follows its public reviews", () => {
    it('a new review moves averageRating and totalReviews to the approved, live reviews of the shop', async () => {
      const s = await scene();
      const shop = new Types.ObjectId(s.establishmentId);
      // Stale figures the recompute must overwrite, not add to.
      await db()
        .collection('establishments')
        .updateOne({ _id: shop }, { $set: { averageRating: 1, totalReviews: 40 } });
      const prior = (overallRating: number, over: Json = {}): Json => ({
        establishmentId: shop,
        reviewerId: new Types.ObjectId(),
        type: 'establishment',
        overallRating,
        status: ReviewStatus.APPROVED,
        isDeleted: false,
        ...over,
      });
      await db()
        .collection('reviews')
        .insertMany([
          prior(4),
          prior(4),
          // None of these count: held by moderation, deleted, another shop.
          prior(1, { status: ReviewStatus.PENDING }),
          prior(1, { status: ReviewStatus.REJECTED }),
          prior(1, { isDeleted: true }),
          prior(1, { establishmentId: new Types.ObjectId() }),
        ]);

      const a = await post(minimal(s, { overallRating: 5 }));

      expect(a.status).toBe(201);
      // (4 + 4 + 5) / 3 = 4.333..., stored to two decimals.
      expect(await establishmentOf(s)).toMatchObject({ averageRating: 4.33, totalReviews: 3 });
    });

    it('the first review of a shop sets its rating to that review', async () => {
      const s = await scene();

      const a = await post(minimal(s, { overallRating: 2 }));

      expect(a.status).toBe(201);
      expect(await establishmentOf(s)).toMatchObject({ averageRating: 2, totalReviews: 1 });
    });

    it('a refused review leaves the rating as it was', async () => {
      const s = await scene();
      expect((await post(minimal(s, { overallRating: 4 }))).status).toBe(201);

      const again = await post(minimal(s, { overallRating: 1 }));

      expect(again.status).toBe(409);
      expect(await establishmentOf(s)).toMatchObject({ averageRating: 4, totalReviews: 1 });
    });

    // A write to the shop from outside the transaction lands between the
    // transaction's start and its rating write: MongoDB refuses that write
    // (WriteConflict) and aborts the transaction. `updateEstablishmentStats`
    // logs and goes on, but the next operation or the commit carries the
    // TransientTransactionError label, so `withTransaction` runs it again:
    // the review is never committed with a rating it did not write.
    it('a concurrent write to the shop during the review: the review is written once and the rating counts it', async () => {
      const s = await scene();
      const shops = connection.model('Establishment');
      const real = shops.findByIdAndUpdate.bind(shops) as (...args: unknown[]) => unknown;
      let staged = false;
      const spy = jest.spyOn(shops, 'findByIdAndUpdate').mockImplementation(((
        ...args: unknown[]
      ) => {
        const options = args[2] as { session?: unknown } | undefined;
        if (!staged && options?.session) {
          staged = true;
          const query = real(...args) as { exec: () => Promise<unknown> };
          const exec = query.exec.bind(query);
          query.exec = async () => {
            await db()
              .collection('establishments')
              .updateOne(
                { _id: new Types.ObjectId(s.establishmentId) },
                { $set: { description: 'touched' } },
              );
            const result = await exec();
            return result;
          };
          return query;
        }
        return real(...args);
      }) as never);

      const a = await post(minimal(s, { overallRating: 3 }));
      spy.mockRestore();

      expect(staged).toBe(true);
      expect(a.status).toBe(201);
      expect(await storedReviews(s)).toHaveLength(1);
      expect(await establishmentOf(s)).toMatchObject({ averageRating: 3, totalReviews: 1 });
    });
  });

  /**
   * Every refusal `create` can give, by status and code, with nothing
   * written. The 404s matter most: the service catches every error and
   * rethrows only the HTTP ones it lists, so one dropped from that list
   * would reach the client as a 500 REVIEW_FAILED.
   */
  describe('what cannot be reviewed is refused with its own code, and nothing is written', () => {
    const nothingWritten = async (s: Scene): Promise<void> => {
      expect(await reviewsBy(s)).toHaveLength(0);
      expect(await reviewRows(s)).toHaveLength(0);
      expect((await orderOf(s))['isRated']).not.toBe(true);
      expect(queued).toHaveLength(0);
    };

    it('an order that does not exist: 404 ORDER_NOT_FOUND', async () => {
      const s = await scene();

      const a = await post(minimal(s, { orderId: new Types.ObjectId().toHexString() }));

      expect({ status: a.status, code: a.code }).toEqual({ status: 404, code: 'ORDER_NOT_FOUND' });
      await nothingWritten(s);
    });

    it('an establishment that does not exist: 404 ESTABLISHMENT_NOT_FOUND', async () => {
      const s = await scene();

      const a = await post(minimal(s, { establishmentId: new Types.ObjectId().toHexString() }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 404,
        code: 'ESTABLISHMENT_NOT_FOUND',
      });
      await nothingWritten(s);
    });

    it.each([
      UserStatus.PENDING,
      UserStatus.SUSPENDED,
      UserStatus.BLOCKED,
      UserStatus.DELETED,
      UserStatus.ANONYMIZED,
    ])('a reviewer whose account is %s: 404 REVIEWER_INACTIVE', async status => {
      const s = await scene();
      await db()
        .collection('users')
        .updateOne({ _id: new Types.ObjectId(s.reviewerId) }, { $set: { status } });

      const a = await post(minimal(s));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 404,
        code: 'REVIEWER_INACTIVE',
      });
      await nothingWritten(s);
    });

    it('a reviewer with no user row: 404 REVIEWER_INACTIVE', async () => {
      const s = await scene();
      await db()
        .collection('users')
        .deleteOne({ _id: new Types.ObjectId(s.reviewerId) });

      const a = await post(minimal(s));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 404,
        code: 'REVIEWER_INACTIVE',
      });
      await nothingWritten(s);
    });

    it.each(['pending', 'suspended', 'rejected', 'inactive'])(
      'a shop that is %s: 400 REVIEW_ESTABLISHMENT_INACTIVE',
      async status => {
        const s = await scene();
        await db()
          .collection('establishments')
          .updateOne({ _id: new Types.ObjectId(s.establishmentId) }, { $set: { status } });

        const a = await post(minimal(s));

        expect({ status: a.status, code: a.code }).toEqual({
          status: 400,
          code: 'REVIEW_ESTABLISHMENT_INACTIVE',
        });
        await nothingWritten(s);
      },
    );

    it("the shop's owner reviewing their own shop: 403 REVIEW_OWN_ESTABLISHMENT", async () => {
      const s = await scene();
      const shop = await establishmentOf(s);
      // The role guard keeps a merchant token out; this is an owner account
      // whose token says consumer, which only the service check stops.
      const owner = new Types.ObjectId(String(shop['ownerId']));
      callerId = owner.toHexString();

      const a = await post(minimal(s, { type: 'establishment' }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 403,
        code: 'REVIEW_OWN_ESTABLISHMENT',
      });
      expect(await db().collection('reviews').countDocuments({ reviewerId: owner })).toBe(0);
      await nothingWritten(s);
    });

    it("an order line whose offer is another shop's: 400 REVIEW_OFFER_MISMATCH", async () => {
      const elsewhere = await otherShop();
      const foreign = new Types.ObjectId(elsewhere.offerId);
      const s = await scene('fr', {
        items: [{ offerId: foreign, offerTitle: 'Pizza', quantity: 1 }],
      });

      const a = await post(minimal(s, { type: 'offer', offerId: elsewhere.offerId }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_OFFER_MISMATCH',
      });
      await nothingWritten(s);
    });

    // A merchant's delete only hides the offer (`isDeleted`), and the offer
    // queries skip hidden ones by default: the shop check must still see it.
    it("an order line whose offer is another shop's, since deleted by that shop: 400 REVIEW_OFFER_MISMATCH", async () => {
      const elsewhere = await otherShop();
      const foreign = new Types.ObjectId(elsewhere.offerId);
      await db()
        .collection('offers')
        .updateOne({ _id: foreign }, { $set: { isDeleted: true, deletedAt: new Date() } });
      const s = await scene('fr', {
        items: [{ offerId: foreign, offerTitle: 'Pizza', quantity: 1 }],
      });

      const a = await post(minimal(s, { type: 'offer', offerId: elsewhere.offerId }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_OFFER_MISMATCH',
      });
      await nothingWritten(s);
    });
  });

  /** Another active shop with an offer, owned by someone else. */
  async function otherShop(): Promise<{ establishmentId: string; offerId: string }> {
    const establishment = new Types.ObjectId();
    const offer = new Types.ObjectId();
    await db().collection('establishments').insertOne({
      _id: establishment,
      name: 'Pizzeria Marsa',
      ownerId: new Types.ObjectId(),
      status: 'active',
    });
    await db().collection('offers').insertOne({ _id: offer, establishmentId: establishment });
    return { establishmentId: establishment.toHexString(), offerId: offer.toHexString() };
  }

  const orderOf = async (s: Scene): Promise<Json> => {
    const doc = await db()
      .collection('orders')
      .findOne({ _id: new Types.ObjectId(s.orderId) });
    return (doc ?? {}) as Json;
  };

  const reviewsBy = async (s: Scene): Promise<Json[]> => {
    const docs = await db()
      .collection('reviews')
      .find({ reviewerId: new Types.ObjectId(s.reviewerId) })
      .toArray();
    return docs as unknown as Json[];
  };

  describe('the order and the offer must be of the establishment reviewed', () => {
    it('an order from one shop cannot review another: refused, nothing written, the order not marked rated', async () => {
      const s = await scene();
      const elsewhere = await otherShop();

      const a = await post(minimal(s, { establishmentId: elsewhere.establishmentId }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_ORDER_MISMATCH',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
      expect((await orderOf(s))['isRated']).not.toBe(true);
      expect(await reviewRows(s)).toHaveLength(0);
      expect(queued).toHaveLength(0);
      // The order can still review its own shop.
      expect((await post(minimal(s))).status).toBe(201);
    });

    it('an offer of the same shop that is not in the order is refused', async () => {
      const s = await scene();
      const otherOffer = new Types.ObjectId();
      await db()
        .collection('offers')
        .insertOne({ _id: otherOffer, establishmentId: new Types.ObjectId(s.establishmentId) });

      const a = await post(minimal(s, { offerId: otherOffer.toHexString() }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_OFFER_NOT_IN_ORDER',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
    });

    it('the offer the order bought is accepted', async () => {
      const s = await scene();
      const a = await post(minimal(s, { offerId: s.offerId }));

      expect(a.status).toBe(201);
    });

    /*
     * Owner, 2026-11-14: the order line proves the purchase, so the review is
     * taken whatever became of the offer. A merchant's delete hides it at once
     * (`isDeleted`); the archive purges it 30 days after that delete. Both
     * were a 404 OFFER_NOT_FOUND, which left the order unrateable for good.
     */
    it('an offer the order bought that its shop has since deleted is accepted', async () => {
      const s = await scene();
      await db()
        .collection('offers')
        .updateOne(
          { _id: new Types.ObjectId(s.offerId) },
          { $set: { isDeleted: true, deletedAt: new Date() } },
        );

      const a = await post(minimal(s, { type: 'offer', offerId: s.offerId }));

      expect(a.status).toBe(201);
      expect((await orderOf(s))['isRated']).toBe(true);
    });

    it('an offer the order bought that the archive has since purged is accepted', async () => {
      const gone = new Types.ObjectId();
      const s = await scene('fr', {
        items: [{ offerId: gone, offerTitle: 'Panier', quantity: 1 }],
      });

      const a = await post(minimal(s, { type: 'offer', offerId: gone.toHexString() }));

      expect(a.status).toBe(201);
      const [review] = await reviewsBy(s);
      expect(String(review?.['offerId'])).toBe(gone.toHexString());
      expect((await orderOf(s))['isRated']).toBe(true);
    });

    // Mutation: the check asks that every line is the offer, not that one is.
    it('an order of two offers: either one can be reviewed', async () => {
      const s = await scene();
      await db()
        .collection('orders')
        .updateOne({ _id: new Types.ObjectId(s.orderId) }, {
          $push: {
            items: { offerId: new Types.ObjectId(), offerTitle: 'Pain', quantity: 1 },
          },
        } as never);

      const a = await post(minimal(s, { offerId: s.offerId }));

      expect(a.status).toBe(201);
    });

    it('an order stored without lines names no offer: an offer review of it is refused', async () => {
      const s = await scene();
      await db()
        .collection('orders')
        .updateOne({ _id: new Types.ObjectId(s.orderId) }, { $unset: { items: '' } });

      const a = await post(minimal(s, { offerId: s.offerId }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_OFFER_NOT_IN_ORDER',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
    });
  });

  /**
   * A customer reviews a shop only after buying from it (owner, 2026-10-25):
   * every review names a fulfilled order of that shop, whatever its type. A
   * shop or offer review used to need no purchase at all: any active consumer
   * could rate any shop once, unverified and unpaid.
   */
  describe('a shop is reviewed only by someone who bought from it', () => {
    it.each<[string, string | undefined, boolean]>([
      ['a shop review', 'establishment', false],
      ['an offer review', 'offer', true],
      ['an order review', 'order', false],
      ['a review with no type (the DTO default)', undefined, false],
    ])('%s with no order: 400 REVIEW_ORDER_REQUIRED, nothing written', async (_l, type, offer) => {
      const s = await scene();

      const a = await post(
        minimal(s, { type, orderId: undefined, ...(offer ? { offerId: s.offerId } : {}) }),
      );

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_ORDER_REQUIRED',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
      expect(await reviewRows(s)).toHaveLength(0);
      expect(queued).toHaveLength(0);
      expect(await establishmentOf(s)).not.toHaveProperty('totalReviews');
    });

    it.each(['establishment', 'offer'])(
      'a %s review with a fulfilled order of the shop: verified, the order rated, paid',
      async type => {
        const s = await scene();

        const a = await post(minimal(s, { type, offerId: s.offerId }));

        expect(a.status).toBe(201);
        const [review] = await storedReviews(s);
        expect(review?.['type']).toBe(type);
        expect(review?.['isVerifiedPurchase']).toBe(true);
        expect((await orderOf(s))['isRated']).toBe(true);
        expect(await reviewRows(s)).toHaveLength(1);
      },
    );

    it('a shop review on an order not yet fulfilled: 400 REVIEW_ORDER_NOT_COMPLETED', async () => {
      const s = await scene('fr', { status: OrderStatus.READY_FOR_PICKUP });

      const a = await post(minimal(s, { type: 'establishment' }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_ORDER_NOT_COMPLETED',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
    });

    it('an offer review needs the offer as well as the order', async () => {
      const s = await scene();
      const a = await post(minimal(s, { type: 'offer' }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_OFFER_REQUIRED',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
    });

    it('one review per order, whatever its type: a second one of another type is refused and pays nothing', async () => {
      const s = await scene();

      expect((await post(minimal(s, { type: 'establishment' }))).status).toBe(201);
      const asOffer = await post(minimal(s, { type: 'offer', offerId: s.offerId }));
      const asOrder = await post(minimal(s, { type: 'order' }));

      expect([asOffer.code, asOrder.code]).toEqual([
        'REVIEW_ALREADY_EXISTS',
        'REVIEW_ALREADY_EXISTS',
      ]);
      expect(await reviewsBy(s)).toHaveLength(1);
      expect(await reviewRows(s)).toHaveLength(1);
    });
  });

  /**
   * Review points are paid the moment the review is written (owner,
   * 2026-10-25): in the review's own transaction. They used to be paid after
   * it committed, with no retry, so a failed award left the review standing
   * and unpaid for good.
   */
  describe('the review points are written with the review, or neither is', () => {
    it('a points write the database refuses takes the review with it: 500, nothing written, and a retry is paid', async () => {
      const s = await scene();
      // A ledger the update cannot write into: MongoDB refuses the `$push`.
      await db()
        .collection('loyaltyaccounts')
        .updateOne(
          { userId: new Types.ObjectId(s.reviewerId) },
          { $set: { reviewTracking: 'unwritable' } },
        );

      const a = await post(minimal(s));

      expect({ status: a.status, code: a.code }).toEqual({ status: 500, code: 'REVIEW_FAILED' });
      expect(await reviewsBy(s)).toHaveLength(0);
      expect(await reviewRows(s)).toHaveLength(0);
      expect((await orderOf(s))['isRated']).not.toBe(true);
      expect(await account(s)).toMatchObject({ availablePoints: 30, totalPoints: 30 });
      expect(queued).toHaveLength(0);

      // Once the ledger can be written, the same review goes through, paid.
      await db()
        .collection('loyaltyaccounts')
        .updateOne({ userId: new Types.ObjectId(s.reviewerId) }, { $unset: { reviewTracking: 1 } });
      expect((await post(minimal(s))).status).toBe(201);
      expect(await reviewRows(s)).toHaveLength(1);
      expect(await account(s)).toMatchObject({ availablePoints: 40, totalPoints: 40 });
    });

    it('a reviewer with no loyalty account yet is given one and paid with the review', async () => {
      const s = await scene();
      await db()
        .collection('loyaltyaccounts')
        .deleteOne({ userId: new Types.ObjectId(s.reviewerId) });

      const a = await post(minimal(s));

      expect(a.status).toBe(201);
      expect(await reviewRows(s)).toHaveLength(1);
      expect(await account(s)).toMatchObject({
        availablePoints: 10,
        lifetimePointsEarned: 10,
        totalPoints: 10,
        reviewTracking: { totalReviewsCount: 1, totalReviewPoints: 10 },
      });
    });

    it('the ledger records the order once, with the counters', async () => {
      const s = await scene();

      expect((await post(minimal(s))).status).toBe(201);

      const tracking = (await account(s))['reviewTracking'] as Json;
      expect(tracking).toMatchObject({ totalReviewsCount: 1, totalReviewPoints: 10 });
      expect(
        (tracking['reviewedOrderIds'] as Types.ObjectId[]).map(id => id.toHexString()),
      ).toEqual([s.orderId]);
    });
  });

  describe('a delivery order is reviewed once delivered', () => {
    it('a delivered order is accepted, verified, marked rated and pays the review points', async () => {
      const s = await scene('fr', { deliveryMode: 'delivery', status: OrderStatus.DELIVERED });

      const a = await post(minimal(s));

      expect(a.status).toBe(201);
      const [review] = await storedReviews(s);
      expect(review?.['isVerifiedPurchase']).toBe(true);
      expect((await orderOf(s))['isRated']).toBe(true);
      expect(await reviewRows(s)).toHaveLength(1);
    });

    it.each([
      OrderStatus.CONFIRMED,
      OrderStatus.DRIVER_ASSIGNED,
      OrderStatus.OUT_FOR_DELIVERY,
      OrderStatus.CANCELLED,
      OrderStatus.REFUNDED,
    ])('a delivery order still %s is refused', async status => {
      const s = await scene('fr', { deliveryMode: 'delivery', status });

      const a = await post(minimal(s));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_ORDER_NOT_COMPLETED',
      });
      expect(await reviewRows(s)).toHaveLength(0);
    });
  });

  /**
   * Every OrderStatus, decided by hand rather than read from the constant the
   * server uses (`REVIEWABLE_ORDER_STATUSES`), so a change to that constant
   * fails here. Keyed by the whole enum, so a status added later fails the
   * coverage check until someone decides it. The mobile `canReviewOrder` test
   * holds the same table.
   */
  describe('which order statuses can be reviewed, every one of them', () => {
    const CAN_REVIEW: Record<OrderStatus, boolean> = {
      [OrderStatus.PENDING]: false,
      [OrderStatus.PENDING_PAYMENT]: false,
      [OrderStatus.RESERVED]: false,
      [OrderStatus.CONFIRMED]: false,
      [OrderStatus.READY_FOR_PICKUP]: false,
      [OrderStatus.PICKED_UP]: true,
      [OrderStatus.COMPLETED]: true,
      [OrderStatus.DRIVER_ASSIGNED]: false,
      [OrderStatus.OUT_FOR_DELIVERY]: false,
      [OrderStatus.DELIVERED]: true,
      [OrderStatus.CANCELLED]: false,
      [OrderStatus.EXPIRED]: false,
      [OrderStatus.REFUNDED]: false,
    };
    const DELIVERY_ONLY = new Set<OrderStatus>([
      OrderStatus.DRIVER_ASSIGNED,
      OrderStatus.OUT_FOR_DELIVERY,
      OrderStatus.DELIVERED,
    ]);

    it('the table covers every OrderStatus', () => {
      expect(Object.keys(CAN_REVIEW).sort()).toEqual(Object.values(OrderStatus).sort());
    });

    it.each(Object.values(OrderStatus))('%s', async status => {
      const deliveryMode = DELIVERY_ONLY.has(status) ? 'delivery' : 'pickup';
      const s = await scene('fr', { status, deliveryMode });

      const a = await post(minimal(s));

      if (CAN_REVIEW[status]) {
        expect(a.status).toBe(201);
        const [review] = await storedReviews(s);
        expect(review?.['isVerifiedPurchase']).toBe(true);
        expect((await orderOf(s))['isRated']).toBe(true);
        expect(await reviewRows(s)).toHaveLength(1);
      } else {
        expect({ status: a.status, code: a.code }).toEqual({
          status: 400,
          code: 'REVIEW_ORDER_NOT_COMPLETED',
        });
        expect(await storedReviews(s)).toHaveLength(0);
        expect((await orderOf(s))['isRated']).not.toBe(true);
        expect(await reviewRows(s)).toHaveLength(0);
      }
    });
  });

  it('the review list readers get carries no comment and the highlights to write it from', async () => {
    const s = await scene();
    const a = await post(minimal(s));

    const data = a.json['data'] as Json;
    expect(data['comment']).toBeUndefined();
    expect(data['tags']).toEqual(['food', 'value']);
    expect(data['overallRating']).toBe(5);
  });

  it('trending highlights: { keyword, count } per highlight key, most picked first, public reviews of the shop only', async () => {
    const shop = new Types.ObjectId();
    const elsewhere = new Types.ObjectId();
    const now = Date.now();
    const row = (tags: string[], over: Json = {}): Json => ({
      establishmentId: shop,
      reviewerId: new Types.ObjectId(),
      overallRating: 4,
      status: ReviewStatus.APPROVED,
      isDeleted: false,
      tags,
      createdAt: new Date(now - 24 * 60 * 60 * 1000),
      ...over,
    });
    await db()
      .collection('reviews')
      .insertMany([
        row(['food', 'value']),
        // A tag from before the closed set is not a highlight.
        row(['food', 'delicious']),
        // A repeat stored by an old client counts once.
        row(['food', 'food', 'eco']),
        row(['value'], { status: ReviewStatus.PENDING }),
        row(['eco'], { isDeleted: true }),
        row(['staff'], { createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000) }),
        row(['pickup'], { establishmentId: elsewhere }),
        row([]),
      ]);

    const trending = await service.getTrendingKeywords([shop.toHexString()], 30);

    expect(trending).toEqual([
      { keyword: 'food', count: 3 },
      { keyword: 'eco', count: 1 },
      { keyword: 'value', count: 1 },
    ]);
  });
});
