/**
 * Review analytics answer only about establishments the caller may see, over
 * real HTTP against a real MongoDB, through the real `RolesGuard`,
 * `ProSubscriptionGuard`, exception filter and validation pipe.
 *
 * - `GET /reviews/analytics` matched on the `establishmentId` the query string
 *   carried, whoever owned it, and a merchant with more than one establishment
 *   who sent none got every review on the platform (the controller only
 *   filled the id in for a merchant with exactly one).
 * - `GET /reviews/trending/keywords` had the same two holes.
 * - `GET /reviews` is public and took a `status` filter as typed, so anyone
 *   could list reviews that moderation held back or rejected.
 *
 * Both analytics routes now go through `resolveEstablishmentScope`: a merchant
 * sees the establishments they own (a requested id they do not own is ignored),
 * a location manager the one they are assigned to, an administrator anything.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { AppLoggerService } from '../../common/services/logger.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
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

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

describe('Review analytics answer only about the caller (real MongoDB, HTTP)', () => {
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

  // Merchant A owns two Pro establishments, merchant B one.
  const merchantA = new Types.ObjectId();
  const merchantB = new Types.ObjectId();
  const establishmentA1 = new Types.ObjectId();
  const establishmentA2 = new Types.ObjectId();
  const establishmentB = new Types.ObjectId();
  const reviewer = new Types.ObjectId();

  // A1: 1 review, A2: 2, B: 4. Every review of A says "croissant", of B "pizza".
  const A_TOTAL = 3;
  const B_TOTAL = 4;
  const PLATFORM_TOTAL = A_TOTAL + B_TOTAL;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_analytics_scope_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const reviewModel = connection.model('Review', ReviewSchema);
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);

    const service = Object.create(ReviewsService.prototype) as ReviewsService;
    Object.assign(service, {
      reviewModel,
      establishmentModel,
      userModel,
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
      appLogger: { error: jest.fn(), warn: jest.fn(), log: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [ReviewsController],
      providers: [
        { provide: ReviewsService, useValue: service },
        { provide: AppLoggerService, useValue: { error: jest.fn(), log: jest.fn() } },
        { provide: SupabaseStorageService, useValue: {} },
        // The real ProSubscriptionGuard reads the plan from this model.
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    await establishmentModel.collection.insertMany([
      { _id: establishmentA1, ownerId: merchantA, name: 'Boulangerie A1', subscriptionTier: 'pro' },
      { _id: establishmentA2, ownerId: merchantA, name: 'Boulangerie A2', subscriptionTier: 'pro' },
      { _id: establishmentB, ownerId: merchantB, name: 'Pizzeria B', subscriptionTier: 'pro' },
    ] as never[]);
    await userModel.collection.insertOne({
      _id: reviewer,
      email: 'reviewer@test.tn',
      firstName: 'Rim',
      lastName: 'Reviewer',
      role: 'consumer',
    } as never);

    const review = (
      establishmentId: Types.ObjectId,
      keyword: string,
      status = ReviewStatus.APPROVED,
    ) => ({
      establishmentId,
      reviewerId: reviewer,
      orderId: new Types.ObjectId(),
      status,
      overallRating: 4,
      isDeleted: false,
      isVerifiedPurchase: true,
      sentimentAnalysis: { sentiment: 'positive', keywords: [keyword] },
      metrics: { helpfulCount: 0, shareCount: 0, viewCount: 0 },
      responses: [],
      createdAt: new Date(),
    });
    await reviewModel.collection.insertMany([
      review(establishmentA1, 'croissant'),
      review(establishmentA2, 'croissant'),
      review(establishmentA2, 'croissant'),
      review(establishmentB, 'pizza'),
      review(establishmentB, 'pizza'),
      review(establishmentB, 'pizza'),
      // Held back by moderation: counted in the owner's analytics, never public.
      review(establishmentB, 'pizza', ReviewStatus.PENDING),
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function get(path: string, as: Caller): Promise<{ status: number; json: Json }> {
    caller = as;
    const res = await fetch(`${base}${path}`);
    const json = (await res.json()) as Json;
    return { status: res.status, json };
  }

  const merchant = (id: Types.ObjectId): Caller => ({
    userId: id.toHexString(),
    role: UserRole.MERCHANT,
  });
  const someone = (role: UserRole): Caller => ({
    userId: new Types.ObjectId().toHexString(),
    role,
  });

  async function totalReviews(as: Caller, establishmentId?: Types.ObjectId): Promise<unknown> {
    const query = establishmentId ? `?establishmentId=${establishmentId.toHexString()}` : '';
    const { status, json } = await get(`/reviews/analytics${query}`, as);
    expect(status).toBe(200);
    return (json['data'] as Json)['totalReviews'];
  }

  async function keywords(as: Caller, establishmentId?: Types.ObjectId): Promise<string[]> {
    const query = establishmentId ? `?establishmentId=${establishmentId.toHexString()}` : '';
    const { status, json } = await get(`/reviews/trending/keywords${query}`, as);
    expect(status).toBe(200);
    const rows = json['data'] as Array<{ keyword: string }>;
    return rows.map(r => r.keyword).sort();
  }

  describe('GET /reviews/analytics', () => {
    it('a merchant with several establishments who names none sees all of theirs, not the platform', async () => {
      expect(await totalReviews(merchant(merchantA))).toBe(A_TOTAL);
    });

    it("a merchant who names another merchant's establishment never sees its reviews", async () => {
      const total = await totalReviews(merchant(merchantA), establishmentB);

      // The foreign id is ignored: the merchant's own figures, never B's.
      expect(total).toBe(A_TOTAL);
    });

    it('a merchant who names one of their establishments sees that one', async () => {
      expect(await totalReviews(merchant(merchantA), establishmentA2)).toBe(2);
      expect(await totalReviews(merchant(merchantA), establishmentA1)).toBe(1);
    });

    it('a merchant with one establishment sees it, held-back reviews included', async () => {
      expect(await totalReviews(merchant(merchantB))).toBe(B_TOTAL);
    });

    it('an admin still sees the platform, or any establishment they name', async () => {
      expect(await totalReviews(someone(UserRole.ADMIN))).toBe(PLATFORM_TOTAL);
      expect(await totalReviews(someone(UserRole.ADMIN), establishmentB)).toBe(B_TOTAL);
    });

    it.each([
      ['a location manager', UserRole.LOCATION_MANAGER],
      ['a moderator', UserRole.MODERATOR],
      ['a consumer', UserRole.CONSUMER],
      ['a driver', UserRole.DRIVER],
    ])('%s is refused', async (_who, role) => {
      const { status, json } = await get('/reviews/analytics', {
        ...someone(role),
        ...(role === UserRole.LOCATION_MANAGER
          ? { assignedEstablishmentId: establishmentB.toHexString() }
          : {}),
      });

      expect(status).toBe(403);
      expect(json['code']).toBe('FORBIDDEN');
    });
  });

  describe('GET /reviews/trending/keywords', () => {
    it("a merchant who names none sees only their own establishments' keywords", async () => {
      expect(await keywords(merchant(merchantA))).toEqual(['croissant']);
    });

    it("a merchant who names another merchant's establishment never sees its keywords", async () => {
      expect(await keywords(merchant(merchantA), establishmentB)).toEqual(['croissant']);
    });

    it('an admin still sees every keyword', async () => {
      expect(await keywords(someone(UserRole.ADMIN))).toEqual(['croissant', 'pizza']);
    });
  });

  describe('GET /reviews (public)', () => {
    it('never lists a review moderation has not approved, whatever status is asked for', async () => {
      const { status, json } = await get(
        `/reviews?status=${ReviewStatus.PENDING}&establishmentId=${establishmentB.toHexString()}`,
        someone(UserRole.CONSUMER),
      );

      expect(status).toBe(200);
      const rows = json['data'] as Array<{ status: string }>;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(r => r.status === ReviewStatus.APPROVED)).toBe(true);
    });

    it('still lists approved reviews', async () => {
      const { status, json } = await get(
        `/reviews?establishmentId=${establishmentB.toHexString()}`,
        someone(UserRole.CONSUMER),
      );

      expect(status).toBe(200);
      expect((json['meta'] as Json)['total']).toBe(3);
    });
  });
});
