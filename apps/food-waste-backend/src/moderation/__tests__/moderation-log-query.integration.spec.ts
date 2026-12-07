/**
 * The moderation log routes' query strings, over HTTP against a real MongoDB.
 *
 * Before: `ModerationLogQueryDto` had no class-validator decorator, so with
 * the global `forbidNonWhitelisted` every filter key was refused and
 * `GET /moderation/logs` only answered with no query at all. Its `sortBy`
 * reached `$sort` as any text (`$where` made MongoDB fail: 500), and an
 * unreadable `startDate` became an Invalid Date that MongoDB or
 * `toISOString()` turned into a 500.
 *
 * Real: ModerationLogController, ModerationLogService and its model, the
 * moderation guards, the global pipe and filter. Stubbed: JwtAuthGuard, which
 * sets the caller (an admin, or a moderator where a test says so).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local <this file>
 */

import { UserRole } from '@foodwaste/shared';
import { type CanActivate, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { EN } from '../../common/errors/catalog/en';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { ModerationLogController } from '../controllers/moderation-log.controller';
import {
  LogCategory,
  LogLevel,
  ModerationLog,
  type ModerationLogDocument,
  ModerationLogSchema,
} from '../schemas/moderation-log.schema';
import { ModerationLogService } from '../services/moderation-log.service';

type Json = Record<string, unknown>;

const ADMIN_ID = new Types.ObjectId();
const OTHER_ID = new Types.ObjectId();
const TARGET_ID = new Types.ObjectId();

describe('moderation log query strings (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let logs: Model<ModerationLogDocument>;
  let role: UserRole = UserRole.ADMIN;

  const caller: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      ctx.switchToHttp().getRequest<{ user?: unknown }>().user = {
        userId: ADMIN_ID.toHexString(),
        email: 'admin@test.tn',
        role,
      };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), {
          dbName: `moderation_log_query_${process.pid}_${Date.now()}`,
        }),
        MongooseModule.forFeature([{ name: ModerationLog.name, schema: ModerationLogSchema }]),
      ],
      controllers: [ModerationLogController],
      providers: [ModerationLogService],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(caller)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    connection = moduleRef.get<Connection>(getConnectionToken());
    logs = moduleRef.get<Model<ModerationLogDocument>>(getModelToken(ModerationLog.name));

    const entry = (over: Json, createdAt: string): Json => ({
      level: LogLevel.INFO,
      category: LogCategory.USER_ACTION,
      action: 'warn_user',
      description: 'entry',
      performedBy: ADMIN_ID,
      isAutomated: false,
      tags: [],
      createdAt: new Date(createdAt),
      updatedAt: new Date(createdAt),
      ...over,
    });
    // Raw inserts keep the given createdAt (timestamps would overwrite it).
    await logs.collection.insertMany([
      entry({ action: 'a_first', tags: ['spam'] }, '2026-11-01T10:00:00Z'),
      entry(
        { level: LogLevel.CRITICAL, action: 'b_second', targetId: TARGET_ID },
        '2026-11-10T10:00:00Z',
      ),
      entry(
        {
          category: LogCategory.SYSTEM_EVENT,
          action: 'c_third',
          isAutomated: true,
          performedBy: OTHER_ID,
          tags: ['auto', 'spam'],
        },
        '2026-11-20T10:00:00Z',
      ),
    ]);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(() => {
    role = UserRole.ADMIN;
  });

  const get = async (path: string): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, body: (await res.json()) as Json };
  };

  const actions = (body: Json): string[] =>
    (body['data'] as Array<{ action: string }>).map(log => log.action);

  describe('GET /moderation/logs', () => {
    it('lists every entry, newest first, with no query', async () => {
      const { status, body } = await get('/moderation/logs');

      expect(status).toBe(200);
      expect(actions(body)).toEqual(['c_third', 'b_second', 'a_first']);
      expect(body['pagination']).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });
    });

    it.each([
      ['level=critical', ['b_second']],
      ['category=system_event', ['c_third']],
      [`performedBy=${OTHER_ID.toHexString()}`, ['c_third']],
      [`targetId=${TARGET_ID.toHexString()}`, ['b_second']],
      ['isAutomated=true', ['c_third']],
      ['isAutomated=false', ['b_second', 'a_first']],
      ['tags=auto', ['c_third']],
      ['tags=spam', ['c_third', 'a_first']],
      ['tags=auto&tags=nothing', ['c_third']],
      ['startDate=2026-11-05', ['c_third', 'b_second']],
      ['endDate=2026-11-15T00:00:00Z', ['b_second', 'a_first']],
      ['startDate=2026-11-05&endDate=2026-11-15', ['b_second']],
      ['sortBy=action&sortOrder=asc', ['a_first', 'b_second', 'c_third']],
      ['sortBy=createdAt&sortOrder=asc', ['a_first', 'b_second', 'c_third']],
      ['sortBy=action', ['c_third', 'b_second', 'a_first']],
      ['page=2&limit=1', ['b_second']],
      ['limit=500', ['c_third', 'b_second', 'a_first']],
    ])('filters with %s', async (query, expected) => {
      const { status, body } = await get(`/moderation/logs?${query}`);

      expect(status).toBe(200);
      expect(actions(body)).toEqual(expected);
    });

    it('answers a page size above 100 with 100', async () => {
      const { body } = await get('/moderation/logs?limit=500');

      expect(body['pagination']).toMatchObject({ limit: 100 });
    });

    it.each([
      ['sortBy=$where', 'VALIDATION_ENUM'],
      ['sortBy=description', 'VALIDATION_ENUM'],
      ['sortBy=createdAt&sortBy=level', 'VALIDATION_ENUM'],
      ['sortOrder=sideways', 'VALIDATION_ENUM'],
      ['level=loud', 'VALIDATION_ENUM'],
      ['category=other', 'VALIDATION_ENUM'],
      ['performedBy=abcdefghijkl', 'VALIDATION_ID'],
      ['targetId=nope', 'VALIDATION_ID'],
      ['isAutomated=maybe', 'VALIDATION_BOOLEAN'],
      [
        'tags=a&tags=b&tags=c&tags=d&tags=e&tags=f&tags=g&tags=h&tags=i&tags=j&tags=k&tags=l&tags=m&tags=n&tags=o&tags=p&tags=q&tags=r&tags=s&tags=t&tags=u',
        'VALIDATION_LIST_MAX',
      ],
      [`tags=${'x'.repeat(101)}`, 'VALIDATION_MAX_LENGTH'],
      ['unknown=1', 'VALIDATION_NOT_ALLOWED'],
    ])('refuses %s with 400 %s', async (query, code) => {
      const { status, body } = await get(`/moderation/logs?${query}`);

      expect(status).toBe(400);
      expect(body['code']).toBe('VALIDATION_FAILED');
      expect(body['errors']).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
    });

    it.each([['startDate=yesterday'], ['endDate=2026-W01'], ['startDate=2026-02-30']])(
      'refuses %s with 400 INVALID_DATE',
      async query => {
        const { status, body } = await get(`/moderation/logs?${query}`);

        expect(status).toBe(400);
        expect(body).toMatchObject({ code: 'INVALID_DATE', message: EN.INVALID_DATE });
      },
    );

    it.each([['page=0'], ['limit=-1'], ['limit=abc'], ['page=1.5']])(
      'refuses %s with 400 INVALID_PAGINATION',
      async query => {
        const { status, body } = await get(`/moderation/logs?${query}`);

        expect(status).toBe(400);
        expect(body).toMatchObject({ code: 'INVALID_PAGINATION' });
      },
    );
  });

  describe('GET /moderation/logs/statistics', () => {
    it('counts within the given range and echoes it', async () => {
      const { status, body } = await get(
        '/moderation/logs/statistics?startDate=2026-11-05&endDate=2026-11-15',
      );

      expect(status).toBe(200);
      expect(body['data']).toMatchObject({
        totalActions: 1,
        dateRange: {
          startDate: '2026-11-05T00:00:00.000Z',
          endDate: '2026-11-15T00:00:00.000Z',
        },
      });
    });

    it.each([['startDate=yesterday'], ['endDate=20261207'], ['startDate=2026-W01']])(
      'refuses %s with 400 INVALID_DATE, never 500',
      async query => {
        const { status, body } = await get(`/moderation/logs/statistics?${query}`);

        expect(status).toBe(400);
        expect(body).toMatchObject({ code: 'INVALID_DATE' });
      },
    );
  });

  describe('GET /moderation/logs/my-activity', () => {
    it("lists the caller's own entries within the range", async () => {
      const { status, body } = await get(
        '/moderation/logs/my-activity?startDate=2026-11-05&limit=500',
      );

      expect(status).toBe(200);
      expect(actions(body)).toEqual(['b_second']);
    });

    it.each([
      ['startDate=yesterday', 'INVALID_DATE'],
      ['endDate=2026-W01', 'INVALID_DATE'],
      ['limit=0', 'INVALID_PAGINATION'],
      ['limit=abc', 'INVALID_PAGINATION'],
    ])('refuses %s with 400 %s', async (query, code) => {
      role = UserRole.MODERATOR;
      const { status, body } = await get(`/moderation/logs/my-activity?${query}`);

      expect(status).toBe(400);
      expect(body).toMatchObject({ code });
    });
  });

  describe('GET /moderation/logs/user/:userId/history', () => {
    it('caps the history at 50 and refuses a malformed limit', async () => {
      expect(
        (await get(`/moderation/logs/user/${TARGET_ID.toHexString()}/history?limit=500`)).status,
      ).toBe(200);
      const refused = await get(`/moderation/logs/user/${TARGET_ID.toHexString()}/history?limit=x`);
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ code: 'INVALID_PAGINATION' });
    });
  });
});
