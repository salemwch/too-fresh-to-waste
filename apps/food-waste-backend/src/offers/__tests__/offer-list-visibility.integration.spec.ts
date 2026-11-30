/**
 * The offer list routes show drafts, and every other status a shop keeps to
 * itself, only to the people who work on the offer's establishment, over
 * real HTTP against a real MongoDB, through the real exception filter and
 * validation pipe.
 *
 * `findAll` dropped its "live offers only" filter as soon as the query named
 * an establishment, a merchant or a status, so any signed-in caller could
 * list any shop's drafts (`GET /offers?status=draft`,
 * `GET /offers?establishmentId=...`, `GET /offers/establishment/:id`), along
 * with cancelled, suspended and hidden offers. `GET /offers/:id` already hid
 * those drafts (404).
 *
 * Who works on an establishment's offers: staff (administrator, moderator),
 * the establishment owner and the location manager assigned there. An offer
 * belongs to its establishment, so the merchant who created it is not an
 * insider once the shop is not theirs, and naming yourself as `merchantId`
 * makes no one an insider. Insiders see what they ask for, as before.
 * Everyone else sees offers that are visible (`isActive`) in a public status
 * (active, sold out, expired), active ones when they name no status; asking
 * for another status lists nothing. The active offers an outsider sees are
 * those inside their availability window, whatever else the query names
 * (the window was skipped as soon as a shop, merchant or status was named).
 *
 * The web merchant dashboard reads `GET /offers/my-offers`: every offer of
 * the shops the caller works on, drafts included, whoever created them; a
 * location manager with no shop gets none (it used to get every shop's
 * public offers).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../establishments/schemas/establishment.schema';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

const HOUR_MS = 60 * 60 * 1000;

describe('Offer lists show drafts only to who works on the shop (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const manager = new Types.ObjectId();
  const shopA = new Types.ObjectId();
  const shopB = new Types.ObjectId();

  const ids = {
    draft: new Types.ObjectId(),
    managerDraft: new Types.ObjectId(),
    active: new Types.ObjectId(),
    soldOut: new Types.ObjectId(),
    expired: new Types.ObjectId(),
    cancelled: new Types.ObjectId(),
    suspended: new Types.ObjectId(),
    hidden: new Types.ObjectId(),
    activeB: new Types.ObjectId(),
    draftB: new Types.ObjectId(),
    /** Created in shop A by a merchant who does not own it. */
    strangerDraft: new Types.ObjectId(),
    /** Active, but its window opens later. */
    upcoming: new Types.ObjectId(),
    /** Active, its window passed, the expiry job has not run yet. */
    lapsed: new Types.ObjectId(),
  };
  const hex = (...list: Types.ObjectId[]) => list.map(i => i.toHexString()).sort();
  const ALL_OF_A = hex(
    ids.draft,
    ids.managerDraft,
    ids.active,
    ids.soldOut,
    ids.expired,
    ids.cancelled,
    ids.suspended,
    ids.hidden,
    ids.strangerDraft,
    ids.upcoming,
    ids.lapsed,
  );

  const as = (
    role: UserRole,
    userId: Types.ObjectId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const OWNER = as(UserRole.MERCHANT, owner);
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, shopA);
  const INSIDERS: Array<[string, Caller]> = [
    ['an admin', as(UserRole.ADMIN)],
    ['a moderator', as(UserRole.MODERATOR)],
    ['the owner', OWNER],
    ['the assigned location manager', MANAGER],
  ];
  const OUTSIDERS: Array<[string, Caller]> = [
    ['a consumer', as(UserRole.CONSUMER)],
    ['a driver', as(UserRole.DRIVER)],
    ['another merchant', as(UserRole.MERCHANT, otherMerchant)],
    ["another shop's location manager", as(UserRole.LOCATION_MANAGER, undefined, shopB)],
    ['an unassigned location manager', as(UserRole.LOCATION_MANAGER)],
  ];

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_list_visibility_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const offerModel = connection.model('Offer', OfferSchema);
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    await connection.collection('users').insertMany([
      { _id: owner, role: 'merchant', firstName: 'Amel', lastName: 'Owner' },
      { _id: otherMerchant, role: 'merchant', firstName: 'Bilel', lastName: 'Other' },
      { _id: manager, role: 'location_manager', firstName: 'Mehdi', lastName: 'Manager' },
    ]);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      connection,
      establishmentsService,
      // No cache: each request runs the query.
      cacheService: {
        getOrSetInNamespace: async (
          _namespace: string,
          _key: string,
          load: () => Promise<unknown>,
        ) => {
          const value = await load();
          return value;
        },
      },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: service },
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

    const address = {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    };
    await establishmentModel.collection.insertMany([
      {
        _id: shopA,
        ownerId: owner,
        name: 'Shop A',
        type: 'bakery',
        status: EstablishmentStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        address,
      },
      {
        _id: shopB,
        ownerId: otherMerchant,
        name: 'Shop B',
        type: 'bakery',
        status: EstablishmentStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        address,
      },
    ] as never[]);

    const now = Date.now();
    const offer = (
      _id: Types.ObjectId,
      status: OfferStatus,
      merchantId: Types.ObjectId,
      extra: Json = {},
    ) => ({
      _id,
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      merchantId,
      establishmentId: shopA,
      type: 'surprise_bag',
      status,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      images: ['https://img.test/offer.jpg'],
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(now - HOUR_MS),
      availableUntil: new Date(now + 4 * HOUR_MS),
      createdAt: new Date(),
      ...extra,
    });
    await offerModel.collection.insertMany([
      offer(ids.draft, OfferStatus.DRAFT, owner),
      offer(ids.managerDraft, OfferStatus.DRAFT, manager),
      offer(ids.active, OfferStatus.ACTIVE, owner),
      offer(ids.soldOut, OfferStatus.SOLD_OUT, owner),
      offer(ids.expired, OfferStatus.EXPIRED, owner, { availableUntil: new Date(now - HOUR_MS) }),
      offer(ids.cancelled, OfferStatus.CANCELLED, owner),
      offer(ids.suspended, OfferStatus.SUSPENDED, owner),
      offer(ids.hidden, OfferStatus.ACTIVE, owner, { isActive: false }),
      offer(ids.activeB, OfferStatus.ACTIVE, otherMerchant, { establishmentId: shopB }),
      offer(ids.draftB, OfferStatus.DRAFT, otherMerchant, { establishmentId: shopB }),
      offer(ids.strangerDraft, OfferStatus.DRAFT, otherMerchant),
      offer(ids.upcoming, OfferStatus.ACTIVE, owner, {
        availableFrom: new Date(now + 2 * HOUR_MS),
        availableUntil: new Date(now + 6 * HOUR_MS),
      }),
      offer(ids.lapsed, OfferStatus.ACTIVE, owner, {
        availableFrom: new Date(now - 6 * HOUR_MS),
        availableUntil: new Date(now - HOUR_MS),
      }),
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function list(path: string, who: Caller): Promise<{ ids: string[]; total: unknown }> {
    caller = who;
    const res = await fetch(`${base}${path}`);
    await assertFetchContract('GET', path, res);
    const json = (await res.json()) as Json;
    expect(res.status).toBe(200);
    const rows = json['data'] as Json[];
    return {
      ids: rows.map(r => String(r['id'])).sort(),
      total: (json['meta'] as Json)['total'],
    };
  }

  const A = shopA.toHexString();

  describe('GET /offers/establishment/:id', () => {
    it.each(INSIDERS)('%s sees every offer of the shop', async (_who, who) => {
      const { ids: got, total } = await list(`/offers/establishment/${A}?limit=50`, who);
      expect(got).toEqual(ALL_OF_A);
      expect(total).toBe(ALL_OF_A.length);
    });

    it.each(OUTSIDERS)('%s sees its visible active offers only', async (_who, who) => {
      const { ids: got, total } = await list(`/offers/establishment/${A}?limit=50`, who);
      expect(got).toEqual(hex(ids.active));
      expect(total).toBe(1);
    });
  });

  describe('GET /offers?establishmentId=', () => {
    it.each(INSIDERS)('%s lists the shop’s drafts', async (_who, who) => {
      const { ids: got } = await list(`/offers?establishmentId=${A}&status=draft`, who);
      expect(got).toEqual(hex(ids.draft, ids.managerDraft, ids.strangerDraft));
    });

    it.each(OUTSIDERS)('%s lists no drafts', async (_who, who) => {
      const { ids: got, total } = await list(`/offers?establishmentId=${A}&status=draft`, who);
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });

    it.each([OfferStatus.CANCELLED, OfferStatus.SUSPENDED])(
      'a consumer asking for %s offers lists none',
      async status => {
        const { ids: got } = await list(
          `/offers?establishmentId=${A}&status=${status}`,
          as(UserRole.CONSUMER),
        );
        expect(got).toEqual([]);
      },
    );

    it.each([
      [OfferStatus.SOLD_OUT, ids.soldOut],
      [OfferStatus.EXPIRED, ids.expired],
    ])('a consumer asking for %s offers gets them', async (status, id) => {
      const { ids: got } = await list(
        `/offers?establishmentId=${A}&status=${status}`,
        as(UserRole.CONSUMER),
      );
      expect(got).toEqual(hex(id));
    });

    it.each(OUTSIDERS)(
      '%s naming the shop and no status sees its visible active offers',
      async (_who, who) => {
        const { ids: got } = await list(`/offers?establishmentId=${A}`, who);
        expect(got).toEqual(hex(ids.active));
      },
    );
  });

  describe('GET /offers?status=draft', () => {
    it.each(OUTSIDERS)('%s naming no shop lists no drafts', async (_who, who) => {
      const { ids: got } = await list('/offers?status=draft&limit=50', who);
      expect(got).toEqual([]);
    });

    it('an admin lists every draft', async () => {
      const { ids: got } = await list('/offers?status=draft&limit=50', as(UserRole.ADMIN));
      expect(got).toEqual(hex(ids.draft, ids.managerDraft, ids.draftB, ids.strangerDraft));
    });

    it('naming themselves as merchantId lists no drafts: those are on my-offers', async () => {
      const { ids: got } = await list(
        `/offers?merchantId=${owner.toHexString()}&status=draft`,
        OWNER,
      );
      expect(got).toEqual([]);
    });

    it('the merchant who created a draft in a shop they do not own does not list it', async () => {
      const { ids: got } = await list(
        `/offers?merchantId=${otherMerchant.toHexString()}&status=draft&limit=50`,
        as(UserRole.MERCHANT, otherMerchant),
      );
      expect(got).toEqual([]);
    });

    it('a merchant naming another merchant sees none of their drafts', async () => {
      const { ids: got } = await list(
        `/offers?merchantId=${otherMerchant.toHexString()}&status=draft`,
        OWNER,
      );
      expect(got).toEqual([]);
    });
  });

  describe('an outsider sees active offers inside their window only', () => {
    it.each([
      ['naming the shop', `/offers?establishmentId=${A}&limit=50`],
      ['naming the shop and active', `/offers?establishmentId=${A}&status=active&limit=50`],
      ['naming active only', '/offers?status=active&limit=50'],
      ['naming the merchant', `/offers?merchantId=${owner.toHexString()}&limit=50`],
      ['through the shop route', `/offers/establishment/${A}?limit=50`],
    ])('%s', async (_how, path) => {
      for (const [who, caller] of OUTSIDERS) {
        const { ids: got } = await list(path, caller);
        expect({ who, upcoming: got.includes(ids.upcoming.toHexString()) }).toEqual({
          who,
          upcoming: false,
        });
        expect({ who, lapsed: got.includes(ids.lapsed.toHexString()) }).toEqual({
          who,
          lapsed: false,
        });
        expect({ who, live: got.includes(ids.active.toHexString()) }).toEqual({ who, live: true });
      }
    });

    it.each(INSIDERS)('%s still sees them, to manage them', async (_who, who) => {
      const { ids: got } = await list(`/offers?establishmentId=${A}&status=active&limit=50`, who);
      expect(got).toEqual(hex(ids.active, ids.hidden, ids.upcoming, ids.lapsed));
    });
  });

  /*
   * The urgent list (offers ending soon) holds only offers on sale that
   * customers can see, like the featured one: a hidden offer (`isActive:
   * false`) is not in it, and hiding or showing one purges both lists.
   */
  describe('GET /offers/urgent', () => {
    it.each([...INSIDERS, ...OUTSIDERS])(
      '%s gets the visible active offers ending soon, not a hidden one',
      async (_who, who) => {
        const { ids: got, total } = await list('/offers/urgent?hoursUntilExpiry=5&limit=50', who);
        expect(got).toEqual(hex(ids.active, ids.activeB));
        expect(total).toBe(2);
      },
    );
  });

  describe('GET /offers (the consumer feed) is unchanged', () => {
    it('lists live offers of every shop', async () => {
      const { ids: got } = await list('/offers?limit=50', as(UserRole.CONSUMER));
      expect(got).toEqual(hex(ids.active, ids.activeB));
    });
  });

  describe('GET /offers/my-offers (the merchant dashboard) still returns drafts', () => {
    it('the owner gets every draft of their shop, whoever created it', async () => {
      const { ids: got } = await list('/offers/my-offers?limit=50&status=draft', OWNER);
      expect(got).toEqual(hex(ids.draft, ids.managerDraft, ids.strangerDraft));
    });

    it('the owner gets every offer of their shop', async () => {
      const { ids: got, total } = await list('/offers/my-offers?limit=50', OWNER);
      expect(got).toEqual(ALL_OF_A);
      expect(total).toBe(ALL_OF_A.length);
    });

    it('the owner naming their shop gets it', async () => {
      const { ids: got } = await list(`/offers/my-offers?limit=50&establishmentId=${A}`, OWNER);
      expect(got).toEqual(ALL_OF_A);
    });

    it('a merchant gets the offers of the shop they own, not one they created elsewhere', async () => {
      const { ids: got } = await list(
        '/offers/my-offers?limit=50',
        as(UserRole.MERCHANT, otherMerchant),
      );
      expect(got).toEqual(hex(ids.activeB, ids.draftB));
    });

    it('a merchant naming a shop they do not own gets nothing', async () => {
      const { ids: got, total } = await list(
        `/offers/my-offers?limit=50&establishmentId=${A}`,
        as(UserRole.MERCHANT, otherMerchant),
      );
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });

    it('a merchant who owns no shop gets nothing', async () => {
      const { ids: got, total } = await list('/offers/my-offers?limit=50', as(UserRole.MERCHANT));
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });

    it('a location manager with no shop gets nothing', async () => {
      const { ids: got, total } = await list(
        '/offers/my-offers?limit=50',
        as(UserRole.LOCATION_MANAGER),
      );
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });

    it('the assigned location manager gets every offer of the shop', async () => {
      const { ids: got } = await list('/offers/my-offers?limit=50', MANAGER);
      expect(got).toEqual(ALL_OF_A);
    });
  });

  /**
   * The admin list of offers about to end. Its page is nested one level deeper
   * than the other lists (`data: { data, total }`, ExpiringOffersPageDto); the
   * contract check is what keeps that shape from changing under the web hook.
   */
  describe('GET /offers/expiring', () => {
    it('answers one { data, total } page of the active, visible offers ending in the window', async () => {
      caller = as(UserRole.ADMIN);
      const path = '/offers/expiring?hours=5';
      const res = await fetch(`${base}${path}`);
      await assertFetchContract('GET', path, res);
      const json = (await res.json()) as Json;

      expect(res.status).toBe(200);
      const page = json['data'] as { data: Json[]; total: unknown };
      expect(page.data.map(r => String(r['id'])).sort()).toEqual(hex(ids.active, ids.activeB));
      expect(page.total).toBe(2);
    });
  });
});
