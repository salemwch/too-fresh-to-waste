/**
 * An admin changes a store's status through one route only:
 * `PATCH /admin/establishments/:establishmentId/status`, with its DTO, its
 * audit entry, the PENDING refusal and the store-stop handling.
 *
 * `PATCH /establishments/:id/status`, `:id/verify` and `:id/reject` were a
 * second way in: a raw `status` body, no audit, no PENDING refusal. No client
 * called them, so they are gone; this proves over real HTTP, against a real
 * MongoDB, that they answer 404 and write nothing, and that the admin route
 * still changes the status.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/establishments/__tests__/legacy-status-routes.integration.spec.ts
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { EstablishmentManagementController } from '../../admin/controllers/establishment-management.controller';
import { EstablishmentManagementService } from '../../admin/services/establishment-management.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { EstablishmentsController } from '../establishments.controller';
import { EstablishmentsService } from '../establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../schemas/establishment.schema';

const MONGO_URI = requireMongoTestUri();
const ADMIN = { userId: new Types.ObjectId().toHexString(), role: UserRole.ADMIN };

describe('an admin changes a store status through the admin route only (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let app: INestApplication;
  let base: string;
  const logEstablishmentAction = jest.fn().mockResolvedValue(undefined);

  const signedInAdmin: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'ops@toofreshtowaste.com', ...ADMIN };
      return true;
    },
  };
  const cacheService = {
    getOrSet: async <T>(_key: string, load: () => Promise<T>): Promise<T> => {
      const value = await load();
      return value;
    },
    del: jest.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `legacy_status_routes_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;

    // Built from their prototypes, as the other HTTP specs here build them.
    const establishments = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(establishments, {
      defaultBag: defaultBagListingStub(),
      establishmentModel,
      cacheService,
      eventEmitter: { emit: jest.fn() },
      logger: new Logger('EstablishmentsServiceSpec'),
      storePages: storePageRevalidationStub(),
    });
    const admin = Object.create(
      EstablishmentManagementService.prototype,
    ) as EstablishmentManagementService;
    Object.assign(admin, {
      defaultBag: defaultBagListingStub(),
      establishmentModel,
      orderModel: connection.model('Order', OrderSchema),
      offerModel: connection.model('Offer', OfferSchema),
      auditService: { logEstablishmentAction },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      configService: { get: jest.fn() },
      regexSecurityUtil: {},
      notificationService: { sendNotification: jest.fn().mockResolvedValue({ success: true }) },
      cacheService,
      logger: new Logger('EstablishmentManagementServiceSpec'),
      storePages: storePageRevalidationStub(),
      // The stop itself is store-stop.integration.spec.ts; here only the route.
      storeStop: {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
        settle: jest.fn().mockResolvedValue(null),
        settlePending: jest.fn().mockResolvedValue(0),
      },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentsController, EstablishmentManagementController],
      providers: [
        { provide: EstablishmentsService, useValue: establishments },
        { provide: EstablishmentManagementService, useValue: admin },
        { provide: SupabaseStorageService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedInAdmin)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  beforeEach(async () => {
    logEstablishmentAction.mockClear();
    await establishmentModel.collection.deleteMany({});
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function shop(status: EstablishmentStatus): Promise<string> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      ownerId: new Types.ObjectId(),
      name: 'Boulangerie Lac',
      description: 'Pain et viennoiseries du jour.',
      type: 'bakery',
      status,
      isActive: status === EstablishmentStatus.ACTIVE,
      isVerified: false,
      isDeleted: false,
      phoneNumber: '+21622123456',
      email: 'lac@example.tn',
      address: {
        street: '1 Rue du Lac',
        city: 'Tunis',
        postalCode: '1053',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.23, 36.84] },
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    return _id.toHexString();
  }

  const patch = async (path: string, body: Record<string, unknown>) => {
    const res = await fetch(`${base}${path}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.status;
  };

  it.each([
    ['status', EstablishmentStatus.PENDING, { status: EstablishmentStatus.SUSPENDED }],
    ['verify', EstablishmentStatus.PENDING, {}],
    ['reject', EstablishmentStatus.PENDING, { reason: 'Not a real shop' }],
  ])(
    'PATCH /establishments/:id/%s answers 404 to an admin and writes nothing',
    async (route, from, body) => {
      const id = await shop(from);
      const before = await establishmentModel.collection.findOne({ _id: new Types.ObjectId(id) });

      expect(await patch(`/establishments/${id}/${route}`, body)).toBe(404);

      expect(await establishmentModel.collection.findOne({ _id: new Types.ObjectId(id) })).toEqual(
        before,
      );
    },
  );

  it('PATCH /admin/establishments/:id/status changes the status, records the stop and audits it', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE);

    expect(
      await patch(`/admin/establishments/${id}/status`, {
        status: EstablishmentStatus.SUSPENDED,
        reason: 'Hygiene inspection',
        sendNotification: false,
      }),
    ).toBe(200);

    const stored = await establishmentModel.findById(id).lean();
    expect(stored?.status).toBe(EstablishmentStatus.SUSPENDED);
    expect(stored?.isActive).toBe(false);
    expect(stored?.tradingStop).toMatchObject({
      code: 'STORE_SUSPENDED',
      reason: 'Hygiene inspection',
    });
    expect(logEstablishmentAction).toHaveBeenCalledTimes(1);
  });
});
