/**
 * The location manager of a point votes on, reports and shares the reviews
 * of their own point, as its owner does; never another point's. Over HTTP
 * against a real MongoDB (`test/helpers/location-manager-points.ts`: one
 * owner with Sousse and Monastir, another owner with Nabeul).
 *
 * What was wrong: `POST /reviews/:id/interact`, `/report` and `/share` were
 * CONSUMER and MERCHANT only, so the manager of a point could not report an
 * abusive review of their own shop. A merchant may still act on any review
 * they can see (unchanged); a manager only on their point's, so the manager
 * of Monastir is refused (403) on a Sousse review, and one with no point on
 * every review.
 *
 * Real: ReviewsController with RolesGuard, the app's validation pipe, filter
 * and envelope; ReviewsService on the database. Stand-ins: the JWT guard
 * (`x-test-user`), the rate limiter, the event bus, logging.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/reviews/__tests__/location-manager-review-actions
 */
import type { CanActivate, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  createPointsFixture,
  headerAuthGuard,
  httpCall,
  scopeActors,
  seedPoints,
} from '../../../test/helpers/location-manager-points';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { AppLoggerService } from '../../common/services/logger.service';
import { RateLimitGuard } from '../../common/validators/RateLimitGuard';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { ReviewsController } from '../reviews.controller';
import { ReviewsService } from '../reviews.service';
import { ReviewSchema, ReviewStatus } from '../schemas/review.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

describe('a location manager acts on the reviews of their own point - HTTP, real MongoDB', () => {
  let connection: Connection;
  let reviewModel: Model<never>;
  let app: INestApplication;
  let base: string;

  const f = createPointsFixture();
  const actors = scopeActors(f);
  const reviewer = new Types.ObjectId();
  const sousseReview = new Types.ObjectId();
  const allow: CanActivate = { canActivate: () => true };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_review_actions_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<never>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);
    await seedPoints(connection, f, { subscriptionTier: 'pro' });

    const service = Object.create(ReviewsService.prototype) as ReviewsService;
    Object.assign(service, {
      reviewModel,
      establishmentModel,
      userModel,
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
      appLogger: { error: jest.fn(), warn: jest.fn(), log: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [ReviewsController],
      providers: [
        { provide: ReviewsService, useValue: service },
        { provide: AppLoggerService, useValue: { error: jest.fn(), log: jest.fn() } },
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(headerAuthGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(allow)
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

  beforeEach(async () => {
    await reviewModel.collection.deleteMany({});
    await reviewModel.collection.insertOne({
      _id: sousseReview,
      reviewerId: reviewer,
      establishmentId: f.sousse,
      orderId: new Types.ObjectId(),
      overallRating: 2,
      status: ReviewStatus.APPROVED,
      isDeleted: false,
      helpfulVoters: [],
      notHelpfulVoters: [],
      reports: [],
      responses: [],
      metrics: { helpfulCount: 0, notHelpfulCount: 0, shareCount: 0, viewCount: 0, reportCount: 0 },
      moderationInfo: { isModerated: true, manualModerationRequired: false },
      createdAt: new Date(),
    } as never);
  });

  const trace = async (): Promise<Json> => {
    const doc = (await reviewModel.collection.findOne({
      _id: sousseReview,
    } as never)) as unknown as Json;
    return {
      helpful: (doc['helpfulVoters'] as unknown[]).length,
      reports: (doc['reports'] as unknown[]).length,
      shares: (doc['metrics'] as Json)['shareCount'],
    };
  };

  describe.each([
    ['the manager of Sousse', actors.ownPointManager, 200],
    ['the manager of Monastir (same owner)', actors.otherPointManager, 403],
    ['an unassigned manager', actors.unassignedManager, 403],
    ['the owner', actors.owner, 200],
    ['another merchant (any review they can see, unchanged)', actors.otherMerchant, 200],
    ['an admin (not a role of these routes, unchanged)', actors.admin, 403],
  ])('on an approved Sousse review, as %s', (_who, user, expected) => {
    it.each([
      ['interact', { interactionType: 'helpful' }, 'helpful'],
      ['report', { reason: 'spam' }, 'reports'],
      ['share', undefined, 'shares'],
    ] as const)('POST /reviews/:id/%s', async (action, body, counter) => {
      const before = await trace();
      const res = await httpCall(base, 'POST', `/reviews/${sousseReview}/${action}`, user, body);

      expect(res.status).toBe(expected);
      const after = await trace();
      if (expected === 200) {
        expect(after[counter]).toBe(1);
      } else {
        expect(after).toEqual(before);
      }
    });
  });

  describe('on an approved review with no establishment (legacy data)', () => {
    const pointless = new Types.ObjectId();

    beforeEach(async () => {
      await reviewModel.collection.insertOne({
        _id: pointless,
        reviewerId: reviewer,
        orderId: new Types.ObjectId(),
        overallRating: 3,
        status: ReviewStatus.APPROVED,
        isDeleted: false,
        helpfulVoters: [],
        notHelpfulVoters: [],
        reports: [],
        responses: [],
        metrics: {
          helpfulCount: 0,
          notHelpfulCount: 0,
          shareCount: 0,
          viewCount: 0,
          reportCount: 0,
        },
        moderationInfo: { isModerated: true, manualModerationRequired: false },
        createdAt: new Date(),
      } as never);
    });

    const pointlessTrace = async (): Promise<Json> => {
      const doc = (await reviewModel.collection.findOne({
        _id: pointless,
      } as never)) as unknown as Json;
      return {
        helpful: (doc['helpfulVoters'] as unknown[]).length,
        reports: (doc['reports'] as unknown[]).length,
        shares: (doc['metrics'] as Json)['shareCount'],
      };
    };

    describe.each([
      ['the manager of Sousse', actors.ownPointManager],
      ['the manager of Monastir', actors.otherPointManager],
      ['an unassigned manager', actors.unassignedManager],
    ])('%s is refused (403), nothing written', (_who, user) => {
      it.each([
        ['interact', { interactionType: 'helpful' }],
        ['report', { reason: 'spam' }],
        ['share', undefined],
      ] as const)('POST /reviews/:id/%s', async (action, body) => {
        const before = await pointlessTrace();
        const res = await httpCall(base, 'POST', `/reviews/${pointless}/${action}`, user, body);

        expect({ status: res.status, code: res.body['code'] }).toEqual({
          status: 403,
          code: 'ESTABLISHMENT_NOT_YOURS',
        });
        expect(await pointlessTrace()).toEqual(before);
      });
    });

    it.each([
      ['the owner of Sousse', actors.owner, 200],
      ['another merchant', actors.otherMerchant, 200],
      ['an admin (not a role of these routes)', actors.admin, 403],
    ])('%s: unchanged, not held to a point here (share: %s)', async (_who, user, expected) => {
      const res = await httpCall(base, 'POST', `/reviews/${pointless}/share`, user);

      expect(res.status).toBe(expected);
      expect((await pointlessTrace())['shares']).toBe(expected === 200 ? 1 : 0);
    });
  });
});
