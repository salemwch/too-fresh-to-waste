/**
 * The admin configuration reads never create a record (owner, 2026-11-14: a
 * GET never writes). With nothing stored, `GET /admin/config` and its export
 * answer the default configuration, and the first save stores the first
 * version from it. Real: the controller, SystemConfigService and its
 * collection on a replica set, over HTTP. The answers of `GET` and `PUT
 * /admin/config` are held to `openapi.json` (`SystemConfigResponseDto`);
 * the export documents no body yet, so its answer is not.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/admin/__tests__/system-config-read-only
 */
import { UserRole } from '@foodwaste/shared';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { SystemConfigController } from '../controllers/system-config.controller';
import { AdminOnlyGuard } from '../guards/admin-only.guard';
import {
  SystemConfig,
  SystemConfigSchema,
  type SystemConfigDocument,
} from '../schemas/system-config.schema';
import { AdminAuditService } from '../services/admin-audit.service';
import { SystemConfigService } from '../services/system-config.service';

import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';

type Json = Record<string, unknown>;

describe('The admin configuration reads write nothing (HTTP, real MongoDB)', () => {
  let app: INestApplication;
  let base: string;
  let connection: Connection;
  let configs: Model<SystemConfigDocument>;

  const admin: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = {
        userId: new Types.ObjectId().toHexString(),
        email: 'admin@test.tn',
        role: UserRole.ADMIN,
      };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(requireMongoTestUri(), {
          dbName: `system_config_read_only_${process.pid}_${Date.now()}`,
        }),
        MongooseModule.forFeature([{ name: SystemConfig.name, schema: SystemConfigSchema }]),
      ],
      controllers: [SystemConfigController],
      providers: [
        SystemConfigService,
        { provide: AdminAuditService, useValue: { logSystemAction: jest.fn() } },
        { provide: EventBusService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(admin)
      .overrideGuard(AdminOnlyGuard)
      .useValue(admin)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    connection = moduleRef.get<Connection>(getConnectionToken());
    configs = moduleRef.get<Model<SystemConfigDocument>>(getModelToken(SystemConfig.name));
    // The schema's indexes, built before the first test writes.
    await configs.init();
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    await configs.deleteMany({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Every answer is held to `openapi.json` before the test reads it. */
  const get = async <T = Json>(path: string): Promise<{ status: number; data: T }> => {
    const res = await fetch(`${base}${path}`);
    await assertFetchContract('GET', path, res);
    const body = (await res.json()) as { data: T };
    return { status: res.status, data: body.data };
  };

  const save = async (body: Json): Promise<{ status: number; data: Json }> => {
    const res = await fetch(`${base}/admin/config`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    await assertFetchContract('PUT', '/admin/config', res);
    const json = (await res.json()) as { data: Json };
    return { status: res.status, data: json.data };
  };

  it('nothing stored: GET answers the default configuration, twice, and stores none', async () => {
    const first = await get('/admin/config');
    await get('/admin/config');

    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({
      version: '1.0.0',
      isActive: true,
      platformSettings: { maintenanceMode: false, allowNewRegistrations: true },
    });
    expect(await configs.countDocuments()).toBe(0);
  });

  it('nothing stored: the export answers the default configuration and stores none', async () => {
    const exported = await get('/admin/config/export');

    expect(exported.status).toBe(200);
    expect(exported.data).toMatchObject({
      version: '1.0.0',
      platformSettings: { maintenanceMode: false },
    });
    expect(await configs.countDocuments()).toBe(0);
  });

  it('the first save stores the first version, built on the defaults, and GET answers it', async () => {
    const saved = await save({
      platformSettings: { maintenanceMode: true },
      description: 'First save',
    });

    expect(saved.status).toBe(200);
    const stored = await configs.find().lean();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      isActive: true,
      version: saved.data['version'],
      platformSettings: { maintenanceMode: true, allowNewRegistrations: true },
    });
    expect(saved.data['version']).not.toBe('1.0.0');

    const read = await get('/admin/config');
    expect(read.data).toMatchObject({
      version: saved.data['version'],
      platformSettings: { maintenanceMode: true },
    });
  });

  it('a stored configuration is answered as it is, and a read writes nothing', async () => {
    await save({ platformSettings: { allowNewRegistrations: false } });
    const before = await configs.find().lean();

    const read = await get('/admin/config');

    expect(read.data).toMatchObject({ platformSettings: { allowNewRegistrations: false } });
    expect(await configs.find().lean()).toEqual(before);
  });

  it('a stored version is exported in its stored form, under the documented answer', async () => {
    const saved = await save({ platformSettings: { maintenanceMode: true } });

    const exported = await get(`/admin/config/export?version=${String(saved.data['version'])}`);

    expect(exported.data).toMatchObject({
      version: saved.data['version'],
      platformSettings: { maintenanceMode: true, maxOrderValue: 1000 },
      paymentSettings: { payoutFrequency: 'weekly' },
    });
    expect(Number.isNaN(Date.parse(String(exported.data['exportedAt'])))).toBe(false);
  });

  describe('history and rollback', () => {
    const rollback = async (version: string): Promise<{ status: number; data: Json }> => {
      const path = `/admin/config/rollback/${encodeURIComponent(version)}`;
      const res = await fetch(`${base}${path}`, { method: 'POST' });
      await assertFetchContract('POST', path, res);
      const json = (await res.json()) as { data: Json };
      return { status: res.status, data: json.data };
    };

    it('nothing stored: the history is empty', async () => {
      const history = await get<Json[]>('/admin/config/history');

      expect(history.status).toBe(200);
      expect(history.data).toEqual([]);
    });

    it('the history lists the saved version in the documented answer', async () => {
      const saved = await save({ platformSettings: { maintenanceMode: true } });

      const history = await get<Json[]>('/admin/config/history');

      expect(history.data).toHaveLength(1);
      expect(history.data[0]).toMatchObject({
        version: saved.data['version'],
        isActive: true,
        platformSettings: { maintenanceMode: true },
      });
    });

    it('a second save and a rollback each store a new active version, and GET answers it', async () => {
      const first = await save({ platformSettings: { maintenanceMode: true } });
      const second = await save({ platformSettings: { maintenanceMode: false } });

      expect([first.status, second.status]).toEqual([200, 200]);
      expect((await get('/admin/config')).data).toMatchObject({
        version: second.data['version'],
        platformSettings: { maintenanceMode: false },
      });

      const rolledBack = await rollback(String(first.data['version']));

      expect(rolledBack.status).toBe(200);
      expect(rolledBack.data).toMatchObject({
        isActive: true,
        platformSettings: { maintenanceMode: true },
      });
      expect((await get('/admin/config')).data).toMatchObject({
        version: rolledBack.data['version'],
        platformSettings: { maintenanceMode: true },
      });
      const active = await configs.find({ isActive: true }).lean();
      expect(active.map(config => config.version)).toEqual([rolledBack.data['version']]);
    });

    it('a save keeps every stored setting it does not send', async () => {
      const first = {
        platformSettings: {
          allowNewRegistrations: false,
          requireEstablishmentApproval: false,
          maxOffersPerEstablishment: 12,
          platformCommissionRate: 19,
        },
        notificationSettings: { adminEmailAlerts: false, promotionalEmailsEnabled: false },
        securitySettings: { loginAttemptWindow: 30, passwordRequireUppercase: false },
        // A payment save names a provider (validatePaymentSettings checks the save only).
        paymentSettings: {
          stripeEnabled: true,
          payoutFrequency: 'monthly',
          refundProcessingDays: 7,
        },
      };
      expect((await save(first)).status).toBe(200);

      // One field in each group, and a null (`@IsOptional` lets it through),
      // which is not a value either.
      const second = await save({
        platformSettings: { maintenanceMode: true, maxOrderValue: null },
        notificationSettings: { smsEnabled: true },
        securitySettings: { sessionTimeout: 60 },
        paymentSettings: { stripeEnabled: true, automaticPayouts: false },
      });

      expect(second.status).toBe(200);
      const active = await configs.findOne({ isActive: true }).lean();
      expect(active).toMatchObject({
        platformSettings: { ...first.platformSettings, maintenanceMode: true, maxOrderValue: 1000 },
        notificationSettings: { ...first.notificationSettings, smsEnabled: true },
        securitySettings: { ...first.securitySettings, sessionTimeout: 60 },
        paymentSettings: { ...first.paymentSettings, automaticPayouts: false },
      });
    });

    it('the history lists the saved versions, newest first, each in the documented answer', async () => {
      const first = await save({ platformSettings: { maintenanceMode: true } });
      const second = await save({ platformSettings: { maintenanceMode: false } });

      const history = await get<Json[]>('/admin/config/history');

      expect(history.data.map(entry => [entry['version'], entry['isActive']])).toEqual([
        [second.data['version'], true],
        [first.data['version'], false],
      ]);
    });

    it('two saves at once both apply: each builds on the other, one version is active', async () => {
      await save({ platformSettings: { maintenanceMode: false } });

      const answers = await Promise.all([
        save({ platformSettings: { maintenanceMode: true } }),
        save({ platformSettings: { allowNewRegistrations: false } }),
      ]);

      expect(answers.map(answer => answer.status)).toEqual([200, 200]);
      const active = await configs.find({ isActive: true }).lean();
      expect(active).toHaveLength(1);
      expect(active[0]?.platformSettings).toMatchObject({
        maintenanceMode: true,
        allowNewRegistrations: false,
      });
      expect(new Set((await configs.find().lean()).map(config => config.version)).size).toBe(3);
    });

    it('two first saves at once (nothing stored): both apply, one version is active', async () => {
      const answers = await Promise.all([
        save({ platformSettings: { maintenanceMode: true } }),
        save({ platformSettings: { allowNewRegistrations: false } }),
      ]);

      expect(answers.map(answer => answer.status)).toEqual([200, 200]);
      const active = await configs.find({ isActive: true }).lean();
      expect(active).toHaveLength(1);
      expect(active[0]?.platformSettings).toMatchObject({
        maintenanceMode: true,
        allowNewRegistrations: false,
      });
    });

    it('a save overtaken by another between its read and its write builds on it', async () => {
      await save({ platformSettings: { maintenanceMode: false } });
      const switchOff = configs.updateOne.bind(configs);
      let overtaken: { status: number } | undefined;
      // The first save has read the active version inside its transaction;
      // the other one runs to the end before it switches that version off.
      jest.spyOn(configs, 'updateOne').mockImplementationOnce((...args) => {
        const write = (async () => {
          overtaken = await save({ platformSettings: { allowNewRegistrations: false } });
          const result = await switchOff(...args);
          return result;
        })();
        return write as unknown as ReturnType<typeof configs.updateOne>;
      });

      const first = await save({ platformSettings: { maintenanceMode: true } });

      expect([first.status, overtaken?.status]).toEqual([200, 200]);
      const active = await configs.find({ isActive: true }).lean();
      expect(active).toHaveLength(1);
      expect(active[0]?.platformSettings).toMatchObject({
        maintenanceMode: true,
        allowNewRegistrations: false,
      });
    });

    it.each([
      [
        'a save',
        async () => {
          const answer = await save({ platformSettings: { maintenanceMode: false } });
          return answer;
        },
      ],
      [
        'a rollback',
        async (version: string) => {
          const answer = await rollback(version);
          return answer;
        },
      ],
    ])('%s whose new version fails to store leaves the previous one active', async (_, act) => {
      const first = await save({ platformSettings: { maintenanceMode: true } });
      const before = await configs.find().sort({ _id: 1 }).lean();
      jest.spyOn(configs.collection, 'insertOne').mockRejectedValueOnce(new Error('insert failed'));

      const failed = await act(String(first.data['version']));

      expect(failed.status).toBe(500);
      expect(await configs.find().sort({ _id: 1 }).lean()).toEqual(before);
      expect((await get('/admin/config')).data).toMatchObject({
        version: first.data['version'],
        platformSettings: { maintenanceMode: true },
      });
    });
  });
});
