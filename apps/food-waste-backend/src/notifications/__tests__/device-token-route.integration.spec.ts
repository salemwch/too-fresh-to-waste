/**
 * POST /notifications/device-token over HTTP on a real replica set: what the
 * app reports about the device (platform, OS permission) reaches the stored
 * device state the engine reads. Real: NotificationsController,
 * NotificationPreferencesService, the validation pipe, the exception filter
 * and the envelope. Stand-ins: the sign-in (a fixed caller) and
 * NotificationService (the route never calls it).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/device-token-route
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
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { NotificationsController } from '../controllers/notifications.controller';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../schemas/notification-preference.schema';
import { NotificationPreferencesService } from '../services/notification-preferences.service';
import { NotificationService } from '../services/notification.service';
import { hashToken } from '../utils/push-device-result.util';

const MONGO_URI = requireMongoTestUri();
type Json = Record<string, unknown>;

describe('POST /notifications/device-token (HTTP, real MongoDB)', () => {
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
        MongooseModule.forRoot(MONGO_URI, { dbName: `device_token_route_${Date.now()}` }),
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
    await connection.model(NotificationPreference.name).init();
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(() => {
    caller = new Types.ObjectId();
  });

  const register = async (body: Json) => {
    const res = await fetch(`${base}/notifications/device-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Json };
  };
  const states = async () => {
    const doc = await connection.collection('notification_preferences').findOne({ userId: caller });
    return (doc?.['deviceState'] ?? []) as Json[];
  };

  it('stores the platform and the OS permission the app reports, by token hash', async () => {
    const reply = await register({ deviceToken: 'tok-a', platform: 'ios', osPermission: 'denied' });

    expect(reply.status).toBe(201);
    expect(await states()).toEqual([
      {
        tokenHash: hashToken('tok-a'),
        osPermission: 'denied',
        platform: 'ios',
        updatedAt: expect.any(Date),
      },
    ]);
  });

  it('a later call with the token alone keeps the reported permission', async () => {
    await register({ deviceToken: 'tok-a', platform: 'android', osPermission: 'denied' });

    await register({ deviceToken: 'tok-a' });

    expect(await states()).toEqual([
      expect.objectContaining({ osPermission: 'denied', platform: 'android' }),
    ]);
  });

  it('refuses a permission it does not know, and stores nothing', async () => {
    const reply = await register({ deviceToken: 'tok-a', osPermission: 'maybe' });

    expect(reply.status).toBe(400);
    expect(reply.json['errors']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'osPermission', code: 'VALIDATION_ENUM' }),
      ]),
    );
    expect(await states()).toEqual([]);
  });
});
