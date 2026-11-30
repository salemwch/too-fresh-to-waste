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
import { NotificationChannel } from '../types/notification.types';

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

  const patch = async (body: unknown): Promise<Response> => {
    const res = await fetch(`${base}/notifications/preferences`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res;
  };
  const stored = async (): Promise<Record<string, unknown> | undefined> => {
    const row = await connection.collection('notification_preferences').findOne({ userId: caller });
    return row?.['channels'] as Record<string, unknown> | undefined;
  };

  // Owner, 2026-11-22: security is not a switch.
  it('lists every settable category and never security, with or without a stored one', async () => {
    const settable = Object.values(NotificationChannel).filter(
      c => c !== NotificationChannel.SECURITY,
    );
    expect(Object.keys((await read())['channels'] as Json).sort()).toEqual([...settable].sort());

    await connection.collection('notification_preferences').insertOne({
      userId: caller,
      channels: { security: { push: false, email: false, sms: false } },
    });

    const listed = (await read())['channels'] as Json;
    expect(listed).not.toHaveProperty('security');
    expect(Object.keys(listed).sort()).toEqual([...settable].sort());
  });

  it('one switch sent changes that switch only; the others read as before', async () => {
    const res = await patch({ channels: { driver_jobs: { push: false } } });
    await assertFetchContract('PATCH', '/notifications/preferences', res);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Json };

    const expected = { push: false, email: false, sms: false };
    expect((body.data['channels'] as Json)['driver_jobs']).toEqual(expected);
    expect(((await read())['channels'] as Json)['driver_jobs']).toEqual(expected);
    // Every other category kept its defaults.
    expect(((await read())['channels'] as Json)['offers']).toEqual({
      push: true,
      email: false,
      sms: false,
    });
  });

  it('one switch sent over a stored entry that is not an object replaces it: defaults under that switch', async () => {
    // What the version before stored for `{ channels: { offers: null } }`.
    await connection.collection('notification_preferences').insertOne({
      userId: caller,
      channels: { offers: null },
    });

    const res = await patch({ channels: { offers: { email: true } } });

    expect(res.status).toBe(200);
    expect((await stored())?.['offers']).toEqual({ push: true, email: true, sms: false });
  });

  it('two writes to different switches of one category both land', async () => {
    await patch({ channels: { order_updates: { email: false } } });
    await patch({ channels: { order_updates: { sms: true } } });

    expect(((await read())['channels'] as Json)['order_updates']).toEqual({
      push: true,
      email: false,
      sms: true,
    });
    expect((await stored())?.['order_updates']).toMatchObject({ email: false, sms: true });
  });

  it.each([
    ['security', { security: { push: false } }],
    ['an unknown category', { weekly: { push: false } }],
    ['an empty entry', { offers: {} }],
    ['an unknown switch', { offers: { push: false, whatsapp: true } }],
    ['a switch that is not a boolean', { offers: { push: 'off' } }],
    ['an entry that is not an object', { offers: true }],
  ])('refuses %s with 400, and writes nothing', async (_name, channels) => {
    const res = await patch({ globalPushEnabled: false, channels });

    expect(res.status).toBe(400);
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
