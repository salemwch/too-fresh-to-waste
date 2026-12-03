/**
 * An administrator's change to an establishment shows on
 * `GET /establishments/:id` at once, over real HTTP against a real MongoDB.
 *
 * That read is served from a cache entry kept for 30 minutes
 * (`estab:owner:<id>`). The former `PATCH /establishments/:id/status` deleted it, but
 * the admin module's own writes did not: after an approval the shop still
 * answered 404 to customers, a suspended shop still showed as active, and a
 * verified one as unverified, until the entry expired. The same held for the
 * trial-expiry job, the subscription webhook and legal-document uploads,
 * verifications and deletions. A suspension with a reactivation date
 * cleared the entry before writing the schedule, so a read in between cached
 * the shop without it.
 *
 * The cache here stands in for Redis: shared by every caller, values
 * round-trip through JSON, nothing expires during a test.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { subscriptionPrice, UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsController } from '../../establishments/establishments.controller';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { publicMerchantCacheKey } from '../../establishments/utils/establishment-cache-key.util';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { DocumentType } from '../../establishments/DTO/upload-documents.dto';
import { SubscriptionService } from '../../subscription/services/subscription.service';
import type { UpdateEstablishmentStatusDto } from '../dto/establishment-management.dto';
import { EstablishmentManagementService } from '../services/establishment-management.service';
import { TrialExpiryTask } from '../tasks/trial-expiry.task';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const ADMIN_ID = new Types.ObjectId().toHexString();
const ADMIN_EMAIL = 'ops@toofreshtowaste.com';

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
}

describe('Admin changes to an establishment show on its detail read at once (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let admin: EstablishmentManagementService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  const cache = new Map<string, string>();
  const cacheService = {
    getOrSet: async <T>(key: string, load: () => Promise<T>): Promise<T> => {
      const hit = cache.get(key);
      if (hit !== undefined) {
        return JSON.parse(hit) as T;
      }
      const value = await load();
      cache.set(key, JSON.stringify(value));
      return value;
    },
    del: async (key: string): Promise<void> => {
      // A Redis round trip: the entry is gone once the call resolves.
      await Promise.resolve();
      cache.delete(key);
    },
  };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const CONSUMER: Caller = { userId: new Types.ObjectId().toHexString(), role: UserRole.CONSUMER };
  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `establishment_status_cache_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    // The trial-expiry job populates the owner.
    connection.model(User.name, UserSchema);
    await connection.collection('users').insertOne({
      _id: owner,
      role: 'merchant',
      firstName: 'Amel',
      lastName: 'Owner',
    });

    const establishments = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(establishments, {
      defaultBag: defaultBagListingStub(),
      establishmentModel,
      cacheService,
      storePages: storePageRevalidationStub(),
    });

    // Built from its prototype, as the other specs here build services, so the
    // same harness runs whatever the constructor takes; the cache is the one
    // the detail read uses.
    admin = Object.create(
      EstablishmentManagementService.prototype,
    ) as EstablishmentManagementService;
    Object.assign(admin, {
      defaultBag: defaultBagListingStub(),
      establishmentModel,
      orderModel: connection.model('Order', OrderSchema),
      offerModel: connection.model('Offer', OfferSchema),
      auditService: { logEstablishmentAction: jest.fn().mockResolvedValue(undefined) },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      configService: { get: jest.fn() },
      regexSecurityUtil: {},
      notificationService: { sendNotification: jest.fn().mockResolvedValue({ success: true }) },
      cacheService,
      logger: new Logger('EstablishmentManagementServiceSpec'),
      storePages: storePageRevalidationStub(),
      // The stop itself is store-stop.integration.spec.ts; here only the cache.
      storeStop: {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
        settle: jest.fn().mockResolvedValue(null),
        settlePending: jest.fn().mockResolvedValue(0),
      },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentsController],
      providers: [
        { provide: EstablishmentsService, useValue: establishments },
        { provide: SupabaseStorageService, useValue: {} },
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
  }, 60_000);

  beforeEach(async () => {
    cache.clear();
    await establishmentModel.collection.deleteMany({});
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function shop(status: EstablishmentStatus, extra: Json = {}): Promise<string> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      ownerId: owner,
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
      ...extra,
    } as never);
    return _id.toHexString();
  }

  async function read(id: string, who: Caller): Promise<{ status: number; data: Json }> {
    caller = who;
    const res = await fetch(`${base}/establishments/${id}`);
    const json = (await res.json()) as Json;
    return { status: res.status, data: (json['data'] ?? {}) as Json };
  }

  const setStatus = async (id: string, status: EstablishmentStatus): Promise<void> => {
    await admin.updateEstablishmentStatus(
      id,
      {
        status,
        reason: 'Hygiene inspection',
        sendNotification: false,
      } as UpdateEstablishmentStatusDto,
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );
  };

  it('an approval shows to customers at once', async () => {
    const id = await shop(EstablishmentStatus.PENDING);
    expect((await read(id, CONSUMER)).status).toBe(404);

    await admin.approveEstablishment(
      id,
      { approved: true },
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );

    const after = await read(id, CONSUMER);
    expect(after.status).toBe(200);
    expect(after.data['status']).toBe(EstablishmentStatus.ACTIVE);
  });

  describe('the sign-up check of a Google place', () => {
    const PLACE = 'ChIJ-lac-bakery';
    const available = async (): Promise<unknown> => {
      const res = await fetch(`${base}/establishments/check-place/${PLACE}`);
      const json = (await res.json()) as Json;
      return (json['data'] as Json)['available'];
    };

    it('an approval claims the place at once', async () => {
      const id = await shop(EstablishmentStatus.PENDING, { googlePlaceId: PLACE });
      expect(await available()).toBe(true);

      await admin.approveEstablishment(
        id,
        { approved: true },
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(await available()).toBe(false);
    });

    it('a suspension frees the place at once', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, { googlePlaceId: PLACE, isVerified: true });
      expect(await available()).toBe(false);

      await setStatus(id, EstablishmentStatus.SUSPENDED);

      expect(await available()).toBe(true);
    });
  });

  it('a rejection shows to the owner at once', async () => {
    const id = await shop(EstablishmentStatus.PENDING);
    expect((await read(id, OWNER)).data['status']).toBe(EstablishmentStatus.PENDING);

    await admin.approveEstablishment(
      id,
      { approved: false, reason: 'Documents illisibles' },
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );

    expect((await read(id, OWNER)).data['status']).toBe(EstablishmentStatus.REJECTED);
  });

  it('a suspension shows at once', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE);
    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.ACTIVE);

    await setStatus(id, EstablishmentStatus.SUSPENDED);

    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.SUSPENDED);
  });

  it('a scheduled reactivation shows at once', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, {
      metadata: {
        scheduledReactivation: { status: 'pending', scheduledFor: new Date(Date.now() - DAY_MS) },
      },
    });
    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.SUSPENDED);

    expect(await admin.reactivateDueEstablishments()).toBe(1);

    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.ACTIVE);
  });

  it('a document verification shows at once', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE);
    expect((await read(id, CONSUMER)).data['isVerified']).toBe(false);

    await admin.verifyEstablishmentDocuments(id, ADMIN_ID, ADMIN_EMAIL, '127.0.0.1', 'jest');

    expect((await read(id, CONSUMER)).data['isVerified']).toBe(true);
  });

  it('extending a lapsed trial reactivates the shop at once', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, { subscriptionStatus: 'suspended' });
    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.SUSPENDED);

    await admin.extendTrial(id, { extendByDays: 14 }, ADMIN_ID, ADMIN_EMAIL, '127.0.0.1', 'jest');

    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.ACTIVE);
  });

  it('marking a lapsed subscription paid reactivates the shop at once', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, { subscriptionStatus: 'suspended' });
    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.SUSPENDED);

    await admin.markAsPaid(id, { cycle: 'monthly' }, ADMIN_ID, ADMIN_EMAIL, '127.0.0.1', 'jest');

    expect((await read(id, CONSUMER)).data['status']).toBe(EstablishmentStatus.ACTIVE);
  });

  describe('writes outside the admin status routes', () => {
    const ADMIN: Caller = { userId: ADMIN_ID, role: UserRole.ADMIN };

    it('the trial-expiry job suspending a lapsed trial shows at once', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, {
        subscriptionStatus: 'trial',
        trialEndsAt: new Date(Date.now() - DAY_MS),
      });
      expect((await read(id, ADMIN)).data['subscriptionStatus']).toBe('trial');

      const task = Object.create(TrialExpiryTask.prototype) as TrialExpiryTask;
      Object.assign(task, {
        establishmentModel,
        eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
        cronLock: {
          runExclusive: async (_n: unknown, _t: unknown, run: () => Promise<void>) => {
            await run();
          },
        },
        cacheService,
        logger: new Logger('TrialExpiryTaskSpec'),
        // The stop itself is store-stop.integration.spec.ts; here only the cache.
        storeStop: {
          settleSafely: jest
            .fn()
            .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
          settle: jest.fn().mockResolvedValue(null),
          settlePending: jest.fn().mockResolvedValue(0),
        },
      });
      await task.handleTrialExpiryScan();

      const after = await read(id, ADMIN);
      expect(after.data['subscriptionStatus']).toBe('suspended');
      expect(after.data['isActive']).toBe(false);
    });

    it('the trial-expiry job suspending a lapsed paid subscription shows at once', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, {
        subscriptionStatus: 'paid',
        subscriptionExpiresAt: new Date(Date.now() - DAY_MS),
      });
      expect((await read(id, ADMIN)).data['subscriptionStatus']).toBe('paid');

      const task = Object.create(TrialExpiryTask.prototype) as TrialExpiryTask;
      Object.assign(task, {
        establishmentModel,
        eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
        cronLock: {
          runExclusive: async (_n: unknown, _t: unknown, run: () => Promise<void>) => {
            await run();
          },
        },
        cacheService,
        logger: new Logger('TrialExpiryTaskSpec'),
        // The stop itself is store-stop.integration.spec.ts; here only the cache.
        storeStop: {
          settleSafely: jest
            .fn()
            .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
          settle: jest.fn().mockResolvedValue(null),
          settlePending: jest.fn().mockResolvedValue(0),
        },
      });
      await task.handleTrialExpiryScan();

      expect((await read(id, ADMIN)).data['subscriptionStatus']).toBe('suspended');
    });

    it('a paid subscription (Konnect webhook) reopens the shop at once', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, {
        isActive: false,
        subscriptionStatus: 'suspended',
        lastPaymentRef: 'KONNECT-CACHE-1',
        pendingTier: 'standard',
        pendingCycle: 'monthly',
      });
      expect((await read(id, ADMIN)).data['isActive']).toBe(false);

      const subscriptions = Object.create(SubscriptionService.prototype) as SubscriptionService;
      Object.assign(subscriptions, {
        establishmentModel,
        userModel: {},
        konnectService: {
          getPaymentDetails: jest.fn().mockResolvedValue({
            payment: {
              status: 'completed',
              amount: subscriptionPrice('standard', 'monthly').ttcMillimes,
            },
          }),
        },
        eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
        cacheService,
        logger: new Logger('SubscriptionServiceSpec'),
      });
      await subscriptions.handleWebhook({ payment_ref: 'KONNECT-CACHE-1' });

      const after = await read(id, ADMIN);
      expect(after.data['subscriptionStatus']).toBe('paid');
      expect(after.data['isActive']).toBe(true);
    });

    describe('legal documents', () => {
      const establishments = (): EstablishmentsService => {
        const service = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
        Object.assign(service, {
          establishmentModel,
          cacheService,
          eventEmitter: { emit: jest.fn() },
          logger: new Logger('EstablishmentsServiceSpec'),
          storePages: storePageRevalidationStub(),
        });
        return service;
      };
      const meta = {
        fileName: 'licence.pdf',
        fileSize: 3,
        mimeType: 'application/pdf',
        uploadedBy: owner.toHexString(),
      };
      const docs = async (id: string): Promise<Json> =>
        ((await read(id, OWNER)).data['legalDocuments'] ?? {}) as Json;

      it('an upload shows to the owner at once', async () => {
        const id = await shop(EstablishmentStatus.ACTIVE);
        expect((await docs(id))['businessLicenseUrl']).toBeUndefined();

        await establishments().uploadDocument(
          id,
          DocumentType.BUSINESS_LICENSE,
          'https://storage.test/licence.pdf',
          meta,
          owner.toHexString(),
          UserRole.MERCHANT,
        );

        expect((await docs(id))['businessLicenseUrl']).toBe('https://storage.test/licence.pdf');
      });

      it('a verification shows to the owner at once', async () => {
        const id = await shop(EstablishmentStatus.ACTIVE, {
          legalDocuments: {
            businessLicenseUrl: 'https://storage.test/licence.pdf',
            businessLicenseMetadata: { ...meta, uploadedAt: new Date(), verified: false },
          },
        });
        expect(((await docs(id))['businessLicenseMetadata'] as Json)['verified']).toBe(false);

        await establishments().verifyDocument(id, DocumentType.BUSINESS_LICENSE, ADMIN_ID);

        expect(((await docs(id))['businessLicenseMetadata'] as Json)['verified']).toBe(true);
      });

      it('a deletion shows to the owner at once', async () => {
        const id = await shop(EstablishmentStatus.ACTIVE, {
          legalDocuments: {
            businessLicenseUrl: 'https://storage.test/licence.pdf',
            businessLicenseMetadata: { ...meta, uploadedAt: new Date(), verified: false },
          },
        });
        expect((await docs(id))['businessLicenseUrl']).toBe('https://storage.test/licence.pdf');

        await establishments().deleteDocument(
          id,
          DocumentType.BUSINESS_LICENSE,
          owner.toHexString(),
          UserRole.MERCHANT,
        );

        expect((await docs(id))['businessLicenseUrl']).toBeUndefined();
      });
    });

    it('a suspension with a reactivation date shows its schedule, even when read mid-change', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE);
      // A customer or the admin page reading the shop while the change is
      // still being written: here, while the audit entry is recorded.
      const audit = admin as unknown as {
        auditService: { logEstablishmentAction: jest.Mock };
      };
      const original = audit.auditService.logEstablishmentAction;
      audit.auditService.logEstablishmentAction = jest.fn(async () => {
        await read(id, ADMIN);
      });
      const reactivationDate = new Date(Date.now() + 3 * DAY_MS);
      try {
        await admin.updateEstablishmentStatus(
          id,
          {
            status: EstablishmentStatus.SUSPENDED,
            reason: 'Hygiene inspection',
            sendNotification: false,
            reactivationDate,
          } as UpdateEstablishmentStatusDto,
          ADMIN_ID,
          ADMIN_EMAIL,
          '127.0.0.1',
          'jest',
        );
      } finally {
        audit.auditService.logEstablishmentAction = original;
      }

      const after = await read(id, ADMIN);
      expect(after.data['status']).toBe(EstablishmentStatus.SUSPENDED);
      const schedule = (after.data['metadata'] as Json | undefined)?.['scheduledReactivation'] as
        Json | undefined;
      expect(schedule?.['status']).toBe('pending');
      expect(new Date(String(schedule?.['scheduledFor'])).getTime()).toBe(
        reactivationDate.getTime(),
      );
    });
  });

  describe('the public store page (GET /public/merchants/:slug)', () => {
    const SLUG = 'boulangerie-lac-tunis';
    const PAGE = publicMerchantCacheKey(SLUG);

    it('a suspension for cause takes the cached page down at once', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG, isVerified: true });
      cache.set(PAGE, JSON.stringify({ slug: SLUG, trading: true }));

      await setStatus(id, EstablishmentStatus.SUSPENDED);

      expect(cache.has(PAGE)).toBe(false);
    });

    it('deleting the store takes the cached page down at once', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG, isVerified: true });
      cache.set(PAGE, JSON.stringify({ slug: SLUG, trading: true }));
      const establishments = Object.create(
        EstablishmentsService.prototype,
      ) as EstablishmentsService;
      Object.assign(establishments, {
        establishmentModel,
        cacheService,
        eventEmitter: { emit: jest.fn() },
        logger: new Logger('EstablishmentsServiceSpec'),
        storePages: storePageRevalidationStub(),
      });

      await establishments.remove(id, owner.toHexString(), UserRole.MERCHANT);
      // The invalidation runs after the committed delete, not awaited by it.
      await new Promise(resolve => setImmediate(resolve));

      expect(cache.has(PAGE)).toBe(false);
    });
  });
});
