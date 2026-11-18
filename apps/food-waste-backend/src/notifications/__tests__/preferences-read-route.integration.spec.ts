/**
 * GET /notifications/preferences never creates a record (owner, 2026-11-14).
 * A user who never saved preferences gets today's defaults with null
 * timestamps, and the row appears only with the first change. Real: the
 * controller, NotificationPreferencesService and its collection on a replica
 * set, every 2xx body held to `packages/shared/openapi.json`.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/preferences-read-route
 */
import { UserRole } from '@foodwaste/shared';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { NotificationsController } from '../controllers/notifications.controller';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { NotificationService } from '../services/notification.service';

import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';

type Json = Record<string, unknown>;

describe('GET /notifications/preferences writes nothing (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let caller: Types.ObjectId;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: caller.toHexString(), email: 'caller@test.tn', role: UserRole.CONSUMER };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), {
          dbName: `preferences_read_route_${Date.now()}`,
        }),
        MongooseModule.forFeature([
          { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
        ]),
      ],
      controllers: [NotificationsController],
      providers: [
        NotificationPreferencesService,
        { provide: NotificationService, useValue: {} },
        { provide: EventBusService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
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
    connection = moduleRef.get<Connection>(getConnectionToken());
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    caller = new Types.ObjectId();
    await connection.collection('notification_preferences').deleteMany({});
  });

  const rows = async (): Promise<number> => {
    const count = await connection
      .collection('notification_preferences')
      .countDocuments({ userId: caller });
    return count;
  };

  const read = async (): Promise<Json> => {
    const res = await fetch(`${base}/notifications/preferences`);
    await assertFetchContract('GET', '/notifications/preferences', res);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Json };
    return body.data;
  };

  it("answers today's defaults with null timestamps, and stores no row", async () => {
    const first = await read();
    await read();

    expect(first).toMatchObject({
      userId: caller.toHexString(),
      globalPushEnabled: true,
      globalEmailEnabled: true,
      globalSmsEnabled: false,
      deviceTokens: [],
      createdAt: null,
      updatedAt: null,
    });
    expect(first['channels']).toMatchObject({ offers: { push: true, email: false, sms: false } });
    expect(await rows()).toBe(0);
  });

  it('the first change creates the row, and the read then answers it', async () => {
    const res = await fetch(`${base}/notifications/preferences`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ globalPushEnabled: false }),
    });
    await assertFetchContract('PATCH', '/notifications/preferences', res);
    expect(res.ok).toBe(true);
    expect(await rows()).toBe(1);

    const after = await read();

    expect(after['globalPushEnabled']).toBe(false);
    expect(typeof after['createdAt']).toBe('string');
  });
});
