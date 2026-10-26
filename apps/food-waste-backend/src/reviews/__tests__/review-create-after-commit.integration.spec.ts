/**
 * A saved review is answered as saved, whatever fails after its commit, over
 * real HTTP against a real MongoDB replica set: its `review.created` event
 * (L1-12), or the read that returns it with the reviewer and the shop.
 *
 * The read: tried twice. When both fail, the committed review is answered
 * as written, with `reviewerId` and `establishmentId` null where the read
 * would have put the reviewer and the shop. The one client that creates a
 * review (mobile `reviewsService.createReview`, from `ReviewModal` and the
 * offline queue) reads only that the call succeeded; the web creates none.
 * Before, a failed read answered 500 `REVIEWS_LOAD_FAILED` for a review that
 * was committed and paid, and the app offered to try again.
 *
 * The event is published after the commit, on `EventBusService` over
 * EventEmitter2, in process. A listener registered by `@OnEvent` cannot fail
 * the publish: Nest wraps it in an async try/catch (`suppressErrors`
 * defaults to true, @nestjs/event-emitter 3.1.0,
 * `EventSubscribersLoader.wrapFunctionInTryCatchBlocks`). A listener added
 * on the emitter directly is called synchronously by `emit`, and its throw
 * reaches the caller; so would any failure of the bus itself. Before the fix
 * that turned the committed review into 500 `REVIEW_FAILED`, which the app
 * reads as "try again".
 *
 * Real: the validation pipe, `ReviewsController`, `ReviewsService` and its
 * transaction, `EventBusService`, EventEmitter2, `CorrelationIdMiddleware`.
 * Stubbed: the logger (to read what it was given), the auth guards.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CorrelationIdMiddleware } from '../../common/middleware/correlation-id.middleware';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { AppLoggerService } from '../../common/services/logger.service';
import { RateLimitGuard } from '../../common/validators/RateLimitGuard';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { ReviewsController } from '../reviews.controller';
import { ReviewsService } from '../reviews.service';
import { ReviewSchema, type ReviewDocument } from '../schemas/review.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

describe('A saved review is answered as saved, whatever fails after the commit (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let reviewModel: Model<ReviewDocument>;
  let app: INestApplication;
  let base: string;
  let callerId: string;
  const emitter = new EventEmitter2();
  const appLogger = { error: jest.fn(), log: jest.fn(), warn: jest.fn() };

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
      dbName: `review_created_event_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      autoIndex: false,
    });
    await connection.asPromise();
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<ReviewDocument>;
    const orderModel = connection.model('Order', OrderSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);
    const offerModel = connection.model('Offer', OfferSchema);
    for (const name of ['reviews', 'orders', 'establishments', 'users', 'offers']) {
      await connection.createCollection(name);
    }

    const service = new ReviewsService(
      reviewModel as never,
      orderModel as never,
      establishmentModel as never,
      userModel as never,
      offerModel as never,
      {} as ConfigService,
      new EventBusService(emitter),
      appLogger as unknown as AppLoggerService,
      {} as CronLockService,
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
    // As AppModule applies it to every route.
    const correlation = new CorrelationIdMiddleware();
    app.use(correlation.use.bind(correlation));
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

  afterEach(() => {
    emitter.removeAllListeners();
    appLogger.error.mockReset();
    jest.restoreAllMocks();
  });

  /** A consumer, a shop, and a picked-up order of it to review. */
  async function scene(): Promise<{ establishmentId: string; orderId: string }> {
    const owner = new Types.ObjectId();
    const reviewer = new Types.ObjectId();
    const establishment = new Types.ObjectId();
    const order = new Types.ObjectId();
    await db()
      .collection('users')
      .insertMany([
        {
          _id: owner,
          email: `o-${owner.toHexString()}@lac.tn`,
          role: UserRole.MERCHANT,
          status: UserStatus.ACTIVE,
        },
        {
          _id: reviewer,
          email: `r-${reviewer.toHexString()}@lac.tn`,
          role: UserRole.CONSUMER,
          status: UserStatus.ACTIVE,
        },
      ]);
    await db()
      .collection('establishments')
      .insertOne({ _id: establishment, name: 'Boulangerie Lac', ownerId: owner, status: 'active' });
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
    callerId = reviewer.toHexString();
    return { establishmentId: establishment.toHexString(), orderId: order.toHexString() };
  }

  async function post(body: Json, correlationId: string): Promise<{ status: number; json: Json }> {
    const res = await fetch(`${base}/reviews`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    });
    return { status: res.status, json: (await res.json()) as Json };
  }

  it('a listener that throws: 201 with the review, the review stays, the failure is logged with the correlation id', async () => {
    const s = await scene();
    emitter.on('review.created', () => {
      throw new Error('listener down');
    });

    const r = await post(
      { type: 'order', establishmentId: s.establishmentId, orderId: s.orderId, overallRating: 4 },
      'corr-review-event-1',
    );

    expect(r.status).toBe(201);
    expect((r.json['data'] as Json)['overallRating']).toBe(4);
    const stored = await db()
      .collection('reviews')
      .find({ orderId: new Types.ObjectId(s.orderId) })
      .toArray();
    expect(stored).toHaveLength(1);
    const order = await db()
      .collection('orders')
      .findOne({ _id: new Types.ObjectId(s.orderId) });
    expect(order?.['isRated']).toBe(true);

    expect(appLogger.error).toHaveBeenCalledTimes(1);
    const [message, trace, context, metadata] = appLogger.error.mock.calls[0] as [
      string,
      unknown,
      string,
      Json,
    ];
    expect({ message, trace: (trace as Error).message, context, metadata }).toEqual({
      message: `Review ${String(stored[0]?._id)} saved, but its review.created event failed`,
      trace: 'listener down',
      context: 'ReviewService.Events',
      metadata: { correlationId: 'corr-review-event-1', reviewId: String(stored[0]?._id) },
    });
  });

  it('a listener that succeeds: 201, nothing logged', async () => {
    const s = await scene();
    const heard: unknown[] = [];
    emitter.on('review.created', (payload: unknown) => heard.push(payload));

    const r = await post(
      { type: 'order', establishmentId: s.establishmentId, orderId: s.orderId, overallRating: 5 },
      'corr-review-event-2',
    );

    expect(r.status).toBe(201);
    expect(heard).toHaveLength(1);
    expect(appLogger.error).not.toHaveBeenCalled();
  });

  describe('the read that returns the review fails after the commit', () => {
    /**
     * Fails the next `times` reads of the created review with its reviewer
     * and shop, and only those: the transaction's own aggregate (the shop's
     * figures) runs untouched, so the review is committed first.
     */
    const failTheRead = (times: number, how: 'throws' | 'finds nothing'): jest.SpyInstance => {
      const aggregate = reviewModel.aggregate.bind(reviewModel);
      let left = times;
      return jest.spyOn(reviewModel, 'aggregate').mockImplementation(((pipeline: unknown[]) => {
        const isTheRead = JSON.stringify(pipeline).includes('_reviewerDoc');
        if (!isTheRead || left === 0) {
          return aggregate(pipeline as never);
        }
        left -= 1;
        return {
          exec: async () => {
            await Promise.resolve();
            if (how === 'throws') {
              throw new Error('read timed out');
            }
            return [];
          },
        };
      }) as never);
    };

    const body = (s: { establishmentId: string; orderId: string }): Json => ({
      type: 'order',
      establishmentId: s.establishmentId,
      orderId: s.orderId,
      overallRating: 4,
    });

    it('once: read again, answered with the reviewer and the shop, nothing logged', async () => {
      const s = await scene();
      const spy = failTheRead(1, 'throws');

      const r = await post(body(s), 'corr-review-read-1');

      expect(r.status).toBe(201);
      const data = r.json['data'] as Json;
      expect((data['establishmentId'] as Json)['name']).toBe('Boulangerie Lac');
      expect(data['reviewerId']).toEqual(expect.objectContaining({ _id: callerId }));
      expect(
        spy.mock.calls.filter(([p]) => JSON.stringify(p).includes('_reviewerDoc')),
      ).toHaveLength(2);
      expect(appLogger.error).not.toHaveBeenCalled();
    });

    it.each(['throws', 'finds nothing'] as const)(
      'twice (%s): 201 with the committed review, reviewer and shop null, logged with the correlation id',
      async how => {
        const s = await scene();
        failTheRead(2, how);

        const r = await post(body(s), 'corr-review-read-2');

        expect(r.status).toBe(201);
        const stored = await db()
          .collection('reviews')
          .find({ orderId: new Types.ObjectId(s.orderId) })
          .toArray();
        expect(stored).toHaveLength(1);
        const reviewId = String(stored[0]?._id);
        const data = r.json['data'] as Json;
        expect({
          _id: String(data['_id']),
          orderId: String(data['orderId']),
          overallRating: data['overallRating'],
          status: data['status'],
          reviewerId: data['reviewerId'],
          establishmentId: data['establishmentId'],
        }).toEqual({
          _id: reviewId,
          orderId: s.orderId,
          overallRating: 4,
          status: 'approved',
          reviewerId: null,
          establishmentId: null,
        });
        expect(appLogger.error).toHaveBeenCalledTimes(1);
        const [message, , context, metadata] = appLogger.error.mock.calls[0] as [
          string,
          unknown,
          string,
          Json,
        ];
        expect({ message, context, metadata }).toEqual({
          message: `Review ${reviewId} saved, but reading it back failed twice; answered as written`,
          context: 'ReviewService.Create',
          metadata: { correlationId: 'corr-review-read-2', reviewId },
        });
      },
    );
  });
});
