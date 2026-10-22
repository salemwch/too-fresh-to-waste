/**
 * POST /orders/:orderId/issues over real HTTP: the route's rate limit through
 * the real UserThrottlerGuard, and what multer's refusals answer. The service
 * is replaced (storage and rules are order-issues.integration.spec.ts's job);
 * the guards, the interceptor, multer, the global filter and the app's
 * ValidationPipe are the real ones.
 */
import { ORDER_ISSUE_PHOTO_MAX_BYTES, OrderIssueReason, UserRole } from '@foodwaste/shared';
import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Types } from 'mongoose';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { appError } from '../../common/errors';
import { localizeError } from '../../common/errors/app-error';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { OrderIssuesController } from '../order-issues.controller';
import { OrderIssuesService } from '../order-issues.service';

/** Stands in for JwtAuthGuard: the caller is whoever `x-test-user` names. */
const testAuth: CanActivate = {
  canActivate: (context: ExecutionContext) => {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: unknown;
    }>();
    const userId = req.headers['x-test-user'];
    if (!userId) {
      return false;
    }
    req.user = { userId, role: UserRole.CONSUMER, email: 'x@test.local' };
    return true;
  },
};

describe('POST /orders/:orderId/issues over HTTP', () => {
  let app: INestApplication;
  let baseUrl: string;
  const create = jest.fn();

  beforeEach(async () => {
    create.mockReset().mockResolvedValue({
      id: 'i1',
      reason: OrderIssueReason.WRONG_OR_MISSING_ITEMS,
      status: 'open',
      createdAt: new Date(0).toISOString(),
    });
    const moduleRef = await Test.createTestingModule({
      // The app's own throttler shape: one default throttler far above the
      // route's limit, so only the route's 5 per 10 minutes can bite.
      imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 100 }] })],
      controllers: [OrderIssuesController],
      providers: [{ provide: OrderIssuesService, useValue: { create } }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(testAuth)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterEach(async () => {
    await app.close();
  });

  const orderId = new Types.ObjectId().toString();

  const post = async (opts: {
    user?: string;
    files?: Array<{ field: string; bytes: Buffer; name?: string }>;
    locale?: string;
  }) => {
    const form = new FormData();
    form.append('reason', OrderIssueReason.WRONG_OR_MISSING_ITEMS);
    for (const file of opts.files ?? []) {
      form.append(
        file.field,
        new Blob([new Uint8Array(file.bytes)], { type: 'image/jpeg' }),
        file.name ?? 'p.jpg',
      );
    }
    const res = await fetch(`${baseUrl}/orders/${orderId}/issues`, {
      method: 'POST',
      headers: {
        'x-test-user': opts.user ?? 'user-a',
        ...(opts.locale ? { 'accept-language': opts.locale } : {}),
      },
      body: form,
    });
    const body = (await res.json()) as Record<string, unknown>;
    return { status: res.status, body };
  };

  /** The client-facing error: AllExceptionsFilter puts code and message at the top. */
  const errorOf = (body: Record<string, unknown>) => body as { code?: string; message?: string };

  describe('rate limit', () => {
    it('accepts five reports in ten minutes per user, then answers 429; another user is unaffected', async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        statuses.push((await post({ user: 'user-a' })).status);
      }

      expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
      expect(create).toHaveBeenCalledTimes(5);
      expect((await post({ user: 'user-b' })).status).toBe(201);
    });
  });

  describe('multer refusals are translated app errors', () => {
    it('a photo over the size cap is 413 PAYLOAD_TOO_LARGE, in the caller language', async () => {
      const big = Buffer.alloc(ORDER_ISSUE_PHOTO_MAX_BYTES + 1, 1);

      const en = await post({ files: [{ field: 'photo', bytes: big }] });
      const fr = await post({ files: [{ field: 'photo', bytes: big }], locale: 'fr' });

      expect(en.status).toBe(413);
      expect(errorOf(en.body)).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        message: localizeError('PAYLOAD_TOO_LARGE', 'en'),
      });
      expect(errorOf(fr.body)).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        message: localizeError('PAYLOAD_TOO_LARGE', 'fr'),
      });
      expect(JSON.stringify(en.body)).not.toContain('File too large');
      expect(create).not.toHaveBeenCalled();
    });

    it.each([
      ['a file under another field name', [{ field: 'image', bytes: Buffer.from('x') }]],
      [
        'two photos',
        [
          { field: 'photo', bytes: Buffer.from('x'), name: 'a.jpg' },
          { field: 'photo', bytes: Buffer.from('y'), name: 'b.jpg' },
        ],
      ],
    ])('%s is 400 ORDER_ISSUE_PHOTO_INVALID, never multer text', async (_label, files) => {
      const res = await post({ files, locale: 'ar' });

      expect(res.status).toBe(400);
      expect(errorOf(res.body)).toMatchObject({
        code: 'ORDER_ISSUE_PHOTO_INVALID',
        message: localizeError('ORDER_ISSUE_PHOTO_INVALID', 'ar'),
      });
      expect(JSON.stringify(res.body)).not.toMatch(/Unexpected|Too many files/);
      expect(create).not.toHaveBeenCalled();
    });

    it("the handler's own errors pass through unchanged", async () => {
      create.mockRejectedValueOnce(new BadRequestException(appError('ORDER_ISSUE_NOT_ELIGIBLE')));

      const res = await post({ files: [{ field: 'photo', bytes: Buffer.from('x') }] });

      expect(res.status).toBe(400);
      expect(errorOf(res.body).code).toBe('ORDER_ISSUE_NOT_ELIGIBLE');
    });
  });
});
