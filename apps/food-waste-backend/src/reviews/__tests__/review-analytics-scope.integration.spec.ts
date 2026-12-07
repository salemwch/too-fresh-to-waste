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

import { LIVE_PRO_PLAN } from '../../../test/helpers/pro-plan';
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

  // Merchant A owns two Pro establishments, merchant B one, merchant C one
  // whose reviews include half stars from the old DTO. D is not Pro.
  const merchantA = new Types.ObjectId();
  const merchantB = new Types.ObjectId();
  const merchantC = new Types.ObjectId();
  const establishmentA1 = new Types.ObjectId();
  const establishmentA2 = new Types.ObjectId();
  const establishmentB = new Types.ObjectId();
  const establishmentC = new Types.ObjectId();
  const establishmentD = new Types.ObjectId();
  const reviewer = new Types.ObjectId();

  // Approved: A1 1, A2 2, B 3, C 4. Every review of A picks the "food"
  // highlight, of B "eco", of C "value". B also holds one review in each
  // status moderation has not approved, which no figure counts.
  const A_TOTAL = 3;
  const B_TOTAL = 3;
  const C_TOTAL = 4;
  const PLATFORM_TOTAL = A_TOTAL + B_TOTAL + C_TOTAL;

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
      { _id: establishmentA1, ownerId: merchantA, name: 'Boulangerie A1', ...LIVE_PRO_PLAN },
      { _id: establishmentA2, ownerId: merchantA, name: 'Boulangerie A2', ...LIVE_PRO_PLAN },
      { _id: establishmentB, ownerId: merchantB, name: 'Pizzeria B', ...LIVE_PRO_PLAN },
      { _id: establishmentC, ownerId: merchantC, name: 'Patisserie C', ...LIVE_PRO_PLAN },
      { _id: establishmentD, ownerId: new Types.ObjectId(), name: 'Epicerie D' },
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
      highlight: string,
      status = ReviewStatus.APPROVED,
      overallRating = 4,
    ) => ({
      establishmentId,
      reviewerId: reviewer,
      orderId: new Types.ObjectId(),
      status,
      overallRating,
      isDeleted: false,
      isVerifiedPurchase: true,
      tags: [highlight],
      metrics: { helpfulCount: 0, shareCount: 0, viewCount: 0 },
      responses: [],
      createdAt: new Date(),
    });
    await reviewModel.collection.insertMany([
      review(establishmentA1, 'food'),
      review(establishmentA2, 'food'),
      review(establishmentA2, 'food'),
      review(establishmentB, 'eco'),
      review(establishmentB, 'eco'),
      review(establishmentB, 'eco'),
      // Not approved: in no figure, public or the owner's.
      review(establishmentB, 'eco', ReviewStatus.PENDING, 1),
      review(establishmentB, 'eco', ReviewStatus.REJECTED, 1),
      review(establishmentB, 'eco', ReviewStatus.SPAM, 1),
      review(establishmentB, 'eco', ReviewStatus.HIDDEN, 1),
      review(establishmentB, 'eco', ReviewStatus.FLAGGED, 1),
      // Half stars the old DTO accepted: each counts in a whole-star bar.
      review(establishmentC, 'value', ReviewStatus.APPROVED, 4.5),
      review(establishmentC, 'value', ReviewStatus.APPROVED, 4.4),
      review(establishmentC, 'value', ReviewStatus.APPROVED, 5),
      review(establishmentC, 'value', ReviewStatus.APPROVED, 2.5),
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

    it('counts only approved reviews: totals, average and the rating bars, keyed by whole star as the public summary is', async () => {
      const { status, json } = await get('/reviews/analytics', merchant(merchantB));

      expect(status).toBe(200);
      expect(json['data']).toMatchObject({
        totalReviews: B_TOTAL,
        averageRating: 4,
        ratingDistribution: { '4': B_TOTAL },
      });
      expect(Object.keys((json['data'] as Json)['ratingDistribution'] as Json)).toEqual(['4']);
    });

    it('a half star counts in the whole-star bar it rounds to (4.5 to 5, 4.4 to 4)', async () => {
      const { json } = await get('/reviews/analytics', merchant(merchantC));

      expect((json['data'] as Json)['ratingDistribution']).toEqual({
        '3': 1,
        '4': 1,
        '5': 2,
      });
    });

    it('an admin still sees the platform, or any establishment they name', async () => {
      expect(await totalReviews(someone(UserRole.ADMIN))).toBe(PLATFORM_TOTAL);
      expect(await totalReviews(someone(UserRole.ADMIN), establishmentB)).toBe(B_TOTAL);
    });

    it.each([
      ['a moderator', UserRole.MODERATOR],
      ['a consumer', UserRole.CONSUMER],
      ['a driver', UserRole.DRIVER],
    ])('%s is refused', async (_who, role) => {
      const { status, json } = await get('/reviews/analytics', someone(role));

      expect(status).toBe(403);
      expect(json['code']).toBe('FORBIDDEN');
    });
  });

  describe('GET /reviews/trending/keywords', () => {
    it("a merchant who names none sees only their own establishments' keywords", async () => {
      expect(await keywords(merchant(merchantA))).toEqual(['food']);
    });

    it("a merchant who names another merchant's establishment never sees its keywords", async () => {
      expect(await keywords(merchant(merchantA), establishmentB)).toEqual(['food']);
    });

    it('an admin still sees every keyword', async () => {
      expect(await keywords(someone(UserRole.ADMIN))).toEqual(['eco', 'food', 'value']);
    });
  });

  describe('a location manager, on the pages ProGate lets them into', () => {
    const managerOf = (establishment: Types.ObjectId): Caller => ({
      userId: new Types.ObjectId().toHexString(),
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: establishment.toHexString(),
    });

    async function merchantReviews(
      as: Caller,
      establishmentId?: Types.ObjectId,
    ): Promise<{ status: number; ids: string[]; total: unknown }> {
      const query = establishmentId ? `?establishmentId=${establishmentId.toHexString()}` : '';
      const { status, json } = await get(`/reviews/merchant/reviews${query}`, as);
      const rows = (json['data'] ?? []) as Array<{ establishmentId: { _id: string } }>;
      return {
        status,
        ids: [...new Set(rows.map(r => String(r.establishmentId._id)))],
        total: (json['meta'] as Json | undefined)?.['total'],
      };
    }

    it("sees the reviews of the establishment they manage, never another's, whatever they name", async () => {
      const own = await merchantReviews(managerOf(establishmentA2));
      const naming = await merchantReviews(managerOf(establishmentA2), establishmentB);

      expect(own).toEqual({ status: 200, ids: [establishmentA2.toHexString()], total: 2 });
      expect(naming).toEqual(own);
    });

    it('gets the analytics and the trending highlights of their establishment only', async () => {
      expect(await totalReviews(managerOf(establishmentA1))).toBe(1);
      expect(await totalReviews(managerOf(establishmentA1), establishmentB)).toBe(1);
      expect(await keywords(managerOf(establishmentB))).toEqual(['eco']);
      expect(await keywords(managerOf(establishmentB), establishmentA1)).toEqual(['eco']);
    });

    it('is refused on an establishment without Pro, as its owner would be', async () => {
      for (const path of [
        '/reviews/merchant/reviews',
        '/reviews/analytics',
        '/reviews/trending/keywords',
      ]) {
        const { status, json } = await get(path, managerOf(establishmentD));
        expect({ path, status, code: json['code'] }).toEqual({
          path,
          status: 403,
          code: 'PRO_PLAN_REQUIRED',
        });
      }
    });

    it('a merchant who names one of theirs lists that one only, as the plan check judged', async () => {
      const named = await merchantReviews(merchant(merchantA), establishmentA2);
      const foreign = await merchantReviews(merchant(merchantA), establishmentB);

      expect(named).toEqual({ status: 200, ids: [establishmentA2.toHexString()], total: 2 });
      // Another merchant's id is ignored: their own list, never B's.
      expect(foreign.ids.sort()).toEqual([establishmentA1, establishmentA2].map(String).sort());
    });

    it('a merchant still lists every establishment they own', async () => {
      const mine = await merchantReviews(merchant(merchantA));

      expect(mine.status).toBe(200);
      expect(mine.ids.sort()).toEqual([establishmentA1, establishmentA2].map(String).sort());
      expect(mine.total).toBe(A_TOTAL);
    });
  });

  describe('GET /reviews/establishment/:id/summary', () => {
    it('buckets a half star into a whole-star breakdown', async () => {
      const { status, json } = await get(
        `/reviews/establishment/${establishmentC.toHexString()}/summary`,
        someone(UserRole.CONSUMER),
      );

      expect(status).toBe(200);
      const summary = (json['data'] ?? json) as Json;
      expect(summary['ratingBreakdown']).toEqual({ '3': 1, '4': 1, '5': 2 });
      expect(summary['totalReviews']).toBe(C_TOTAL);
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

    // Nothing writes a sentiment or a review text any more, so these filters
    // answered an empty list for every review written since. No client sends
    // them; they are refused rather than silently matching nothing.
    it.each([
      ['a sentiment filter', 'sentiment=positive'],
      ['a free-text search', 'search=pizza'],
    ])('%s is refused, not answered with an empty list', async (_label, query) => {
      const { status, json } = await get(
        `/reviews?establishmentId=${establishmentB.toHexString()}&${query}`,
        someone(UserRole.CONSUMER),
      );

      expect({ status, code: json['code'] }).toEqual({ status: 400, code: 'VALIDATION_FAILED' });
    });

    it('still lists approved reviews', async () => {
      const { status, json } = await get(
        `/reviews?establishmentId=${establishmentB.toHexString()}`,
        someone(UserRole.CONSUMER),
      );

      expect(status).toBe(200);
      expect((json['meta'] as Json)['total']).toBe(B_TOTAL);
    });
  });

  /**
   * What the review lists send is the standard envelope and nothing else. The
   * lists used to compute an `analytics` facet (average, count, star bars) on
   * every request, which the global TransformInterceptor dropped: no client
   * ever received it. The shop's figures come from `GET /reviews/analytics`
   * and the establishment summary. These pin the envelope exactly, so a change
   * that starts leaking a field (or needs one back) is visible here.
   *
   * The controller's "no establishment" branch of the merchant list is not
   * reached over HTTP: ProSubscriptionGuard lets a merchant in only when they
   * own a Pro establishment, and a manager only with an assigned one.
   */
  describe('the review lists answer the standard envelope, with no extra field', () => {
    const ENVELOPE_KEYS = ['data', 'message', 'meta', 'status', 'timestamp'];

    function establishmentsOf(json: Json): string[] {
      const rows = json['data'] as Array<{ establishmentId: { _id: string } }>;
      return rows.map(r => String(r.establishmentId._id));
    }

    it('GET /reviews: data, meta with page flags, and only the envelope keys', async () => {
      const { status, json } = await get(
        `/reviews?establishmentId=${establishmentB.toHexString()}&limit=2`,
        someone(UserRole.CONSUMER),
      );

      expect(status).toBe(200);
      expect(Object.keys(json).sort()).toEqual(ENVELOPE_KEYS);
      expect(json['status']).toBe(200);
      expect(json['meta']).toEqual({
        page: 1,
        limit: 2,
        total: B_TOTAL,
        totalPages: 2,
        hasNextPage: true,
        hasPrevPage: false,
      });
      expect(establishmentsOf(json)).toEqual([
        establishmentB.toHexString(),
        establishmentB.toHexString(),
      ]);
    });

    it('GET /reviews/establishment/:id: the approved reviews of that shop, only the envelope keys', async () => {
      const { status, json } = await get(
        `/reviews/establishment/${establishmentC.toHexString()}`,
        someone(UserRole.CONSUMER),
      );

      expect(status).toBe(200);
      expect(Object.keys(json).sort()).toEqual(ENVELOPE_KEYS);
      expect(json['meta']).toEqual({ page: 1, limit: 10, total: C_TOTAL, totalPages: 1 });
      expect(establishmentsOf(json)).toEqual(Array(C_TOTAL).fill(establishmentC.toHexString()));
    });

    it("GET /reviews/merchant/reviews: the merchant's reviews, only the envelope keys", async () => {
      const { status, json } = await get('/reviews/merchant/reviews', merchant(merchantA));

      expect(status).toBe(200);
      expect(Object.keys(json).sort()).toEqual(ENVELOPE_KEYS);
      expect(json['meta']).toEqual({ page: 1, limit: 10, total: A_TOTAL, totalPages: 1 });
      expect(new Set(establishmentsOf(json))).toEqual(
        new Set([establishmentA1.toHexString(), establishmentA2.toHexString()]),
      );
    });
  });
});
