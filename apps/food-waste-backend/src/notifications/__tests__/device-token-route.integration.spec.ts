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

import { assertResponseContract } from '../../../test/helpers/api-contract';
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
    const json = (await res.json()) as Json;
    assertResponseContract({
      method: 'POST',
      path: '/notifications/device-token',
      status: res.status,
      body: json,
    });
    return { status: res.status, json };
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

  describe('the Android Offers channel', () => {
    const offersOf = async () => {
      const [state] = await states();
      return { channel: state?.['offersChannel'], checkedAt: state?.['offersChannelCheckedAt'] };
    };

    it.each(['enabled', 'disabled', 'unknown', 'unsupported'])(
      'stores %s from an Android report, checked at the server time',
      async offersChannel => {
        const before = Date.now();
        const reply = await register({ deviceToken: 'tok-a', platform: 'android', offersChannel });

        expect(reply.status).toBe(201);
        const { channel, checkedAt } = await offersOf();
        expect(channel).toBe(offersChannel);
        expect(checkedAt).toBeInstanceOf(Date);
        // Server time: within the request, never a value the phone sent.
        expect((checkedAt as Date).getTime()).toBeGreaterThanOrEqual(before - 5_000);
        expect((checkedAt as Date).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
      },
    );

    it('a report from an iPhone carrying a channel state is not stored', async () => {
      await register({ deviceToken: 'tok-a', platform: 'ios', offersChannel: 'disabled' });

      expect(await states()).toEqual([
        {
          tokenHash: hashToken('tok-a'),
          osPermission: 'unknown',
          platform: 'ios',
          updatedAt: expect.any(Date),
        },
      ]);
    });

    it('a later iPhone report keeps the stored Android state as it was', async () => {
      await register({ deviceToken: 'tok-a', platform: 'android', offersChannel: 'disabled' });
      const stored = await offersOf();

      await register({ deviceToken: 'tok-a', platform: 'ios', offersChannel: 'enabled' });

      expect(await offersOf()).toEqual(stored);
    });

    it.each([
      ['an unknown platform', { platform: 'windows' }],
      ['no platform', {}],
    ])(
      'a later report from %s on a phone stored as Android is stored, checked again',
      async (_label, platform) => {
        await register({ deviceToken: 'tok-a', platform: 'android', offersChannel: 'disabled' });
        const first = await offersOf();
        await new Promise(resolve => setTimeout(resolve, 5));

        const reply = await register({
          deviceToken: 'tok-a',
          ...platform,
          offersChannel: 'enabled',
        });

        expect(reply.status).toBe(201);
        const second = await offersOf();
        expect(second.channel).toBe('enabled');
        expect((second.checkedAt as Date).getTime()).toBeGreaterThan(
          (first.checkedAt as Date).getTime(),
        );
        // The stored platform is the one used, and it stays.
        expect(await states()).toEqual([expect.objectContaining({ platform: 'android' })]);
      },
    );

    it.each<[string, Json | null]>([
      ['a new device', null],
      ['a device stored as an iPhone', { platform: 'ios' }],
      ['a device stored without a platform', { osPermission: 'granted' }],
    ])(
      'a report without a known platform for %s stores no channel state',
      async (_label, earlier) => {
        if (earlier !== null) {
          await register({ deviceToken: 'tok-a', ...earlier });
        }

        const reply = await register({ deviceToken: 'tok-a', offersChannel: 'disabled' });

        expect(reply.status).toBe(201);
        const [state] = await states();
        expect(state).not.toHaveProperty('offersChannel');
        expect(state).not.toHaveProperty('offersChannelCheckedAt');
      },
    );

    it('a report without a channel state keeps the stored one and its check time', async () => {
      await register({ deviceToken: 'tok-a', platform: 'android', offersChannel: 'disabled' });
      const stored = await offersOf();

      await register({ deviceToken: 'tok-a', platform: 'android', osPermission: 'granted' });

      expect(await offersOf()).toEqual(stored);
      expect(stored.channel).toBe('disabled');
    });

    it('a null channel state (let through by @IsOptional) counts as none: the stored one stays', async () => {
      await register({ deviceToken: 'tok-a', platform: 'android', offersChannel: 'disabled' });
      const stored = await offersOf();

      const reply = await register({
        deviceToken: 'tok-a',
        platform: 'android',
        offersChannel: null,
      });

      expect(reply.status).toBe(201);
      expect(await offersOf()).toEqual(stored);
    });

    it('a device that never reported one has none', async () => {
      await register({ deviceToken: 'tok-a', platform: 'android', osPermission: 'granted' });

      const [state] = await states();
      expect(state).not.toHaveProperty('offersChannel');
      expect(state).not.toHaveProperty('offersChannelCheckedAt');
    });

    it('a re-enabled channel replaces the disabled one, with a new check time', async () => {
      await register({ deviceToken: 'tok-a', platform: 'android', offersChannel: 'disabled' });
      const first = await offersOf();
      await new Promise(resolve => setTimeout(resolve, 5));

      await register({ deviceToken: 'tok-a', platform: 'android', offersChannel: 'enabled' });

      const second = await offersOf();
      expect(second.channel).toBe('enabled');
      expect((second.checkedAt as Date).getTime()).toBeGreaterThan(
        (first.checkedAt as Date).getTime(),
      );
    });

    it.each(['off', 'ENABLED', 'blocked', 1])(
      'refuses a channel state it does not know (%j), and stores nothing',
      async offersChannel => {
        const reply = await register({ deviceToken: 'tok-a', platform: 'android', offersChannel });

        expect(reply.status).toBe(400);
        expect(reply.json['errors']).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ field: 'offersChannel', code: 'VALIDATION_ENUM' }),
          ]),
        );
        expect(await states()).toEqual([]);
      },
    );
  });

  it.each<[string, Json | null, string]>([
    ['keeps the stored permission', { platform: 'android', osPermission: 'denied' }, 'denied'],
    ['starts a new device at unknown', null, 'unknown'],
  ])(
    'a null permission (let through by @IsOptional) counts as none: %s',
    async (_label, earlier, expected) => {
      if (earlier !== null) {
        await register({ deviceToken: 'tok-a', ...earlier });
      }

      const reply = await register({ deviceToken: 'tok-a', osPermission: null });

      expect(reply.status).toBe(201);
      expect(await states()).toEqual([expect.objectContaining({ osPermission: expected })]);
    },
  );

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
