/**
 * A review is stars plus highlight chips, nothing else (owner, 2026-10-24),
 * over real HTTP against a real MongoDB replica set.
 *
 * Through the real validation pipe, `ReviewsController`, `ReviewsService`
 * (its transaction), `GamificationService` and `LoyaltyService` (the points
 * ledger), `ReviewEventListener` and `ReviewOwnerNotifier`. Stubbed at the
 * boundary only: the notification queue (the queued notice is captured; the
 * email itself is covered by review-owner-notification.integration.spec.ts),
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
import { ReviewOwnerNotifier } from '../review-owner-notifier.service';
import { ReviewsController } from '../reviews.controller';
import { ReviewsService } from '../reviews.service';
import { ReviewSchema, ReviewStatus } from '../schemas/review.schema';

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
    const gamification = new (GamificationService as unknown as Ctor<GamificationService>)(
      accounts,
      {},
      {},
      loyalty,
      {},
      {},
    );
    const notifier = new ReviewOwnerNotifier(
      reviewModel as never,
      establishmentModel as never,
      userModel as never,
      {
        queueNotification: async (request: ISendNotificationRequest) => {
          queued.push(request);
          await Promise.resolve();
        },
      } as unknown as NotificationService,
      { get: () => 'https://toofreshtowaste.com' } as unknown as ConfigService,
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

    it('an offer that does not exist: 404 OFFER_NOT_FOUND', async () => {
      const s = await scene();

      const a = await post(
        minimal(s, {
          type: 'offer',
          orderId: undefined,
          offerId: new Types.ObjectId().toHexString(),
        }),
      );

      expect({ status: a.status, code: a.code }).toEqual({ status: 404, code: 'OFFER_NOT_FOUND' });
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

      const a = await post(minimal(s, { type: 'establishment', orderId: undefined }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 403,
        code: 'REVIEW_OWN_ESTABLISHMENT',
      });
      expect(await db().collection('reviews').countDocuments({ reviewerId: owner })).toBe(0);
      await nothingWritten(s);
    });

    it("an offer review, with no order, of another shop's offer: 400 REVIEW_OFFER_MISMATCH", async () => {
      const s = await scene();
      const elsewhere = await otherShop();

      const a = await post(
        minimal(s, { type: 'offer', orderId: undefined, offerId: elsewhere.offerId }),
      );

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
  });

  describe('one review per thing reviewed, by its type', () => {
    it('an order review needs the order', async () => {
      const s = await scene();
      const a = await post(minimal(s, { orderId: undefined }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_ORDER_REQUIRED',
      });
      expect(await reviewsBy(s)).toHaveLength(0);
    });

    it('an offer review needs the offer', async () => {
      const s = await scene();
      const a = await post(minimal(s, { type: 'offer', orderId: undefined }));

      expect({ status: a.status, code: a.code }).toEqual({
        status: 400,
        code: 'REVIEW_OFFER_REQUIRED',
      });
    });

    it('an offer reviewed twice without an order is refused the second time; another offer is not', async () => {
      const s = await scene();
      const secondOffer = new Types.ObjectId();
      await db()
        .collection('offers')
        .insertOne({ _id: secondOffer, establishmentId: new Types.ObjectId(s.establishmentId) });
      const offerReview = (offerId: string): Json =>
        minimal(s, { type: 'offer', orderId: undefined, offerId });

      expect((await post(offerReview(s.offerId))).status).toBe(201);
      const again = await post(offerReview(s.offerId));
      expect({ status: again.status, code: again.code }).toEqual({
        status: 409,
        code: 'REVIEW_ALREADY_EXISTS',
      });
      expect((await post(offerReview(secondOffer.toHexString()))).status).toBe(201);
      expect(await reviewsBy(s)).toHaveLength(2);
    });

    it('a shop review and an offer review of the same shop are different things: both accepted, each once', async () => {
      const s = await scene();
      const shopReview = minimal(s, { type: 'establishment', orderId: undefined });
      const offerReview = minimal(s, { type: 'offer', orderId: undefined, offerId: s.offerId });

      expect((await post(shopReview)).status).toBe(201);
      expect((await post(offerReview)).status).toBe(201);
      expect((await post(shopReview)).status).toBe(409);
      expect((await post(offerReview)).status).toBe(409);
      expect(await reviewsBy(s)).toHaveLength(2);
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
