/**
 * Every route that changes an offer lets only the people who work on it
 * change it, over real HTTP against a real MongoDB, through the real
 * `RolesGuard`, exception filter and validation pipe.
 *
 * Who works on an offer: its creator (a merchant), the owner of its
 * establishment, the location manager assigned there, and administrators.
 * Moderators may read every offer but change none.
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
 *
 * Unauthenticated callers never reach these routes: the class-level
 * `JwtAuthGuard` answers 401 first (replaced here by a signed-in stub).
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
  const pendingEstablishment = new Types.ObjectId();

  const ids = {
    draft: new Types.ObjectId(),
    managerDraft: new Types.ObjectId(),
    active: new Types.ObjectId(),
    reserved: new Types.ObjectId(),
    expired: new Types.ObjectId(),
    pendingDraft: new Types.ObjectId(),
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
      { _id: owner, role: 'merchant', firstName: 'Amel', lastName: 'Owner' },
      { _id: manager, role: 'location_manager', firstName: 'Mehdi', lastName: 'Manager' },
    ]);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      establishmentsService,
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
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
      address,
    });
    await establishmentModel.collection.insertMany([
      establishment(establishmentA, owner, EstablishmentStatus.ACTIVE),
      establishment(establishmentB, otherMerchant, EstablishmentStatus.ACTIVE),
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
    ] as never[]);
  }

  beforeEach(async () => {
    uploadFiles.mockClear();
    await seed();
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
      writers: [ADMIN, OWNER],
      // The route is MERCHANT/ADMIN only: location managers are refused by role.
      outsiders: [...everyOutsider, MANAGER, MODERATOR],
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
  });
});
