/**
 * A store hidden, suspended, rejected, closed, deleted or trading again tells
 * the website at once to drop its public page (`POST /api/revalidate/store`),
 * over real HTTP to a stand-in website, against a real MongoDB.
 *
 * Until 2026-11-24 the website kept `/m/<slug>` for up to five minutes after
 * the API hid the store (`PUBLIC_STORE_CACHE_SECONDS`, page ISR). Each write
 * that clears the API's own cached page now also calls the website, after
 * that clear (so the website's re-render reads the new state), fire-and-forget:
 * a website that is down never fails or delays the write, and the five-minute
 * expiry stays the fallback.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/admin/__tests__/store-page-takedown
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { STORE_PAGE_REVALIDATE_PATH, UserRole, subscriptionPrice } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import {
  publicMerchantCacheKey,
  publicMerchantListCacheKey,
} from '../../establishments/utils/establishment-cache-key.util';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import type { UpdateEstablishmentStatusDto } from '../dto/establishment-management.dto';
import { EstablishmentManagementService } from '../services/establishment-management.service';
import { StoreStopService } from '../services/store-stop.service';
import { TrialExpiryTask } from '../tasks/trial-expiry.task';
import { SubscriptionService } from '../../subscription/services/subscription.service';
import { UserSchema } from '../../users/schemas/user.schema';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const ADMIN_ID = new Types.ObjectId().toHexString();
const ADMIN_EMAIL = 'ops@toofreshtowaste.com';
const SECRET = 'w'.repeat(40);
const SLUG = 'boulangerie-lac-tunis';

/** One call the stand-in website received, with what the API cache held then. */
interface Takedown {
  slug: unknown;
  authorization: string | undefined;
  apiPageCachedThen: boolean;
  apiListCachedThen: boolean;
}

describe('A store whose public page changes is taken down on the website at once (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let establishmentModel: Model<EstablishmentDocument>;
  let admin: EstablishmentManagementService;
  let establishments: EstablishmentsService;
  let storePages: StorePageRevalidationService;
  let website: Server;
  let websiteUp = true;
  const received: Takedown[] = [];
  let onReceived: (() => void) | undefined;
  const cache = new Map<string, string>();
  const cacheService: {
    getOrSet: <T>(key: string, load: () => Promise<T>) => Promise<T>;
    del: (key: string) => Promise<void>;
  } = {
    getOrSet: async <T>(key: string, load: () => Promise<T>): Promise<T> => {
      const value = await load();
      cache.set(key, JSON.stringify(value));
      return value;
    },
    del: async (key: string): Promise<void> => {
      await Promise.resolve();
      cache.delete(key);
    },
  };
  const owner = new Types.ObjectId();

  beforeAll(async () => {
    website = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });
      req.on('end', () => {
        if (req.url === STORE_PAGE_REVALIDATE_PATH && req.method === 'POST') {
          received.push({
            slug: (JSON.parse(raw) as { slug?: unknown }).slug,
            authorization: req.headers.authorization,
            apiPageCachedThen: cache.has(publicMerchantCacheKey(SLUG)),
            apiListCachedThen: cache.has(publicMerchantListCacheKey()),
          });
          onReceived?.();
        }
        res.writeHead(websiteUp ? 200 : 503, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => website.listen(0, '127.0.0.1', resolve));
    const websiteUrl = `http://127.0.0.1:${(website.address() as AddressInfo).port}`;

    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `store_page_takedown_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    await establishmentModel.init();

    const env: Record<string, string> = {
      WEB_FRONTEND_URL: websiteUrl,
      STORE_PAGE_REVALIDATE_SECRET: SECRET,
    };
    storePages = new StorePageRevalidationService({
      get: (key: string) => env[key],
    } as unknown as ConfigService);
    Object.assign(storePages, { retryDelaysMs: [0, 0], timeoutMs: 1_000 });

    // Built from its prototype, as the other admin specs build it; the parts
    // under test are real: the model, the cache order, the website call.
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
      logger: new Logger('StorePageTakedownSpec'),
      storeStop: {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
        settle: jest.fn().mockResolvedValue(null),
        settlePending: jest.fn().mockResolvedValue(0),
      },
      storePages,
    });

    establishments = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(establishments, {
      defaultBag: defaultBagListingStub(),
      establishmentModel,
      cacheService,
      eventEmitter: { emit: jest.fn() },
      logger: new Logger('StorePageTakedownSpec'),
      storePages,
    });
  }, 60_000);

  beforeEach(async () => {
    received.length = 0;
    websiteUp = true;
    cache.clear();
    await establishmentModel.collection.deleteMany({});
  });

  afterAll(async () => {
    website.closeAllConnections();
    await new Promise<void>(resolve => website.close(() => resolve()));
    await connection.dropDatabase();
    await connection.close();
  });

  async function shop(status: EstablishmentStatus, extra: Record<string, unknown> = {}) {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      ownerId: owner,
      name: 'Boulangerie Lac',
      description: 'Pain et viennoiseries du jour.',
      type: 'bakery',
      status,
      isActive: status === EstablishmentStatus.ACTIVE,
      isVerified: status === EstablishmentStatus.ACTIVE,
      isDeleted: false,
      email: 'lac@example.tn',
      phoneNumber: '+21622123456',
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
    // The API's cached page and list, as a visitor's read leaves them.
    cache.set(publicMerchantCacheKey(SLUG), '{}');
    cache.set(publicMerchantListCacheKey(), '{}');
    return _id.toHexString();
  }

  /** Resolves once the website has received `count` calls, or fails after 3 s. */
  const websiteReceived = async (count: number): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`the website received ${received.length} of ${count}`)),
        3_000,
      );
      const check = (): void => {
        if (received.length >= count) {
          clearTimeout(timer);
          resolve();
        }
      };
      onReceived = check;
      check();
    });
  };

  /** Lets any stray fire-and-forget call land before counting. */
  const settle = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 150));
  };

  const setStatus = async (
    id: string,
    status: EstablishmentStatus,
    extra: Partial<UpdateEstablishmentStatusDto> = {},
  ): Promise<void> => {
    await admin.updateEstablishmentStatus(
      id,
      {
        status,
        reason: 'Hygiene inspection',
        sendNotification: false,
        ...extra,
      } as UpdateEstablishmentStatusDto,
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );
  };

  const expectOneTakedown = async (slug: string = SLUG): Promise<void> => {
    await websiteReceived(1);
    await settle();
    expect(received).toEqual([
      {
        slug,
        authorization: `Bearer ${SECRET}`,
        // The website is told only once the API's own copies are gone.
        apiPageCachedThen: false,
        apiListCachedThen: false,
      },
    ]);
  };

  describe.each([
    ['suspended for cause', EstablishmentStatus.SUSPENDED, { suspensionKind: 'administrative' }],
    [
      'suspended for its subscription',
      EstablishmentStatus.SUSPENDED,
      { suspensionKind: 'subscription' },
    ],
    ['closed', EstablishmentStatus.INACTIVE, {}],
    ['rejected', EstablishmentStatus.REJECTED, {}],
  ] as const)('an admin status change: %s', (_case, status, extra) => {
    it('tells the website once, with the store address and the secret', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG });

      await setStatus(id, status, extra as Partial<UpdateEstablishmentStatusDto>);

      await expectOneTakedown();
    });
  });

  it('a suspended store made ACTIVE again by an admin is redrawn too', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, {
      publicSlug: SLUG,
      subscriptionStatus: 'trial',
      trialEndsAt: new Date(Date.now() + 30 * DAY_MS),
    });

    await setStatus(id, EstablishmentStatus.ACTIVE);

    await expectOneTakedown();
  });

  it('a scheduled reactivation redraws the page', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, {
      publicSlug: SLUG,
      metadata: {
        scheduledReactivation: { status: 'pending', scheduledFor: new Date(Date.now() - DAY_MS) },
      },
    });

    expect(await admin.reactivateDueEstablishments()).toBe(1);

    await expectOneTakedown();
    expect(id).toBeTruthy();
  });

  it('an extended trial redraws the page (its offers show again)', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, {
      publicSlug: SLUG,
      subscriptionStatus: 'suspended',
    });

    await admin.extendTrial(id, { extendByDays: 14 }, ADMIN_ID, ADMIN_EMAIL, '127.0.0.1', 'jest');

    await expectOneTakedown();
  });

  it('a lapsed subscription marked paid redraws the page', async () => {
    const id = await shop(EstablishmentStatus.SUSPENDED, {
      publicSlug: SLUG,
      subscriptionStatus: 'suspended',
    });

    await admin.markAsPaid(id, { cycle: 'monthly' }, ADMIN_ID, ADMIN_EMAIL, '127.0.0.1', 'jest');

    await expectOneTakedown();
  });

  it('an approval tells the website the address it just claimed (a cached 404 goes)', async () => {
    const id = await shop(EstablishmentStatus.PENDING, { isVerified: false });

    await admin.approveEstablishment(
      id,
      { approved: true },
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );

    const stored = await establishmentModel.findById(id).select('publicSlug').lean().exec();
    expect(typeof stored?.publicSlug).toBe('string');
    await websiteReceived(1);
    await settle();
    expect(received.map(call => call.slug)).toEqual([stored?.publicSlug]);
  });

  it('rejecting a store still under review calls no website: it never had a page', async () => {
    const id = await shop(EstablishmentStatus.PENDING, { isVerified: false });

    await admin.approveEstablishment(
      id,
      { approved: false, reason: 'Documents illisibles' },
      ADMIN_ID,
      ADMIN_EMAIL,
      '127.0.0.1',
      'jest',
    );
    await settle();

    expect(received).toEqual([]);
  });

  it('deleting the store tells the website, after the API cache is gone', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG });

    await establishments.remove(id, owner.toHexString(), UserRole.MERCHANT);

    await expectOneTakedown();
  });

  it('a store with no public address calls no website', async () => {
    const id = await shop(EstablishmentStatus.ACTIVE);

    await setStatus(id, EstablishmentStatus.SUSPENDED, {
      suspensionKind: 'administrative',
    } as never);
    await settle();

    expect(received).toEqual([]);
  });

  it('a website that is down neither fails nor holds the status change', async () => {
    websiteUp = false;
    const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG });

    await setStatus(id, EstablishmentStatus.SUSPENDED, {
      suspensionKind: 'administrative',
    } as never);

    const stored = await establishmentModel.findById(id).select('status').lean().exec();
    expect(stored?.status).toBe(EstablishmentStatus.SUSPENDED);
    // Three attempts (two retries), then the five-minute expiry is the fallback.
    await websiteReceived(3);
    await settle();
    expect(received).toHaveLength(3);
  });

  // ── the other writers of what the page shows ─────────────────────────────

  const userModel = () => connection.models['User'] ?? connection.model('User', UserSchema);

  it("the owner's edit of its name and pictures redraws the page", async () => {
    const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG });
    userModel();

    await establishments.update(
      id,
      { name: 'Boulangerie du Lac', images: ['https://example.test/new.webp'] } as never,
      owner.toHexString(),
      UserRole.MERCHANT,
    );

    await expectOneTakedown();
  });

  it('the trial scan stopping a store redraws its page', async () => {
    await shop(EstablishmentStatus.ACTIVE, {
      publicSlug: SLUG,
      subscriptionStatus: 'trial',
      trialEndsAt: new Date(Date.now() - DAY_MS),
    });
    userModel();
    const task = Object.create(TrialExpiryTask.prototype) as TrialExpiryTask;
    Object.assign(task, {
      establishmentModel,
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      cronLock: {
        runExclusive: async (_n: string, _t: number, work: () => Promise<unknown>) => {
          const result = await work();
          return result;
        },
      },
      cacheService,
      storeStop: {
        settleSafely: jest.fn().mockResolvedValue(undefined),
        recordMissingStops: jest.fn().mockResolvedValue(0),
        settlePending: jest.fn().mockResolvedValue(0),
        tellPendingNotices: jest.fn().mockResolvedValue(0),
      },
      storePages,
      logger: new Logger('StorePageTakedownSpec'),
    });

    await task.handleStoreStopSweep();

    await expectOneTakedown();
  });

  it('the store-stop sweep recording a missing stop redraws the page', async () => {
    await shop(EstablishmentStatus.SUSPENDED, { publicSlug: SLUG });
    const stops = Object.create(StoreStopService.prototype) as StoreStopService;
    Object.assign(stops, {
      establishmentModel,
      cacheService,
      storePages,
      logger: new Logger('StorePageTakedownSpec'),
      settleSafely: jest.fn().mockResolvedValue(undefined),
    });

    expect(await stops.recordMissingStops()).toBe(1);

    await expectOneTakedown();
  });

  it('a subscription paid through Konnect reopens the store and redraws its page', async () => {
    await shop(EstablishmentStatus.ACTIVE, {
      publicSlug: SLUG,
      subscriptionStatus: 'suspended',
      isActive: false,
      lastPaymentRef: 'ref-paid-1',
      pendingTier: 'standard',
      pendingCycle: 'monthly',
    });
    const subscriptions = Object.create(SubscriptionService.prototype) as SubscriptionService;
    Object.assign(subscriptions, {
      establishmentModel,
      userModel: userModel(),
      konnectService: {
        // The grid's price for what was started: the webhook grants nothing on another amount.
        getPaymentDetails: jest.fn().mockResolvedValue({
          payment: {
            status: 'completed',
            amount: subscriptionPrice('standard', 'monthly').ttcMillimes,
          },
        }),
      },
      eventBus: { emit: jest.fn().mockResolvedValue(undefined) },
      cacheService,
      storePages,
      logger: new Logger('StorePageTakedownSpec'),
    });

    await subscriptions.handleWebhook({ payment_ref: 'ref-paid-1' });

    const stored = await establishmentModel.findOne({ publicSlug: SLUG }).lean().exec();
    expect(stored?.subscriptionStatus).toBe('paid');
    await expectOneTakedown();
  });

  describe('a cache delete that fails never keeps the website from being told', () => {
    const failingDel = async (key: string): Promise<void> => {
      await Promise.resolve();
      if (key === publicMerchantCacheKey(SLUG)) {
        throw new Error('redis down');
      }
      cache.delete(key);
    };

    afterEach(() => {
      cacheService.del = async (key: string): Promise<void> => {
        await Promise.resolve();
        cache.delete(key);
      };
    });

    it('an admin status change', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG });
      cacheService.del = failingDel;

      await setStatus(id, EstablishmentStatus.SUSPENDED, {
        suspensionKind: 'administrative',
      } as never);

      await websiteReceived(1);
      expect(received.map(call => call.slug)).toEqual([SLUG]);
    });

    it('a deletion', async () => {
      const id = await shop(EstablishmentStatus.ACTIVE, { publicSlug: SLUG });
      cacheService.del = failingDel;

      await establishments.remove(id, owner.toHexString(), UserRole.MERCHANT);

      await websiteReceived(1);
      expect(received.map(call => call.slug)).toEqual([SLUG]);
    });
  });
});
