/**
 * Every shop that becomes ACTIVE gets one default Surprise Bag, over real HTTP
 * against a real MongoDB replica set (`.claude/work/merchant-daily-availability.md`,
 * T5): each of the six writes that make a shop ACTIVE, repeated and
 * concurrent activations, the prefill from the shop's most-used offer made by
 * hand, and the release step `default-bag-listings` for shops activated
 * before. Nothing is created while `FEATURE_DAILY_AVAILABILITY` is off.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/default-bag-listing
 */
import { EstablishmentStatus, OfferStatus, UserRole } from '@foodwaste/shared';
import {
  Logger,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { EstablishmentManagementController } from '../../admin/controllers/establishment-management.controller';
import type { AdminAuditService } from '../../admin/services/admin-audit.service';
import { EstablishmentManagementService } from '../../admin/services/establishment-management.service';
import { FeatureFlag } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import type { CacheService } from '../../common/services/cache.service';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { RELEASE_STEPS } from '../../database/release-steps';
import { defaultBagListings } from '../../database/release-steps/default-bag-listings';
import { EstablishmentsController } from '../../establishments/establishments.controller';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { NotificationService } from '../../notifications/services/notification.service';
import { Offer, OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { DefaultBagListingService } from '../default-bag-listing.service';
import {
  BagListing,
  BagListingSchema,
  ONE_DEFAULT_BAG_PER_SHOP_INDEX,
  type BagListingDocument,
} from '../schemas/bag-listing.schema';
import { missingSetup } from '../utils/bag-listing-setup.util';

type Json = Record<string, unknown>;

const DAY = 24 * 60 * 60 * 1000;
const ADMIN = { userId: new Types.ObjectId().toHexString(), role: UserRole.ADMIN };

describe('The default Surprise Bag at every activation (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let bagListingModel: Model<BagListingDocument>;
  let offerModel: Model<OfferDocument>;
  let defaultBag: DefaultBagListingService;
  let admin: EstablishmentManagementService;
  let app: INestApplication;
  let base: string;
  const env: Record<string, string> = {};
  const config = {
    get: <T>(key: string, fallback?: T): T | string | undefined => env[key] ?? fallback,
  } as unknown as ConfigService;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'ops@toofreshtowaste.com', ...ADMIN };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `default_bag_listing_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    bagListingModel = connection.model(
      BagListing.name,
      BagListingSchema,
    ) as unknown as Model<BagListingDocument>;
    offerModel = connection.model(Offer.name, OfferSchema) as unknown as Model<OfferDocument>;
    // The one-default-per-shop index decides between concurrent writers.
    await bagListingModel.init();

    defaultBag = new DefaultBagListingService(bagListingModel, offerModel, config);
    const cache = {
      del: jest.fn().mockResolvedValue(undefined),
      delByPrefix: jest.fn().mockResolvedValue(undefined),
      getOrSet: async <T>(_key: string, load: () => Promise<T>): Promise<T> => {
        const value = await load();
        return value;
      },
    } as unknown as CacheService;
    admin = new EstablishmentManagementService(
      establishmentModel,
      connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>,
      offerModel,
      {
        logEstablishmentAction: jest.fn().mockResolvedValue(undefined),
      } as unknown as AdminAuditService,
      { emit: jest.fn().mockResolvedValue(undefined) } as unknown as EventBusService,
      config,
      new RegexSecurityUtil(),
      cache,
      // The stop itself is store-stop.integration.spec.ts; here only the bag.
      {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
      } as never,
      storePageRevalidationStub(),
      defaultBag,
      {
        sendNotification: jest.fn().mockResolvedValue({ success: true }),
      } as unknown as NotificationService,
    );
    const establishments = new EstablishmentsService(
      establishmentModel,
      { emit: jest.fn() } as never,
      cache,
      storePageRevalidationStub(),
      defaultBag,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [EstablishmentManagementController, EstablishmentsController],
      providers: [
        { provide: EstablishmentManagementService, useValue: admin },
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

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    env[FeatureFlag.DAILY_AVAILABILITY] = 'true';
    for (const name of ['establishments', 'bag_listings', 'offers', 'users']) {
      await connection.collection(name).deleteMany({});
    }
  });

  async function shop(status: EstablishmentStatus, extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      ownerId: new Types.ObjectId(),
      name: 'Boulangerie Lac',
      description: 'Pain et viennoiseries du jour.',
      type: 'bakery',
      status,
      isActive: status === EstablishmentStatus.ACTIVE,
      isVerified: status !== EstablishmentStatus.PENDING,
      isDeleted: false,
      subscriptionStatus: 'trial',
      trialEndsAt: new Date(Date.now() + 30 * DAY),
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
    return _id;
  }

  /** A shop in `status`, for `Array.prototype.map`. */
  const shopIn = async (status: EstablishmentStatus): Promise<Types.ObjectId> => {
    const id = await shop(status);
    return id;
  };

  const ensure = async (id: Types.ObjectId) => {
    const outcome = await defaultBag.ensureDefaultBagListing(id);
    return outcome;
  };

  async function call(method: 'POST' | 'PATCH', path: string, body: Json): Promise<number> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    await res.text();
    return res.status;
  }

  const defaultBags = async (id: Types.ObjectId) => {
    const bags = await bagListingModel.collection
      .find({ establishmentId: id, isDefault: true })
      .toArray();
    return bags;
  };

  /** Each write that makes a shop ACTIVE: the state it starts from, and the write. */
  const ACTIVATIONS: Array<{
    path: string;
    from: () => Promise<Types.ObjectId>;
    activate: (id: Types.ObjectId) => Promise<void>;
  }> = [
    {
      path: 'approval (POST /admin/establishments/:id/approve)',
      from: async () => {
        const id = await shop(EstablishmentStatus.PENDING);
        return id;
      },
      activate: async id => {
        expect(
          await call('POST', `/admin/establishments/${id.toHexString()}/approve`, {
            approved: true,
            sendNotification: false,
          }),
        ).toBe(201);
      },
    },
    {
      path: 'status change (PATCH /admin/establishments/:id/status)',
      from: async () => {
        const id = await shop(EstablishmentStatus.SUSPENDED);
        return id;
      },
      activate: async id => {
        expect(
          await call('PATCH', `/admin/establishments/${id.toHexString()}/status`, {
            status: EstablishmentStatus.ACTIVE,
            reason: 'Inspection passed',
            sendNotification: false,
          }),
        ).toBe(200);
      },
    },
    {
      path: 'scheduled reactivation (sweep)',
      from: async () => {
        const id = await shop(EstablishmentStatus.SUSPENDED, {
          metadata: {
            scheduledReactivation: {
              status: 'pending',
              scheduledFor: new Date(Date.now() - 60_000),
              scheduledByAdminId: ADMIN.userId,
            },
          },
        });
        return id;
      },
      activate: async () => {
        expect(await admin.reactivateDueEstablishments()).toBe(1);
      },
    },
    {
      path: 'trial extension (PATCH /admin/establishments/:id/trial)',
      from: async () => {
        const id = await shop(EstablishmentStatus.SUSPENDED, {
          trialEndsAt: new Date(Date.now() - DAY),
        });
        return id;
      },
      activate: async id => {
        expect(
          await call('PATCH', `/admin/establishments/${id.toHexString()}/trial`, {
            extendByDays: 30,
            sendNotification: false,
          }),
        ).toBe(200);
      },
    },
    {
      path: 'payment recorded (PATCH /admin/establishments/:id/subscription/mark-as-paid)',
      from: async () => {
        const id = await shop(EstablishmentStatus.SUSPENDED, {
          trialEndsAt: new Date(Date.now() - DAY),
        });
        return id;
      },
      activate: async id => {
        expect(
          await call(
            'PATCH',
            `/admin/establishments/${id.toHexString()}/subscription/mark-as-paid`,
            { cycle: 'monthly', sendNotification: false },
          ),
        ).toBe(200);
      },
    },
    {
      path: "an administrator's PATCH /establishments/:id with a status",
      from: async () => {
        const id = await shop(EstablishmentStatus.SUSPENDED);
        return id;
      },
      activate: async id => {
        expect(
          await call('PATCH', `/establishments/${id.toHexString()}`, {
            status: EstablishmentStatus.ACTIVE,
          }),
        ).toBe(200);
      },
    },
  ];

  describe.each(ACTIVATIONS)('$path', ({ from, activate }) => {
    it('makes the shop ACTIVE with exactly one default bag, waiting for its setup', async () => {
      const id = await from();

      await activate(id);

      const stored = await establishmentModel.collection.findOne({ _id: id });
      expect(stored?.['status']).toBe(EstablishmentStatus.ACTIVE);
      const bags = await defaultBags(id);
      expect(bags).toHaveLength(1);
      expect(bags[0]).toMatchObject({
        status: 'setup_needed',
        isDefault: true,
        autoPublish: false,
        revision: 0,
        categories: [],
      });
      expect(bags[0]?.['valuePromise']).toBeUndefined();
      expect(await bagListingModel.countDocuments({ establishmentId: id })).toBe(1);
    });

    it('creates nothing while FEATURE_DAILY_AVAILABILITY is off', async () => {
      env[FeatureFlag.DAILY_AVAILABILITY] = 'false';
      const id = await from();

      await activate(id);

      expect((await establishmentModel.collection.findOne({ _id: id }))?.['status']).toBe(
        EstablishmentStatus.ACTIVE,
      );
      expect(await bagListingModel.countDocuments({})).toBe(0);
    });

    it('keeps the default bag the shop already has, changed by its merchant', async () => {
      const id = await from();
      const kept = await bagListingModel.collection.insertOne({
        establishmentId: id,
        name: 'Panier du soir',
        status: 'setup_needed',
        isDefault: true,
        revision: 3,
      });

      await activate(id);

      const bags = await defaultBags(id);
      expect(bags.map(bag => String(bag._id))).toEqual([String(kept.insertedId)]);
      expect(bags[0]).toMatchObject({ name: 'Panier du soir', revision: 3 });
    });
  });

  it('a repeated activation leaves one default bag', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED);
    const reactivate = async (): Promise<void> => {
      expect(
        await call('PATCH', `/admin/establishments/${id.toHexString()}/status`, {
          status: EstablishmentStatus.ACTIVE,
          reason: 'Inspection passed',
          sendNotification: false,
        }),
      ).toBe(200);
    };

    await reactivate();
    await reactivate();
    expect(
      await call('PATCH', `/establishments/${id.toHexString()}`, {
        status: EstablishmentStatus.ACTIVE,
      }),
    ).toBe(200);

    expect(await defaultBags(id)).toHaveLength(1);
  });

  it('concurrent activations create it once: the index settles the race', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE);

    const outcomes = await Promise.all(Array.from({ length: 8 }, () => id).map(ensure));

    expect(outcomes.filter(outcome => outcome === 'created')).toHaveLength(1);
    expect(outcomes.filter(outcome => outcome === 'exists')).toHaveLength(7);
    expect(await defaultBags(id)).toHaveLength(1);
  });

  it('answers null and reads nothing while the feature is off', async () => {
    env[FeatureFlag.DAILY_AVAILABILITY] = 'false';
    const id = await shop(EstablishmentStatus.ACTIVE);

    expect(await defaultBag.ensureDefaultBagListing(id)).toBeNull();
    expect(await bagListingModel.countDocuments({})).toBe(0);
  });

  it('a failed write never fails the activation: logged, left to the release step', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED);
    const spy = jest
      .spyOn(defaultBag, 'ensureDefaultBagListing')
      .mockRejectedValueOnce(new Error('primary stepped down'));

    expect(
      await call('PATCH', `/admin/establishments/${id.toHexString()}/status`, {
        status: EstablishmentStatus.ACTIVE,
        reason: 'Inspection passed',
        sendNotification: false,
      }),
    ).toBe(200);

    expect(spy).toHaveBeenCalledTimes(1);
    expect((await establishmentModel.collection.findOne({ _id: id }))?.['status']).toBe(
      EstablishmentStatus.ACTIVE,
    );
    expect(await defaultBags(id)).toHaveLength(0);
    spy.mockRestore();
  });

  it('a write MongoDB refuses for another reason than the index is thrown, and logged by the safe call', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE);
    const db = connection.db;
    if (!db) {
      throw new Error('no db');
    }
    // A validator refusing every default bag: code 121, not the E11000 a
    // second writer gets, so it must not read as "the shop already has one".
    await db.command({ collMod: 'bag_listings', validator: { isDefault: { $ne: true } } });
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(ensure(id)).rejects.toMatchObject({ code: 121 });
      await expect(defaultBag.ensureDefaultBagListingSafely(id)).resolves.toBeUndefined();
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining(id.toHexString()),
        expect.objectContaining({ code: 121 }),
      );
    } finally {
      logged.mockRestore();
      await db.command({ collMod: 'bag_listings', validator: {} });
    }
    expect(await defaultBags(id)).toHaveLength(0);
  });

  it('writes nothing for a shop a refused write leaves unchanged', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED);

    // Approval is for a shop waiting in review only.
    expect(
      await call('POST', `/admin/establishments/${id.toHexString()}/approve`, {
        approved: true,
        sendNotification: false,
      }),
    ).toBe(400);
    // A rejection never activates.
    const pending = await shop(EstablishmentStatus.PENDING);
    expect(
      await call('POST', `/admin/establishments/${pending.toHexString()}/approve`, {
        approved: false,
        reason: 'Documents unreadable',
        sendNotification: false,
      }),
    ).toBe(201);

    expect(await bagListingModel.countDocuments({})).toBe(0);
  });

  it('a trial extension or payment that leaves the shop stopped creates nothing', async () => {
    const inactive = await shop(EstablishmentStatus.INACTIVE);
    const rejected = await shop(EstablishmentStatus.REJECTED);

    expect(
      await call('PATCH', `/admin/establishments/${inactive.toHexString()}/trial`, {
        extendByDays: 30,
        sendNotification: false,
      }),
    ).toBe(200);
    expect(
      await call(
        'PATCH',
        `/admin/establishments/${rejected.toHexString()}/subscription/mark-as-paid`,
        { cycle: 'monthly', sendNotification: false },
      ),
    ).toBe(200);

    expect(await bagListingModel.countDocuments({})).toBe(0);
  });

  describe("filled from the shop's most-used offer made by hand", () => {
    async function offer(id: Types.ObjectId, fields: Json): Promise<void> {
      await offerModel.collection.insertOne({
        establishmentId: id,
        merchantId: new Types.ObjectId(),
        type: 'surprise_bag',
        status: OfferStatus.EXPIRED,
        title: 'Panier viennoiseries',
        description: 'Croissants, pains au chocolat et brioches du jour.',
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        pickupTimeSlots: [{ startTime: '18:00', endTime: '20:00' }],
        categories: ['bakery'],
        isDeleted: false,
        createdAt: new Date(Date.now() - 10 * DAY),
        ...fields,
      });
    }

    const approve = async (id: Types.ObjectId): Promise<void> => {
      expect(
        await call('POST', `/admin/establishments/${id.toHexString()}/approve`, {
          approved: true,
          sendNotification: false,
        }),
      ).toBe(201);
    };

    it('takes the title used most, with the values of its newest offer, never the promise', async () => {
      const id = await shop(EstablishmentStatus.PENDING);
      await offer(id, { createdAt: new Date(Date.now() - 9 * DAY) });
      await offer(id, { createdAt: new Date(Date.now() - 8 * DAY), status: OfferStatus.CANCELLED });
      await offer(id, {
        createdAt: new Date(Date.now() - 2 * DAY),
        status: OfferStatus.SOLD_OUT,
        description: 'Le panier du soir: viennoiseries et pains du jour.',
        pricing: {
          originalPrice: 30,
          discountedPrice: 12,
          discountPercentage: 60,
          currency: 'TND',
        },
        pickupTimeSlots: [
          { startTime: '8:30', endTime: '21:00' },
          { startTime: '21:00', endTime: '22:00' },
        ],
        categories: ['bakery', 'breakfast', 'bakery', 'viennoiserie'],
      });
      // Newer but used once.
      await offer(id, { title: 'Box sandwichs', createdAt: new Date(Date.now() - DAY) });
      // Not made by hand, deleted, or never past a draft: none counts.
      for (let i = 0; i < 4; i += 1) {
        await offer(id, { title: 'Sac du jour', listingId: new Types.ObjectId() });
        await offer(id, { title: 'Ancien panier', isDeleted: true });
        await offer(id, { title: 'Brouillon', status: OfferStatus.DRAFT });
      }
      // Another shop's offers never count.
      const other = await shop(EstablishmentStatus.ACTIVE);
      for (let i = 0; i < 5; i += 1) {
        await offer(other, { title: 'Pizza du soir' });
      }

      await approve(id);

      const [bag] = await defaultBags(id);
      expect(bag).toMatchObject({
        name: 'Panier viennoiseries',
        description: 'Le panier du soir: viennoiseries et pains du jour.',
        pricing: {
          originalPrice: 30,
          discountedPrice: 12,
          discountPercentage: 60,
          currency: 'TND',
        },
        pickupWindow: { start: '08:30', end: '21:00' },
        categories: ['bakery', 'breakfast'],
        status: 'setup_needed',
      });
      expect(bag?.['valuePromise']).toBeUndefined();
      expect(bag?.['saleTime']).toBeUndefined();
      expect(bag?.['weekly']).toBeUndefined();
      // Left for the merchant: the promise, the sale time and the schedule.
      expect(missingSetup(bag as never)).toEqual(['valuePromise', 'saleTime', 'weekly']);
    });

    it('a tie goes to the title used last', async () => {
      const id = await shop(EstablishmentStatus.PENDING);
      await offer(id, { title: 'Panier ancien', createdAt: new Date(Date.now() - 5 * DAY) });
      await offer(id, { title: 'Panier recent', createdAt: new Date(Date.now() - 3 * DAY) });

      await approve(id);

      expect((await defaultBags(id))[0]).toMatchObject({ name: 'Panier recent' });
    });

    it('offers made at the same moment: the one saved last gives the values, and wins a tie', async () => {
      const id = await shop(EstablishmentStatus.PENDING);
      const at = new Date(Date.now() - 4 * DAY);
      await offer(id, { title: 'Panier ancien', createdAt: at });
      await offer(id, {
        createdAt: at,
        description: 'Saved first: its description must not be the one taken.',
      });
      await offer(id, {
        createdAt: at,
        description: 'Saved last, same second: this description is taken.',
      });
      await offer(id, { title: 'Panier ancien', createdAt: at });
      // Both titles used twice at the same moment: the one saved last wins.
      await offer(id, { title: 'Panier viennoiseries', createdAt: at, isDeleted: true });

      await approve(id);

      expect((await defaultBags(id))[0]).toMatchObject({ name: 'Panier ancien' });

      const other = await shop(EstablishmentStatus.PENDING);
      await offer(other, { createdAt: at, description: 'Saved first, same second, not taken.' });
      await offer(other, { createdAt: at, description: 'Saved last, same second: this one.' });

      await approve(other);

      expect((await defaultBags(other))[0]).toMatchObject({
        description: 'Saved last, same second: this one.',
      });
    });

    it('leaves out each part the listing rules would refuse', async () => {
      const id = await shop(EstablishmentStatus.PENDING);
      await offer(id, {
        title: 'Box',
        description: 'Trop court',
        pricing: { originalPrice: 10, discountedPrice: 9, discountPercentage: 10, currency: 'TND' },
        pickupTimeSlots: [{ startTime: '20:00', endTime: '18:00' }],
        categories: 'bakery',
      });

      await approve(id);

      const [bag] = await defaultBags(id);
      expect(bag).toMatchObject({ status: 'setup_needed', categories: [] });
      for (const part of ['name', 'description', 'pricing', 'pickupWindow']) {
        expect(bag?.[part]).toBeUndefined();
      }
    });

    it('with only drafts, deleted offers or daily bags, the plain defaults', async () => {
      const id = await shop(EstablishmentStatus.PENDING);
      await offer(id, { status: OfferStatus.DRAFT });
      await offer(id, { isDeleted: true });
      await offer(id, { listingId: new Types.ObjectId() });

      await approve(id);

      const [bag] = await defaultBags(id);
      expect(missingSetup(bag as never)).toEqual([
        'name',
        'description',
        'pricing',
        'valuePromise',
        'pickupWindow',
        'saleTime',
        'weekly',
      ]);
    });
  });

  describe('release step default-bag-listings', () => {
    const logs: string[] = [];
    const run = async (dryRun = false): Promise<void> => {
      if (!connection.db) {
        throw new Error('no db');
      }
      const previous = process.env[FeatureFlag.DAILY_AVAILABILITY];
      process.env[FeatureFlag.DAILY_AVAILABILITY] = env[FeatureFlag.DAILY_AVAILABILITY];
      try {
        await defaultBagListings.run({
          db: connection.db,
          connection,
          log: message => logs.push(message),
          dryRun,
        });
      } finally {
        if (previous === undefined) {
          delete process.env[FeatureFlag.DAILY_AVAILABILITY];
        } else {
          process.env[FeatureFlag.DAILY_AVAILABILITY] = previous;
        }
      }
    };

    beforeEach(() => {
      logs.length = 0;
    });

    it('runs on every deploy, under its own name', () => {
      expect(RELEASE_STEPS).toContain(defaultBagListings);
      expect(defaultBagListings.name).toBe('default-bag-listings');
    });

    it('creates the default bag for every ACTIVE shop without one, never twice', async () => {
      const without = await shop(EstablishmentStatus.ACTIVE);
      const lapsed = await shop(EstablishmentStatus.ACTIVE, { isActive: false });
      const has = await shop(EstablishmentStatus.ACTIVE);
      const kept = await bagListingModel.collection.insertOne({
        establishmentId: has,
        status: 'active',
        isDefault: true,
        revision: 7,
      });
      const others = await Promise.all(
        [
          EstablishmentStatus.PENDING,
          EstablishmentStatus.SUSPENDED,
          EstablishmentStatus.INACTIVE,
          EstablishmentStatus.REJECTED,
        ].map(shopIn),
      );
      const deleted = await shop(EstablishmentStatus.ACTIVE, { isDeleted: true });
      await offerModel.collection.insertOne({
        establishmentId: without,
        status: OfferStatus.EXPIRED,
        title: 'Panier viennoiseries',
        isDeleted: false,
        createdAt: new Date(),
      });

      await run();

      expect(await defaultBags(without)).toHaveLength(1);
      expect((await defaultBags(without))[0]).toMatchObject({
        name: 'Panier viennoiseries',
        status: 'setup_needed',
      });
      expect(await defaultBags(lapsed)).toHaveLength(1);
      expect((await defaultBags(has)).map(bag => String(bag._id))).toEqual([
        String(kept.insertedId),
      ]);
      for (const id of [...others, deleted]) {
        expect(await defaultBags(id)).toHaveLength(0);
      }
      expect(logs).toContain('bag_listings: 2 default bag(s) created');

      await run();

      expect(await bagListingModel.countDocuments({})).toBe(3);
      expect(logs).toContain('bag_listings: 0 default bag(s) created');
    });

    it('walks every shop across batches', async () => {
      const ids = await Promise.all(
        Array.from({ length: 205 }, () => EstablishmentStatus.ACTIVE).map(shopIn),
      );

      await run();

      expect(await bagListingModel.countDocuments({ isDefault: true })).toBe(ids.length);
      expect(logs).toContain(`bag_listings: ${ids.length} default bag(s) created`);
    });

    it('races an activation and still leaves one', async () => {
      const ids = await Promise.all(
        Array.from({ length: 20 }, () => EstablishmentStatus.ACTIVE).map(shopIn),
      );

      await Promise.all([run(), ...ids.map(ensure)]);

      for (const id of ids) {
        expect(await defaultBags(id)).toHaveLength(1);
      }
    });

    it('a dry run counts each shop without a default bag once and writes nothing, the index included', async () => {
      await bagListingModel.collection.dropIndex(ONE_DEFAULT_BAG_PER_SHOP_INDEX.options.name);
      const withDefault = await shop(EstablishmentStatus.ACTIVE);
      await bagListingModel.collection.insertOne({ establishmentId: withDefault, isDefault: true });
      // Another bag is not the default: this shop still needs one.
      const withOtherBag = await shop(EstablishmentStatus.ACTIVE);
      await bagListingModel.collection.insertOne({
        establishmentId: withOtherBag,
        isDefault: false,
      });
      for (let i = 0; i < 3; i += 1) {
        await shop(EstablishmentStatus.ACTIVE);
      }
      const indexNames = async () =>
        (await bagListingModel.collection.indexes()).map(index => index.name);

      await run(true);

      expect(await bagListingModel.countDocuments({})).toBe(2);
      expect(await indexNames()).not.toContain(ONE_DEFAULT_BAG_PER_SHOP_INDEX.options.name);
      expect(logs).toEqual(['bag_listings: 4 active shop(s) would get a default bag']);

      await run();

      const index = (await bagListingModel.collection.indexes()).find(
        ({ name }) => name === ONE_DEFAULT_BAG_PER_SHOP_INDEX.options.name,
      );
      expect(index).toMatchObject({
        key: { establishmentId: 1 },
        unique: true,
        partialFilterExpression: { isDefault: true },
      });
      expect(await bagListingModel.countDocuments({ isDefault: true })).toBe(5);
    });

    it('creates nothing while FEATURE_DAILY_AVAILABILITY is off', async () => {
      env[FeatureFlag.DAILY_AVAILABILITY] = 'false';
      await shop(EstablishmentStatus.ACTIVE);

      await run();

      expect(await bagListingModel.countDocuments({})).toBe(0);
      expect(logs).toEqual([
        'bag_listings: FEATURE_DAILY_AVAILABILITY is off: no default bag created',
      ]);
    });
  });
});
