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
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await app.close();
  });

  beforeEach(async () => {
    await configs.deleteMany({});
  });

  /** The export documents no response body (open-work), so no contract to hold it to. */
  const UNDOCUMENTED = new Set(['/admin/config/export']);

  const get = async (path: string): Promise<{ status: number; data: Json }> => {
    const res = await fetch(`${base}${path}`);
    if (!UNDOCUMENTED.has(path)) {
      await assertFetchContract('GET', path, res);
    }
    const body = (await res.json()) as { data: Json };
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
});
