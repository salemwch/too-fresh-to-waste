/**
 * `POST /notifications/sends/:sendId/open` over HTTP on a real replica set
 * (plan 1C, Task 3): the person's own sent push only, counted once, and a
 * 404 that never says whether someone else's row exists. Real: the
 * controller, OutcomeRecorder, NotificationStatsService, the ObjectId pipe,
 * the filter and the envelope. Stand-in: the sign-in (a fixed caller).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/send-open-route
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { NotificationOpenController } from '../controllers/notification-open.controller';
import { NotificationStatsService } from '../outcomes/notification-stats.service';
import { OutcomeRecorder } from '../outcomes/outcome-recorder';
import { NotificationSend, NotificationSendSchema } from '../schemas/notification-send.schema';
import { NotificationStat, NotificationStatSchema } from '../schemas/notification-stat.schema';

type Json = Record<string, unknown>;
const SENT_AT = new Date('2026-10-29T11:00:00.000Z');

describe('the push open route (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let caller: Types.ObjectId;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: caller.toHexString(), email: 'c@test.tn', role: UserRole.CONSUMER };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), { dbName: `send_open_${Date.now()}` }),
        MongooseModule.forFeature([
          { name: NotificationSend.name, schema: NotificationSendSchema },
          { name: NotificationStat.name, schema: NotificationStatSchema },
        ]),
      ],
      controllers: [NotificationOpenController],
      providers: [OutcomeRecorder, NotificationStatsService],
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
    connection = moduleRef.get<Connection>(getConnectionToken());
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    caller = new Types.ObjectId();
    await connection.collection('notification_sends').deleteMany({});
  });

  const row = async (userId: Types.ObjectId, status = 'sent'): Promise<string> => {
    const id = new Types.ObjectId();
    await connection.collection('notification_sends').insertOne({
      _id: id,
      type: 'favorite_back',
      userId,
      offerId: new Types.ObjectId(),
      sendKey: `k:${id.toHexString()}`,
      holdsKey: status === 'sent',
      status,
      dueAt: SENT_AT,
      ...(status === 'sent' ? { sentAt: SENT_AT, copyVersion: 0, locale: 'en' } : {}),
    });
    return id.toHexString();
  };
  const open = async (sendId: string, lang = 'en') => {
    const res = await fetch(`${base}/notifications/sends/${sendId}/open`, {
      method: 'POST',
      headers: { 'accept-language': lang },
    });
    return { status: res.status, json: (await res.json()) as Json };
  };
  const openedAt = async (sendId: string): Promise<unknown> =>
    (
      await connection.collection('notification_sends').findOne({ _id: new Types.ObjectId(sendId) })
    )?.['openedAt'];

  it('the first open answers 200 with when it was opened; a second tap answers the same and changes nothing', async () => {
    const id = await row(caller);

    const first = await open(id);
    const stored = await openedAt(id);
    const second = await open(id);

    expect(first.status).toBe(200);
    expect(first.json['data']).toEqual({ sendId: id, openedAt: (stored as Date).toISOString() });
    expect(second.status).toBe(200);
    expect(second.json['data']).toEqual(first.json['data']);
    expect(await openedAt(id)).toEqual(stored);
  });

  it.each([
    ["another person's push", 'other'],
    ['a push that was skipped', 'skipped'],
    ['an id no row has', 'none'],
  ] as const)('%s: the same translated 404, nothing written', async (_label, kind) => {
    const id =
      kind === 'none'
        ? new Types.ObjectId().toHexString()
        : await row(
            kind === 'other' ? new Types.ObjectId() : caller,
            kind === 'other' ? 'sent' : 'skipped',
          );

    const reply = await open(id, 'fr');

    expect(reply.status).toBe(404);
    expect(reply.json).toMatchObject({
      code: 'NOTIFICATION_SEND_NOT_FOUND',
      message: 'Cette notification est introuvable.',
    });
    expect(await openedAt(id)).toBeUndefined();
  });

  it('a malformed id: 400 INVALID_ID, never a 500', async () => {
    const reply = await open('not-an-id');

    expect(reply.status).toBe(400);
    expect(reply.json).toMatchObject({ code: 'INVALID_ID' });
  });
});
