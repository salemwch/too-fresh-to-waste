/**
 * Pausing an offer, over real HTTP against a real MongoDB, through the real
 * `RolesGuard`, exception filter and validation pipe.
 *
 * A pause takes one offer off sale for now: no new reservation, while every
 * reservation already made stays as it is and its orders run their course.
 * The window keeps running, so a paused offer still ends with it. Only the
 * people who work for the shop pause and resume (the owner and the location
 * manager assigned there); an administrator suspends instead, which is a
 * different status with a different meaning. Resuming puts the offer back
 * as the stock says (ACTIVE with a bag left, SOLD_OUT without) and is not a
 * new publication.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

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
import { OfferSchema, OfferStatus, type OfferDocument } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

interface Reply {
  status: number;
  code: unknown;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe('Pausing an offer (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<never>;
  let service: OffersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  const recordListing = jest.fn().mockResolvedValue(undefined);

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
  const shop = new Types.ObjectId();
  const otherShop = new Types.ObjectId();

  const as = (
    role: UserRole,
    userId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const OWNER = as(UserRole.MERCHANT, owner);
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, shop);
  const OTHER_MERCHANT = as(UserRole.MERCHANT, otherMerchant);
  const OTHER_MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), otherShop);
  const ADMIN = as(UserRole.ADMIN);
  const MODERATOR = as(UserRole.MODERATOR);
  const CONSUMER = as(UserRole.CONSUMER);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_pause_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<never>;

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      streakService: { recordListing },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: service },
        { provide: SupabaseStorageService, useValue: { uploadFiles: jest.fn() } },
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

  /** A trading shop: approved, paid for 30 more days. */
  const tradingShop = (_id: Types.ObjectId, ownerId: Types.ObjectId, extra: Json = {}): Json => ({
    _id,
    ownerId,
    name: `Shop ${_id.toHexString().slice(-4)}`,
    status: EstablishmentStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date(Date.now() + 30 * DAY_MS),
    address: {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    },
    ...extra,
  });

  beforeEach(async () => {
    recordListing.mockClear();
    await offerModel.collection.deleteMany({});
    await establishmentModel.collection.deleteMany({});
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(otherShop, otherMerchant),
    ] as never[]);
  });

  const published = new Date(Date.now() - 2 * HOUR_MS);

  /** An offer of `shop`, five bags, on sale for four more hours, unless `extra` says otherwise. */
  async function put(status: OfferStatus | string, extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      merchantId: owner,
      establishmentId: shop,
      type: 'surprise_bag',
      status,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      images: ['https://img.test/old.jpg'],
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(Date.now() - HOUR_MS),
      availableUntil: new Date(Date.now() + 4 * HOUR_MS),
      publishedAt: published,
      ...extra,
    } as never);
    return _id;
  }

  /** A paused offer, as `PATCH /offers/:id/pause` leaves one. */
  const paused = async (extra: Json = {}): Promise<Types.ObjectId> => {
    const id = await put(OfferStatus.PAUSED, {
      pause: { scope: 'offer', at: new Date(Date.now() - HOUR_MS), by: owner },
      ...extra,
    });
    return id;
  };

  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = (await offerModel.collection.findOne({ _id: id } as never)) as unknown as Json;
    const { updatedAt: _u, ...rest } = doc;
    return rest;
  }

  async function send(
    who: Caller,
    id: Types.ObjectId,
    suffix: string,
    body: Json = {},
  ): Promise<Reply & { data: Json }> {
    caller = who;
    const res = await fetch(`${base}/offers/${id.toHexString()}${suffix}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'], data: (json['data'] ?? {}) as Json };
  }

  const reply = (r: Reply): Reply => ({ status: r.status, code: r.code });
  const OK = { status: 200, code: undefined };

  describe('PATCH /offers/:id/pause', () => {
    it.each([
      ['the owner', OWNER],
      ['the location manager of the shop', MANAGER],
    ])('%s pauses an offer on sale, keeping its reservations', async (_label, who) => {
      const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 2, soldQuantity: 1 });

      const r = await send(who, id, '/pause');

      expect(reply(r)).toEqual(OK);
      const after = await stored(id);
      expect({
        status: after['status'],
        scope: (after['pause'] as Json)['scope'],
        by: String((after['pause'] as Json)['by']),
        reservedQuantity: after['reservedQuantity'],
        soldQuantity: after['soldQuantity'],
        isActive: after['isActive'],
        publishedAt: after['publishedAt'],
      }).toEqual({
        status: OfferStatus.PAUSED,
        scope: 'offer',
        by: who.userId,
        reservedQuantity: 2,
        soldQuantity: 1,
        isActive: true,
        publishedAt: published,
      });
      expect((after['pause'] as Json)['at']).toBeInstanceOf(Date);
    });

    it('a sold-out offer is paused too: its bags are all reserved, none is lost', async () => {
      const id = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 3, soldQuantity: 2 });

      expect(reply(await send(OWNER, id, '/pause'))).toEqual(OK);
      expect(await stored(id)).toMatchObject({
        status: OfferStatus.PAUSED,
        reservedQuantity: 3,
        soldQuantity: 2,
      });
    });

    it.each([
      ['an administrator', ADMIN, { status: 403, code: 'FORBIDDEN' }],
      ['a moderator', MODERATOR, { status: 403, code: 'FORBIDDEN' }],
      ['a customer', CONSUMER, { status: 403, code: 'FORBIDDEN' }],
      ['another merchant', OTHER_MERCHANT, { status: 403, code: 'OFFER_NOT_YOURS' }],
      ['the manager of another shop', OTHER_MANAGER, { status: 403, code: 'OFFER_NOT_YOURS' }],
    ])('%s may not pause it, and nothing changes', async (_label, who, expected) => {
      const id = await put(OfferStatus.ACTIVE);
      const before = await stored(id);

      expect(reply(await send(who, id, '/pause'))).toEqual(expected);
      expect(await stored(id)).toEqual(before);
    });

    it.each([
      [OfferStatus.DRAFT, {}, { status: 400, code: 'OFFER_PAUSE_NOT_ALLOWED' }],
      [OfferStatus.CANCELLED, {}, { status: 400, code: 'OFFER_PAUSE_NOT_ALLOWED' }],
      [
        OfferStatus.EXPIRED,
        { availableUntil: new Date(Date.now() - HOUR_MS) },
        { status: 400, code: 'OFFER_WINDOW_PASSED' },
      ],
      // Over by its window before the expiry job marks it.
      [
        OfferStatus.ACTIVE,
        { availableUntil: new Date(Date.now() - 60_000) },
        { status: 400, code: 'OFFER_WINDOW_PASSED' },
      ],
      [OfferStatus.SUSPENDED, {}, { status: 403, code: 'OFFER_SUSPENDED' }],
    ])('a %s offer is not paused, and nothing changes', async (status, extra, expected) => {
      const id = await put(status, extra);
      const before = await stored(id);

      expect(reply(await send(OWNER, id, '/pause'))).toEqual(expected);
      expect(await stored(id)).toEqual(before);
    });

    it('pausing a paused offer changes nothing', async () => {
      const id = await paused();
      const before = await stored(id);

      expect(reply(await send(OWNER, id, '/pause'))).toEqual({
        status: 400,
        code: 'OFFER_STATE_UNCHANGED',
      });
      expect(await stored(id)).toEqual(before);
    });

    it('an unknown id answers 404', async () => {
      expect(reply(await send(OWNER, new Types.ObjectId(), '/pause'))).toEqual({
        status: 404,
        code: 'OFFER_NOT_FOUND',
      });
    });
  });

  describe('a paused offer takes no new reservation', () => {
    it("the administrator's reservation route refuses it", async () => {
      const id = await paused();
      const before = await stored(id);

      expect(reply(await send(ADMIN, id, '/reserve', { quantity: 1 }))).toEqual({
        status: 400,
        code: 'OFFER_NOT_ACTIVE',
      });
      expect(await stored(id)).toEqual(before);
    });
  });

  describe('nobody pauses through a status change', () => {
    it.each([
      ['the owner', '/status', OWNER],
      ['an administrator', '/status', ADMIN],
      ['the owner', '', OWNER],
      ['an administrator', '', ADMIN],
    ])(
      '%s sending status paused to PATCH /offers/:id%s is refused',
      async (_label, suffix, who) => {
        const id = await put(OfferStatus.ACTIVE);
        const before = await stored(id);

        expect(reply(await send(who, id, suffix, { status: OfferStatus.PAUSED }))).toEqual({
          status: 403,
          code: 'OFFER_STATUS_NOT_ALLOWED',
        });
        expect(await stored(id)).toEqual(before);
      },
    );

    it('an edit of a paused offer sending its status back unchanged is applied', async () => {
      const id = await paused();

      const r = await send(OWNER, id, '', { title: 'Panier corrige', status: OfferStatus.PAUSED });

      expect(reply(r)).toEqual(OK);
      expect(await stored(id)).toMatchObject({
        title: 'Panier corrige',
        status: OfferStatus.PAUSED,
      });
    });
  });

  describe('leaving a pause through a status change', () => {
    it.each([OfferStatus.ACTIVE, OfferStatus.SOLD_OUT])(
      'to %s is refused, to an administrator too: only resuming puts it back on sale',
      async status => {
        for (const who of [OWNER, ADMIN]) {
          const id = await paused();
          const before = await stored(id);

          expect(reply(await send(who, id, '/status', { status }))).toEqual({
            status: 400,
            code: 'OFFER_PAUSED',
          });
          expect(await stored(id)).toEqual(before);
        }
      },
    );

    it.each([OfferStatus.CANCELLED, OfferStatus.DRAFT])(
      'the owner moves a paused offer with no reservation to %s',
      async status => {
        const id = await paused();

        expect(reply(await send(OWNER, id, '/status', { status }))).toEqual(OK);
        expect((await stored(id))['status']).toBe(status);
      },
    );

    it('the owner does not cancel a paused offer customers reserved', async () => {
      const id = await paused({ reservedQuantity: 1 });
      const before = await stored(id);

      expect(reply(await send(OWNER, id, '/status', { status: OfferStatus.CANCELLED }))).toEqual({
        status: 400,
        code: 'OFFER_HAS_RESERVATIONS',
      });
      expect(await stored(id)).toEqual(before);
    });
  });

  describe('PATCH /offers/:id/resume', () => {
    it.each([
      ['the owner', OWNER],
      ['the location manager of the shop', MANAGER],
    ])('%s resumes it: ACTIVE with a bag left, not a new publication', async (_label, who) => {
      const id = await paused({ reservedQuantity: 2, soldQuantity: 1 });

      const r = await send(who, id, '/resume');

      expect(reply(r)).toEqual(OK);
      expect(await stored(id)).toMatchObject({
        status: OfferStatus.ACTIVE,
        reservedQuantity: 2,
        soldQuantity: 1,
        publishedAt: published,
      });
      expect(recordListing).not.toHaveBeenCalled();
    });

    it('SOLD_OUT when every bag is reserved or sold', async () => {
      const id = await paused({ reservedQuantity: 3, soldQuantity: 2 });

      expect(reply(await send(OWNER, id, '/resume'))).toEqual(OK);
      expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
    });

    it('a hidden offer stays hidden once resumed', async () => {
      const id = await paused({ isActive: false });

      expect(reply(await send(OWNER, id, '/resume'))).toEqual(OK);
      expect(await stored(id)).toMatchObject({ status: OfferStatus.ACTIVE, isActive: false });
    });

    it('past its window it is over: no resume, it stays paused for the expiry job', async () => {
      const id = await paused({
        availableFrom: new Date(Date.now() - 5 * HOUR_MS),
        availableUntil: new Date(Date.now() - 60_000),
      });
      const before = await stored(id);

      expect(reply(await send(OWNER, id, '/resume'))).toEqual({
        status: 400,
        code: 'OFFER_WINDOW_PASSED',
      });
      expect(await stored(id)).toEqual(before);
    });

    it.each([
      [
        'its paid period ended',
        { subscriptionExpiresAt: new Date(Date.now() - 60_000) },
        { status: 403, code: 'TRIAL_EXPIRED' },
      ],
      [
        'an administrator suspended the shop',
        { status: EstablishmentStatus.SUSPENDED },
        { status: 403, code: 'ESTABLISHMENT_SUSPENDED' },
      ],
    ])('a shop that is not trading cannot resume (%s)', async (_label, shopState, expected) => {
      await establishmentModel.collection.updateOne(
        { _id: shop } as never,
        { $set: shopState } as never,
      );
      const id = await paused();
      const before = await stored(id);

      expect(reply(await send(OWNER, id, '/resume'))).toEqual(expected);
      expect(await stored(id)).toEqual(before);
    });

    it.each([
      [OfferStatus.ACTIVE, { status: 400, code: 'OFFER_NOT_PAUSED' }],
      [OfferStatus.SOLD_OUT, { status: 400, code: 'OFFER_NOT_PAUSED' }],
      [OfferStatus.DRAFT, { status: 400, code: 'OFFER_NOT_PAUSED' }],
      [OfferStatus.SUSPENDED, { status: 400, code: 'OFFER_NOT_PAUSED' }],
    ])('a %s offer is not resumed', async (status, expected) => {
      const id = await put(status);
      const before = await stored(id);

      expect(reply(await send(OWNER, id, '/resume'))).toEqual(expected);
      expect(await stored(id)).toEqual(before);
    });

    it.each([
      ['an administrator', ADMIN, { status: 403, code: 'FORBIDDEN' }],
      ['another merchant', OTHER_MERCHANT, { status: 403, code: 'OFFER_NOT_YOURS' }],
      ['the manager of another shop', OTHER_MANAGER, { status: 403, code: 'OFFER_NOT_YOURS' }],
    ])('%s may not resume it', async (_label, who, expected) => {
      const id = await paused();
      const before = await stored(id);

      expect(reply(await send(who, id, '/resume'))).toEqual(expected);
      expect(await stored(id)).toEqual(before);
    });
  });

  describe('the window still runs while paused', () => {
    const over = {
      availableFrom: new Date(Date.now() - 5 * HOUR_MS),
      availableUntil: new Date(Date.now() - 60_000),
    };

    it('the expiry job ends a paused offer with bags left as EXPIRED', async () => {
      const id = await paused({ ...over, reservedQuantity: 1 });

      await service.updateExpiredOffers();

      const after = await stored(id);
      expect(after['status']).toBe(OfferStatus.EXPIRED);
      expect(after['expiredAt']).toBeInstanceOf(Date);
    });

    it('a paused offer whose bags were all reserved or sold ends SOLD_OUT, as a sell-out', async () => {
      const id = await paused({ ...over, reservedQuantity: 2, soldQuantity: 3 });

      await service.updateExpiredOffers();

      expect((await stored(id))['status']).toBe(OfferStatus.SOLD_OUT);
    });

    it('a paused offer still in its window is left paused', async () => {
      const id = await paused();
      const before = await stored(id);

      await service.updateExpiredOffers();

      expect(await stored(id)).toEqual(before);
    });
  });
});
