/**
 * Who may see, change, answer and vote on a single review, over real HTTP
 * against a real MongoDB, through the real `RolesGuard`, exception filter and
 * validation pipe.
 *
 * - `GET /reviews/:id` compared `review.reviewerId.toString()` with the
 *   caller, but `findOne` replaces `reviewerId` with the reviewer's name and
 *   avatar, so the author of a review still awaiting moderation was refused
 *   their own review, and so was `PATCH /reviews/:id`, which re-reads it.
 * - A caller who may not see a review that moderation has not approved got
 *   403 where an unknown id gets 404 (`GET`, `PATCH`, `DELETE`,
 *   `POST :id/response`), and `POST :id/interact` / `POST :id/report` acted on
 *   it, so the answer told anyone the id existed.
 * - `POST :id/share` checked nothing: anyone bumped the share count of a
 *   hidden review, and an unknown id answered 200.
 * - Only `GET` told the visibility rule which establishment the caller is
 *   assigned to; the sibling routes left it out, so the location manager of
 *   the shop was a stranger to its pending review there (404 where `GET`
 *   showed it), and `PATCH` answered 403 with files and 404 without.
 *
 * A review moderation has not approved is seen by staff, its author, and the
 * people who work on the reviewed establishment (its owner, its assigned
 * location manager). Everyone else gets the answer an unknown id gets.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import { HttpException } from '@nestjs/common';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Collection, Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../../common/decorators/get-user.decorator';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { AppLoggerService } from '../../common/services/logger.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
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

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

interface Answer {
  status: number;
  code: unknown;
  json: Json;
}

describe('Who may see and act on a single review (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let reviews: Collection;
  const uploadFiles = jest.fn();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };
  const noRateLimit: CanActivate = { canActivate: () => true };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const reviewer = new Types.ObjectId();
  const establishment = new Types.ObjectId();
  const otherEstablishment = new Types.ObjectId();
  const pendingId = new Types.ObjectId();
  const approvedId = new Types.ObjectId();
  const unknownId = new Types.ObjectId();

  const as = (userId: Types.ObjectId | string, role: UserRole, assigned?: Types.ObjectId) => ({
    userId: typeof userId === 'string' ? userId : userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });
  const fresh = () => new Types.ObjectId();

  const ADMIN = as(fresh(), UserRole.ADMIN);
  const MODERATOR = as(fresh(), UserRole.MODERATOR);
  const REVIEWER = as(reviewer, UserRole.CONSUMER);
  const OWNER = as(owner, UserRole.MERCHANT);
  const MANAGER = as(fresh(), UserRole.LOCATION_MANAGER, establishment);
  const OTHER_MERCHANT = as(otherMerchant, UserRole.MERCHANT);
  const OTHER_CONSUMER = as(fresh(), UserRole.CONSUMER);
  const OTHER_MANAGER = as(fresh(), UserRole.LOCATION_MANAGER, otherEstablishment);
  const UNASSIGNED_MANAGER = as(fresh(), UserRole.LOCATION_MANAGER);
  const DRIVER = as(fresh(), UserRole.DRIVER);

  const ACTORS: Record<string, Caller> = {
    ADMIN,
    MODERATOR,
    REVIEWER,
    OWNER,
    MANAGER,
    OTHER_MERCHANT,
    OTHER_CONSUMER,
    OTHER_MANAGER,
    UNASSIGNED_MANAGER,
    DRIVER,
  };
  const MAY_SEE_PENDING = ['ADMIN', 'MODERATOR', 'REVIEWER', 'OWNER', 'MANAGER'];
  const MAY_NOT_SEE_PENDING = Object.keys(ACTORS).filter(k => !MAY_SEE_PENDING.includes(k));

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_access_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const reviewModel = connection.model('Review', ReviewSchema);
    reviews = reviewModel.collection;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);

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
        { provide: SupabaseStorageService, useValue: { uploadFiles } },
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(RateLimitGuard)
      .useValue(noRateLimit)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    await establishmentModel.collection.insertMany([
      { _id: establishment, ownerId: owner, name: 'Boulangerie', subscriptionTier: 'pro' },
      {
        _id: otherEstablishment,
        ownerId: otherMerchant,
        name: 'Pizzeria',
        subscriptionTier: 'pro',
      },
    ] as never[]);
    await userModel.collection.insertOne({
      _id: reviewer,
      email: 'reviewer@test.tn',
      firstName: 'Rim',
      lastName: 'Reviewer',
      role: 'consumer',
    } as never);
  }, 60_000);

  beforeEach(async () => {
    uploadFiles.mockReset();
    uploadFiles.mockResolvedValue([
      {
        downloadURL: 'https://cdn.test/review.jpg',
        fileName: 'review.jpg',
        size: 3,
        mimeType: 'image/jpeg',
        uploadedAt: new Date(),
      },
    ]);
    await reviews.deleteMany({});
    const review = (_id: Types.ObjectId, status: ReviewStatus) => ({
      _id,
      establishmentId: establishment,
      reviewerId: reviewer,
      orderId: new Types.ObjectId(),
      type: 'establishment',
      status,
      overallRating: 4,
      comment: 'Very good bread, friendly staff.',
      isDeleted: false,
      isEdited: false,
      isVerifiedPurchase: true,
      helpfulVoters: [],
      notHelpfulVoters: [],
      reports: [],
      responses: [],
      moderationInfo: {},
      metrics: { helpfulCount: 0, notHelpfulCount: 0, shareCount: 0, viewCount: 0, reportCount: 0 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await reviews.insertMany([
      review(pendingId, ReviewStatus.PENDING),
      review(approvedId, ReviewStatus.APPROVED),
    ] as never[]);
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function call(
    method: string,
    path: string,
    who: Caller,
    body?: Json | FormData,
  ): Promise<Answer> {
    caller = who;
    const init: RequestInit = { method };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body) {
      init.body = JSON.stringify(body);
      init.headers = { 'content-type': 'application/json' };
    }
    const res = await fetch(`${base}${path}`, init);
    const json = (await res.json()) as Json;
    return { status: res.status, code: json['code'], json };
  }

  /** The parts of an answer that would tell a caller whether the id exists. */
  const shape = (a: Answer) => ({ status: a.status, code: a.code });

  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = await reviews.findOne({ _id: id });
    if (!doc) {
      throw new Error(`review ${id.toHexString()} is gone`);
    }
    return doc as unknown as Json;
  }

  function imageForm(): FormData {
    const form = new FormData();
    form.append('images', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), 'a.jpg');
    return form;
  }

  describe('GET /reviews/:id', () => {
    it.each(MAY_SEE_PENDING)('%s sees a review awaiting moderation', async name => {
      const a = await call('GET', `/reviews/${pendingId.toHexString()}`, ACTORS[name] as Caller);
      expect(shape(a)).toEqual({ status: 200, code: undefined });
      expect(String((a.json['data'] as Json)['_id'])).toBe(pendingId.toHexString());
    });

    it.each(MAY_NOT_SEE_PENDING)(
      '%s gets for a review awaiting moderation exactly what an unknown id gets',
      async name => {
        const who = ACTORS[name] as Caller;
        const hidden = await call('GET', `/reviews/${pendingId.toHexString()}`, who);
        const unknown = await call('GET', `/reviews/${unknownId.toHexString()}`, who);
        expect(shape(hidden)).toEqual(shape(unknown));
        expect(shape(hidden)).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
      },
    );

    it.each(Object.keys(ACTORS))('%s sees an approved review', async name => {
      const a = await call('GET', `/reviews/${approvedId.toHexString()}`, ACTORS[name] as Caller);
      expect(shape(a)).toEqual({ status: 200, code: undefined });
    });
  });

  describe('PATCH /reviews/:id', () => {
    it('the author edits their review while it awaits moderation', async () => {
      const a = await call('PATCH', `/reviews/${pendingId.toHexString()}`, REVIEWER, {
        comment: 'Very good bread, friendly staff, fair prices.',
      });
      expect(shape(a)).toEqual({ status: 200, code: undefined });
      expect((await stored(pendingId))['isEdited']).toBe(true);
    });

    it('another consumer gets what an unknown id gets, uploads nothing and changes nothing', async () => {
      const hidden = await call(
        'PATCH',
        `/reviews/${pendingId.toHexString()}`,
        OTHER_CONSUMER,
        imageForm(),
      );
      const unknown = await call(
        'PATCH',
        `/reviews/${unknownId.toHexString()}`,
        OTHER_CONSUMER,
        imageForm(),
      );
      expect(shape(hidden)).toEqual(shape(unknown));
      expect(shape(hidden)).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
      expect(uploadFiles).not.toHaveBeenCalled();
      expect((await stored(pendingId))['isEdited']).toBe(false);
    });

    it('another consumer is refused an approved review they can read', async () => {
      const a = await call('PATCH', `/reviews/${approvedId.toHexString()}`, OTHER_CONSUMER, {
        comment: 'Someone else rewriting this review.',
      });
      expect(shape(a)).toEqual({ status: 403, code: 'REVIEW_NOT_YOURS' });
      expect((await stored(approvedId))['isEdited']).toBe(false);
    });
  });

  describe('DELETE /reviews/:id', () => {
    it('another consumer gets what an unknown id gets and deletes nothing', async () => {
      const hidden = await call('DELETE', `/reviews/${pendingId.toHexString()}`, OTHER_CONSUMER);
      const unknown = await call('DELETE', `/reviews/${unknownId.toHexString()}`, OTHER_CONSUMER);
      expect(shape(hidden)).toEqual(shape(unknown));
      expect(shape(hidden)).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
      expect((await stored(pendingId))['isDeleted']).toBe(false);
    });

    it('another consumer is refused an approved review they can read', async () => {
      const a = await call('DELETE', `/reviews/${approvedId.toHexString()}`, OTHER_CONSUMER);
      expect(shape(a)).toEqual({ status: 403, code: 'REVIEW_NOT_YOURS' });
      expect((await stored(approvedId))['isDeleted']).toBe(false);
    });

    it('the author deletes their review while it awaits moderation', async () => {
      const a = await call('DELETE', `/reviews/${pendingId.toHexString()}`, REVIEWER);
      expect(a.status).toBe(200);
      expect((await stored(pendingId))['isDeleted']).toBe(true);
    });
  });

  describe('POST /reviews/:id/response', () => {
    const body = { responseText: 'Thank you for coming by!' };

    it('another merchant gets what an unknown id gets and answers nothing', async () => {
      const hidden = await call(
        'POST',
        `/reviews/${pendingId.toHexString()}/response`,
        OTHER_MERCHANT,
        body,
      );
      const unknown = await call(
        'POST',
        `/reviews/${unknownId.toHexString()}/response`,
        OTHER_MERCHANT,
        body,
      );
      expect(shape(hidden)).toEqual(shape(unknown));
      expect(shape(hidden)).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
      expect((await stored(pendingId))['responses']).toEqual([]);
    });

    it('another merchant is refused an approved review they can read', async () => {
      const a = await call(
        'POST',
        `/reviews/${approvedId.toHexString()}/response`,
        OTHER_MERCHANT,
        body,
      );
      expect(shape(a)).toEqual({ status: 403, code: 'REVIEW_RESPONSE_NOT_ALLOWED' });
      expect((await stored(approvedId))['responses']).toEqual([]);
    });

    it('the owner of the establishment answers', async () => {
      const a = await call('POST', `/reviews/${approvedId.toHexString()}/response`, OWNER, body);
      expect(shape(a)).toEqual({ status: 201, code: undefined });
      expect((await stored(approvedId))['responses']).toHaveLength(1);
    });
  });

  describe.each([
    ['interact', { interactionType: 'helpful' }, 'helpfulVoters'],
    ['report', { reason: 'spam' }, 'reports'],
  ])('POST /reviews/:id/%s', (action, body, field) => {
    it.each(['OTHER_CONSUMER', 'OTHER_MERCHANT'])(
      '%s gets what an unknown id gets on a review awaiting moderation and changes nothing',
      async name => {
        const who = ACTORS[name] as Caller;
        const hidden = await call(
          'POST',
          `/reviews/${pendingId.toHexString()}/${action}`,
          who,
          body,
        );
        const unknown = await call(
          'POST',
          `/reviews/${unknownId.toHexString()}/${action}`,
          who,
          body,
        );
        expect(shape(hidden)).toEqual(shape(unknown));
        expect(shape(hidden)).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
        expect((await stored(pendingId))[field]).toEqual([]);
      },
    );

    it('another consumer acts on an approved review', async () => {
      const a = await call(
        'POST',
        `/reviews/${approvedId.toHexString()}/${action}`,
        OTHER_CONSUMER,
        body,
      );
      expect(shape(a)).toEqual({ status: 200, code: undefined });
      expect((await stored(approvedId))[field]).toHaveLength(1);
    });
  });

  describe('POST /reviews/:id/share', () => {
    const body = { platform: 'whatsapp' };

    it.each(['OTHER_CONSUMER', 'OTHER_MERCHANT'])(
      '%s gets what an unknown id gets on a review awaiting moderation and shares nothing',
      async name => {
        const who = ACTORS[name] as Caller;
        const hidden = await call('POST', `/reviews/${pendingId.toHexString()}/share`, who, body);
        const unknown = await call('POST', `/reviews/${unknownId.toHexString()}/share`, who, body);
        expect(shape(hidden)).toEqual(shape(unknown));
        expect(shape(hidden)).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
        const doc = await stored(pendingId);
        expect((doc['metrics'] as Json)['shareCount']).toBe(0);
        expect(doc['metadata']).toBeUndefined();
      },
    );

    it.each(['REVIEWER', 'OWNER'])('%s shares a review awaiting moderation', async name => {
      const a = await call(
        'POST',
        `/reviews/${pendingId.toHexString()}/share`,
        ACTORS[name] as Caller,
        body,
      );
      expect(shape(a)).toEqual({ status: 200, code: undefined });
      expect(((await stored(pendingId))['metrics'] as Json)['shareCount']).toBe(1);
    });

    it('another consumer shares an approved review', async () => {
      const a = await call(
        'POST',
        `/reviews/${approvedId.toHexString()}/share`,
        OTHER_CONSUMER,
        body,
      );
      expect(shape(a)).toEqual({ status: 200, code: undefined });
      expect(((await stored(approvedId))['metrics'] as Json)['shareCount']).toBe(1);
    });
  });

  /*
   * A location manager is refused these routes by role today (RolesGuard), so
   * this calls the controller methods past the guard. What it checks is that
   * each one hands the visibility rule the same caller `GET` does, so the
   * manager of the shop is treated alike on every route, whatever roles a
   * route admits later.
   */
  describe('the sibling routes see the caller as GET /reviews/:id does', () => {
    let controller: ReviewsController;
    beforeAll(() => {
      controller = app.get(ReviewsController);
    });

    const req = (who: Caller): AuthenticatedRequest =>
      ({ user: { email: 'caller@test.tn', ...who } }) as unknown as AuthenticatedRequest;

    async function outcome(run: Promise<unknown>): Promise<{ status: number; code: unknown }> {
      try {
        await run;
        return { status: 200, code: undefined };
      } catch (error) {
        if (error instanceof HttpException) {
          return { status: error.getStatus(), code: (error.getResponse() as Json)['code'] };
        }
        throw error;
      }
    }

    const imageFile = (): Express.Multer.File =>
      ({
        originalname: 'a.jpg',
        mimetype: 'image/jpeg',
        size: 3,
        buffer: Buffer.from([1, 2, 3]),
      }) as Express.Multer.File;

    it('the assigned manager sees the pending review on GET', async () => {
      const a = await outcome(controller.findOne(pendingId.toHexString(), req(MANAGER)));
      expect(a).toEqual({ status: 200, code: undefined });
    });

    it('PATCH: the assigned manager is refused as one who can see it, with or without files', async () => {
      const id = pendingId.toHexString();
      const withFiles = await outcome(
        controller.update(id, { comment: 'Written by the shop.' }, [imageFile()], req(MANAGER)),
      );
      const withoutFiles = await outcome(
        controller.update(id, { comment: 'Written by the shop.' }, undefined, req(MANAGER)),
      );
      expect(withoutFiles).toEqual(withFiles);
      expect(withoutFiles).toEqual({ status: 403, code: 'REVIEW_NOT_YOURS' });
      expect(uploadFiles).not.toHaveBeenCalled();
      expect((await stored(pendingId))['isEdited']).toBe(false);
    });

    it('DELETE: the assigned manager is refused as one who can see it', async () => {
      const a = await outcome(controller.remove(pendingId.toHexString(), req(MANAGER)));
      expect(a).toEqual({ status: 403, code: 'REVIEW_NOT_YOURS' });
      expect((await stored(pendingId))['isDeleted']).toBe(false);
    });

    it('POST :id/response: the assigned manager is refused as one who can see it', async () => {
      const a = await outcome(
        controller.addResponse(pendingId.toHexString(), { responseText: 'Merci !' }, req(MANAGER)),
      );
      expect(a).toEqual({ status: 403, code: 'REVIEW_RESPONSE_NOT_ALLOWED' });
      expect((await stored(pendingId))['responses']).toEqual([]);
    });

    it('POST :id/interact: the assigned manager acts on the pending review', async () => {
      const a = await outcome(
        controller.handleInteraction(
          pendingId.toHexString(),
          { interactionType: 'helpful' } as never,
          req(MANAGER),
        ),
      );
      expect(a).toEqual({ status: 200, code: undefined });
      expect((await stored(pendingId))['helpfulVoters']).toHaveLength(1);
    });

    it('POST :id/report: the assigned manager acts on the pending review', async () => {
      const a = await outcome(
        controller.reportReview(pendingId.toHexString(), { reason: 'spam' } as never, req(MANAGER)),
      );
      expect(a).toEqual({ status: 200, code: undefined });
      expect((await stored(pendingId))['reports']).toHaveLength(1);
    });

    it("another shop's manager still gets what an unknown id gets", async () => {
      const a = await outcome(
        controller.handleInteraction(
          pendingId.toHexString(),
          { interactionType: 'helpful' } as never,
          req(OTHER_MANAGER),
        ),
      );
      expect(a).toEqual({ status: 404, code: 'REVIEW_NOT_FOUND' });
      expect((await stored(pendingId))['helpfulVoters']).toEqual([]);
    });
  });
});
