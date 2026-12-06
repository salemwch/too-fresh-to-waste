/**
 * Every route that changes an offer lets only the people who work on it
 * change it, over real HTTP against a real MongoDB, through the real
 * `RolesGuard`, exception filter and validation pipe.
 *
 * Who works on an offer: the owner of its establishment, the location
 * manager assigned there, and administrators. An offer belongs to its
 * establishment: the merchant who created it in a shop they do not own is
 * not one of them. Moderators may read every offer but change none.
 *
 * What was wrong:
 * - `PATCH /offers/:id/status` checked ownership only when publishing, so any
 *   merchant or location manager could cancel, unpublish or mark sold out
 *   anyone's offer, and a location manager could set any status (SUSPENDED
 *   included). `PATCH /offers/:id` let a merchant set any status through
 *   the DTO.
 * - `PATCH /offers/:id/confirm-sale` let any merchant move another
 *   merchant's reserved stock to sold.
 * - The other write routes answered a draft that is not the caller's with 403
 *   and an unknown id with 404, which told an outsider the draft exists.
 *   They now answer it like an unknown id.
 * - `PATCH /offers/:id/images` (and `PATCH /offers/:id` with files) uploaded
 *   the caller's files to storage before checking they may change the offer.
 * - The owner of an establishment could not edit a draft their location
 *   manager created.
 * - A merchant who created an offer in a shop they do not own still managed
 *   it (and listed its drafts) through `merchantId`.
 * - `PATCH /offers/:id` with files uploaded them before refusing a status
 *   the caller may not set.
 * - A status change looked only at the status asked for: a merchant lifted
 *   a moderation suspension, put an offer whose window had passed back on
 *   sale, and cancelled or unpublished an offer customers had reserved.
 * - Publishing an offer with no establishment answered 400 INVALID_ID.
 *
 * Unauthenticated callers never reach these routes: the class-level
 * `JwtAuthGuard` answers 401 first (replaced here by a signed-in stub).
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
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
import { OfferSchema, OfferStatus } from '../schemas/offer.schema';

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

describe('Offer write routes: only who works on an offer changes it (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<never>;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  const uploadFiles = jest.fn().mockResolvedValue([{ downloadURL: 'https://img.test/new.jpg' }]);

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
  const establishmentA = new Types.ObjectId();
  const establishmentB = new Types.ObjectId();
  /** The owner's second point, as a company with several points has. */
  const establishmentA2 = new Types.ObjectId();
  const pendingEstablishment = new Types.ObjectId();

  const ids = {
    draft: new Types.ObjectId(),
    managerDraft: new Types.ObjectId(),
    active: new Types.ObjectId(),
    reserved: new Types.ObjectId(),
    expired: new Types.ObjectId(),
    pendingDraft: new Types.ObjectId(),
    suspended: new Types.ObjectId(),
    /** Created in establishment A by a merchant who does not own it. */
    strangerDraft: new Types.ObjectId(),
    strangerActive: new Types.ObjectId(),
    /** A draft whose establishment reference is missing. */
    orphanDraft: new Types.ObjectId(),
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_write_authorization_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    // Every offer creator is a user: the detail lookup that write routes reuse needs one.
    await connection.collection('users').insertMany([
      {
        _id: owner,
        role: 'merchant',
        status: UserStatus.ACTIVE,
        firstName: 'Amel',
        lastName: 'Owner',
      },
      { _id: manager, role: 'location_manager', firstName: 'Mehdi', lastName: 'Manager' },
      {
        _id: otherMerchant,
        role: 'merchant',
        status: UserStatus.ACTIVE,
        firstName: 'Bilel',
        lastName: 'Other',
      },
    ]);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: service },
        { provide: SupabaseStorageService, useValue: { uploadFiles } },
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
    const establishment = (_id: Types.ObjectId, ownerId: Types.ObjectId, status: string) => ({
      _id,
      ownerId,
      name: `Shop ${_id.toHexString().slice(-4)}`,
      status,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      // A paid store with no period end is stopped (storeStopCode), as the scan stops it.
      subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      address,
    });
    await establishmentModel.collection.insertMany([
      establishment(establishmentA, owner, EstablishmentStatus.ACTIVE),
      establishment(establishmentB, otherMerchant, EstablishmentStatus.ACTIVE),
      establishment(establishmentA2, owner, EstablishmentStatus.ACTIVE),
      establishment(pendingEstablishment, owner, EstablishmentStatus.PENDING),
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function seed(): Promise<void> {
    await offerModel.collection.deleteMany({});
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
      establishmentId: establishmentA,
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
      availableFrom: new Date(now - HOUR_MS),
      availableUntil: new Date(now + 4 * HOUR_MS),
      ...extra,
    });
    await offerModel.collection.insertMany([
      offer(ids.draft, OfferStatus.DRAFT, owner),
      offer(ids.managerDraft, OfferStatus.DRAFT, manager),
      offer(ids.active, OfferStatus.ACTIVE, owner),
      offer(ids.reserved, OfferStatus.ACTIVE, owner, { reservedQuantity: 1 }),
      offer(ids.expired, OfferStatus.EXPIRED, owner, {
        availableUntil: new Date(now - HOUR_MS),
      }),
      offer(ids.pendingDraft, OfferStatus.DRAFT, owner, {
        establishmentId: pendingEstablishment,
      }),
      offer(ids.suspended, OfferStatus.SUSPENDED, owner),
      offer(ids.strangerDraft, OfferStatus.DRAFT, otherMerchant),
      offer(ids.strangerActive, OfferStatus.ACTIVE, otherMerchant),
      offer(ids.orphanDraft, OfferStatus.DRAFT, owner),
    ] as never[]);
    await offerModel.collection.updateOne(
      { _id: ids.orphanDraft } as never,
      {
        $unset: { establishmentId: '' },
      } as never,
    );
  }

  beforeEach(async () => {
    uploadFiles.mockClear();
    await seed();
    // An administrator's cancel in one test stops the shop's publications for
    // the day (owner, 2026-12-02): each test starts from a shop that may publish.
    await connection.model(Establishment.name).collection.updateMany(
      {},
      {
        $unset: { publishingStop: '' },
      },
    );
  });

  const as = (
    role: UserRole,
    userId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const ADMIN = as(UserRole.ADMIN);
  const MODERATOR = as(UserRole.MODERATOR);
  const OWNER = as(UserRole.MERCHANT, owner);
  const OTHER_MERCHANT = as(UserRole.MERCHANT, otherMerchant);
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, establishmentA);
  const OTHER_MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), establishmentB);
  const UNASSIGNED_MANAGER = as(UserRole.LOCATION_MANAGER);
  const CONSUMER = as(UserRole.CONSUMER);
  const DRIVER = as(UserRole.DRIVER);

  type Send = (id: Types.ObjectId) => Promise<Response>;

  const json =
    (method: string, suffix: string, body?: Json): Send =>
    async id => {
      const res = await fetch(`${base}/offers/${id.toHexString()}${suffix}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return res;
    };

  const withImage =
    (suffix: string): Send =>
    async id => {
      const form = new FormData();
      form.append('images', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'a.jpg');
      const res = await fetch(`${base}/offers/${id.toHexString()}${suffix}`, {
        method: 'PATCH',
        body: form,
      });
      return res;
    };

  const reactivateBody = (): Json => ({
    availableFrom: new Date(Date.now() + HOUR_MS).toISOString(),
    availableUntil: new Date(Date.now() + 5 * HOUR_MS).toISOString(),
    pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5 }],
    totalQuantity: 5,
  });

  interface Route {
    name: string;
    send: Send;
    /** The non-draft offer the route acts on. */
    target: keyof typeof ids;
    writers: Caller[];
    outsiders: Caller[];
  }

  const everyOutsider = [OTHER_MERCHANT, OTHER_MANAGER, UNASSIGNED_MANAGER, CONSUMER, DRIVER];

  const routes: Route[] = [
    {
      name: 'PATCH /offers/:id/status (cancelled)',
      send: json('PATCH', '/status', { status: OfferStatus.CANCELLED }),
      target: 'active',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
    {
      name: 'PATCH /offers/:id',
      send: json('PATCH', '', { title: 'Panier modifie par quelqu un' }),
      target: 'active',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
    {
      name: 'PATCH /offers/:id/images',
      send: withImage('/images'),
      target: 'active',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
    {
      name: 'DELETE /offers/:id',
      send: json('DELETE', ''),
      target: 'active',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
    {
      name: 'PATCH /offers/:id/disable',
      send: json('PATCH', '/disable'),
      target: 'active',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
    {
      name: 'PATCH /offers/:id/reactivate',
      send: async id => {
        const res = await json('PATCH', '/reactivate', reactivateBody())(id);
        return res;
      },
      target: 'expired',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
    {
      name: 'PATCH /offers/:id/confirm-sale',
      send: json('PATCH', '/confirm-sale', { quantity: 1 }),
      target: 'reserved',
      writers: [ADMIN, OWNER, MANAGER],
      outsiders: [...everyOutsider, MODERATOR],
    },
  ];

  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = (await offerModel.collection.findOne({ _id: id } as never)) as unknown as Json;
    const { updatedAt: _u, ...rest } = doc;
    return rest;
  }

  async function reply(send: Send, id: Types.ObjectId, who: Caller): Promise<Reply> {
    caller = who;
    const res = await send(id);
    const body = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: body['code'] };
  }

  const label = (c: Caller): string =>
    `${c.role}${c.assignedEstablishmentId ? ' (assigned)' : ''} ${c.userId.slice(-4)}`;

  describe.each(routes)('$name', route => {
    it('an outsider is refused and nothing is written or uploaded', async () => {
      for (const who of route.outsiders) {
        const before = await stored(ids[route.target]);
        const { status } = await reply(route.send, ids[route.target], who);

        expect({ who: label(who), status }).toEqual({ who: label(who), status: 403 });
        expect(await stored(ids[route.target])).toEqual(before);
      }
      expect(uploadFiles).not.toHaveBeenCalled();
    });

    it("a draft that is not the caller's is answered exactly like an unknown id", async () => {
      for (const who of route.outsiders.filter(c => c !== MODERATOR)) {
        const before = await stored(ids.draft);
        const unknown = await reply(route.send, new Types.ObjectId(), who);
        const draft = await reply(route.send, ids.draft, who);

        expect({ who: label(who), ...draft }).toEqual({ who: label(who), ...unknown });
        expect(await stored(ids.draft)).toEqual(before);
      }
      expect(uploadFiles).not.toHaveBeenCalled();
    });

    it('each writer may act, and it is written', async () => {
      for (const who of route.writers) {
        await seed();
        const before = await stored(ids[route.target]);
        const { status, code } = await reply(route.send, ids[route.target], who);

        expect({ who: label(who), ok: status >= 200 && status < 300, code }).toEqual({
          who: label(who),
          ok: true,
          code: undefined,
        });
        expect(await stored(ids[route.target])).not.toEqual(before);
      }
    });
  });

  describe("the owner and the assigned manager work on each other's drafts", () => {
    it('the owner edits a draft their location manager created', async () => {
      caller = OWNER;
      const res = await json('PATCH', '', { title: 'Panier repris par la patronne' })(
        ids.managerDraft,
      );

      expect(res.status).toBe(200);
      expect(((await stored(ids.managerDraft)) as { title: string }).title).toBe(
        'Panier repris par la patronne',
      );
    });

    it("the assigned manager cancels the owner's draft", async () => {
      caller = MANAGER;
      const res = await json('PATCH', '/status', { status: OfferStatus.CANCELLED })(ids.draft);

      expect(res.status).toBe(200);
      expect(((await stored(ids.draft)) as { status: string }).status).toBe(OfferStatus.CANCELLED);
    });
  });

  describe('statuses a merchant or manager may set', () => {
    it.each([
      [
        'a location manager, through /status',
        MANAGER,
        json('PATCH', '/status', { status: OfferStatus.SUSPENDED }),
      ],
      [
        'a merchant, through /status',
        OWNER,
        json('PATCH', '/status', { status: OfferStatus.SUSPENDED }),
      ],
      [
        'a merchant, through PATCH /offers/:id',
        OWNER,
        json('PATCH', '', { status: OfferStatus.SUSPENDED }),
      ],
      [
        'a location manager, through PATCH /offers/:id',
        MANAGER,
        json('PATCH', '', { status: OfferStatus.EXPIRED }),
      ],
    ])('%s cannot set a moderation or system status', async (_who, who, send) => {
      caller = who;
      const before = await stored(ids.active);
      const res = await send(ids.active);
      const body = (await res.json()) as Json;

      expect(res.status).toBe(403);
      expect(body['code']).toBe('OFFER_STATUS_NOT_ALLOWED');
      expect(await stored(ids.active)).toEqual(before);
    });

    it('an admin still may', async () => {
      caller = ADMIN;
      const res = await json('PATCH', '/status', { status: OfferStatus.SUSPENDED })(ids.active);

      expect(res.status).toBe(200);
      expect(((await stored(ids.active)) as { status: string }).status).toBe(OfferStatus.SUSPENDED);
    });

    it('publishing still needs an approved establishment', async () => {
      caller = OWNER;
      const res = await json('PATCH', '/status', { status: OfferStatus.ACTIVE })(ids.pendingDraft);
      const body = (await res.json()) as Json;

      expect(res.status).toBe(403);
      expect(body['code']).toBe('ESTABLISHMENT_PENDING_APPROVAL');
      expect(((await stored(ids.pendingDraft)) as { status: string }).status).toBe(
        OfferStatus.DRAFT,
      );
    });

    it('a change that does not publish does not need an approved establishment', async () => {
      caller = OWNER;
      const edit = await json('PATCH', '', { title: 'Brouillon en attente' })(ids.pendingDraft);
      const cancel = await json('PATCH', '/status', { status: OfferStatus.CANCELLED })(
        ids.pendingDraft,
      );

      expect([edit.status, cancel.status]).toEqual([200, 200]);
      const after = (await stored(ids.pendingDraft)) as { status: string; title: string };
      expect(after).toMatchObject({ status: OfferStatus.CANCELLED, title: 'Brouillon en attente' });
    });
  });

  const statusOf = async (id: Types.ObjectId): Promise<unknown> =>
    ((await stored(id)) as { status: unknown }).status;

  async function answer(send: Send, id: Types.ObjectId, who: Caller): Promise<Reply> {
    const r = await reply(send, id, who);
    return r;
  }

  const imageWith =
    (fields: Record<string, string>): Send =>
    async id => {
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) {
        form.append(key, value);
      }
      form.append('images', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'a.jpg');
      const res = await fetch(`${base}/offers/${id.toHexString()}`, {
        method: 'PATCH',
        body: form,
      });
      return res;
    };

  describe('PATCH /offers/:id with files checks the status asked for before uploading', () => {
    it.each([
      [
        'a status only the platform sets',
        OWNER,
        'active',
        OfferStatus.SUSPENDED,
        403,
        'OFFER_STATUS_NOT_ALLOWED',
      ],
      [
        'leaving a moderation suspension',
        OWNER,
        'suspended',
        OfferStatus.ACTIVE,
        403,
        'OFFER_SUSPENDED',
      ],
      [
        'putting back on sale an offer whose window passed',
        MANAGER,
        'expired',
        OfferStatus.ACTIVE,
        400,
        'OFFER_WINDOW_PASSED',
      ],
      [
        'cancelling an offer customers reserved',
        OWNER,
        'reserved',
        OfferStatus.CANCELLED,
        400,
        'OFFER_HAS_RESERVATIONS',
      ],
    ] as const)(
      '%s is refused, nothing uploaded or written',
      async (_what, who, target, status, code, errorCode) => {
        const id = ids[target];
        const before = await stored(id);
        const r = await answer(imageWith({ status }), id, who);

        expect(r).toEqual({ status: code, code: errorCode });
        expect(uploadFiles).not.toHaveBeenCalled();
        expect(await stored(id)).toEqual(before);
      },
    );
  });

  describe('a status change looks at the status the offer is in', () => {
    describe.each([
      ['PATCH /offers/:id/status', (status: OfferStatus) => json('PATCH', '/status', { status })],
      ['PATCH /offers/:id', (status: OfferStatus) => json('PATCH', '', { status })],
    ])('%s', (_route, send) => {
      it.each([OfferStatus.ACTIVE, OfferStatus.DRAFT, OfferStatus.CANCELLED, OfferStatus.SOLD_OUT])(
        'the owner and the manager cannot lift a moderation suspension (to %s)',
        async status => {
          for (const who of [OWNER, MANAGER]) {
            const r = await answer(send(status), ids.suspended, who);
            expect({ who: label(who), ...r }).toEqual({
              who: label(who),
              status: 403,
              code: 'OFFER_SUSPENDED',
            });
            expect(await statusOf(ids.suspended)).toBe(OfferStatus.SUSPENDED);
          }
        },
      );

      it('an offer whose window passed cannot go back on sale', async () => {
        for (const who of [OWNER, MANAGER, ADMIN]) {
          const r = await answer(send(OfferStatus.ACTIVE), ids.expired, who);
          expect({ who: label(who), ...r }).toEqual({
            who: label(who),
            status: 400,
            code: 'OFFER_WINDOW_PASSED',
          });
          expect(await statusOf(ids.expired)).toBe(OfferStatus.EXPIRED);
        }
      });

      it.each([OfferStatus.CANCELLED, OfferStatus.DRAFT])(
        'the owner and the manager cannot move an offer customers reserved to %s',
        async status => {
          for (const who of [OWNER, MANAGER]) {
            const r = await answer(send(status), ids.reserved, who);
            expect({ who: label(who), ...r }).toEqual({
              who: label(who),
              status: 400,
              code: 'OFFER_HAS_RESERVATIONS',
            });
            expect(await statusOf(ids.reserved)).toBe(OfferStatus.ACTIVE);
          }
        },
      );
    });

    it('an administrator lifts a suspension', async () => {
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.ACTIVE }),
        ids.suspended,
        ADMIN,
      );
      expect(r).toEqual({ status: 200, code: undefined });
      expect(await statusOf(ids.suspended)).toBe(OfferStatus.ACTIVE);
    });

    it('an offer customers reserved may be marked sold out: it only stops new sales', async () => {
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.SOLD_OUT }),
        ids.reserved,
        OWNER,
      );
      expect(r).toEqual({ status: 200, code: undefined });
      expect(await statusOf(ids.reserved)).toBe(OfferStatus.SOLD_OUT);
    });

    it('an administrator may still cancel an offer customers reserved', async () => {
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.CANCELLED }),
        ids.reserved,
        ADMIN,
      );
      expect(r).toEqual({ status: 200, code: undefined });
      expect(await statusOf(ids.reserved)).toBe(OfferStatus.CANCELLED);
    });

    it('PATCH /offers/:id judges the window it leaves, so a draft may get new dates and go on sale', async () => {
      await offerModel.collection.updateOne(
        { _id: ids.draft } as never,
        { $set: { availableUntil: new Date(Date.now() - HOUR_MS) } } as never,
      );
      const r = await answer(
        json('PATCH', '', {
          status: OfferStatus.ACTIVE,
          availableUntil: new Date(Date.now() + 3 * HOUR_MS).toISOString(),
        }),
        ids.draft,
        OWNER,
      );
      expect(r).toEqual({ status: 200, code: undefined });
      expect(await statusOf(ids.draft)).toBe(OfferStatus.ACTIVE);
    });

    it('an expired offer does not go back on sale with new dates: that is a reactivation', async () => {
      const r = await answer(
        json('PATCH', '', {
          status: OfferStatus.ACTIVE,
          availableUntil: new Date(Date.now() + 3 * HOUR_MS).toISOString(),
        }),
        ids.expired,
        OWNER,
      );
      expect(r).toEqual({ status: 400, code: 'OFFER_WINDOW_PASSED' });
      expect(await statusOf(ids.expired)).toBe(OfferStatus.EXPIRED);
    });

    it('an offer still in its window goes back on sale', async () => {
      await offerModel.collection.updateOne(
        { _id: ids.active } as never,
        {
          $set: { status: OfferStatus.CANCELLED },
        } as never,
      );
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.ACTIVE }),
        ids.active,
        OWNER,
      );
      expect(r).toEqual({ status: 200, code: undefined });
      expect(await statusOf(ids.active)).toBe(OfferStatus.ACTIVE);
    });
  });

  describe('an offer belongs to its establishment, not to the merchant who created it', () => {
    const STRANGER = OTHER_MERCHANT;

    it('the creator who does not own the shop gets the unknown-id answer for its draft', async () => {
      const before = await stored(ids.strangerDraft);
      const unknown = await answer(
        json('PATCH', '', { title: 'Mon panier' }),
        new Types.ObjectId(),
        STRANGER,
      );
      const draft = await answer(
        json('PATCH', '', { title: 'Mon panier' }),
        ids.strangerDraft,
        STRANGER,
      );

      expect(draft).toEqual(unknown);
      expect(draft).toEqual({ status: 404, code: 'OFFER_NOT_FOUND' });
      expect(await stored(ids.strangerDraft)).toEqual(before);
    });

    it('the creator who does not own the shop cannot change its active offer', async () => {
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.CANCELLED }),
        ids.strangerActive,
        STRANGER,
      );
      expect(r).toEqual({ status: 403, code: 'OFFER_NOT_YOURS' });
      expect(await statusOf(ids.strangerActive)).toBe(OfferStatus.ACTIVE);
    });

    it('the owner of the shop manages it', async () => {
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.CANCELLED }),
        ids.strangerActive,
        OWNER,
      );
      expect(r).toEqual({ status: 200, code: undefined });
      expect(await statusOf(ids.strangerActive)).toBe(OfferStatus.CANCELLED);
    });
  });

  describe('an offer stays in its establishment', () => {
    it.each([
      ["the assigned manager, to the owner's other point", () => MANAGER, () => establishmentA2],
      ['the owner, to their other point', () => OWNER, () => establishmentA2],
      ["the owner, to another merchant's shop", () => OWNER, () => establishmentB],
      ['an admin', () => ADMIN, () => establishmentB],
    ])('%s cannot move it: 400, nothing written', async (_label, who, to) => {
      for (const id of [ids.active, ids.draft]) {
        const before = await stored(id);

        const r = await answer(
          json('PATCH', '', { establishmentId: to().toHexString() }),
          id,
          who(),
        );

        expect({ id: id.toHexString(), status: r.status }).toEqual({
          id: id.toHexString(),
          status: 400,
        });
        expect(await stored(id)).toEqual(before);
      }
    });
  });

  describe('an offer with no establishment', () => {
    it('publishing it is answered with a domain error, not INVALID_ID', async () => {
      const r = await answer(
        json('PATCH', '/status', { status: OfferStatus.ACTIVE }),
        ids.orphanDraft,
        OWNER,
      );
      expect(r).toEqual({ status: 404, code: 'OFFER_NOT_FOUND' });
      expect(await statusOf(ids.orphanDraft)).toBe(OfferStatus.DRAFT);
    });
  });
});
