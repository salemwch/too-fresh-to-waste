/**
 * `GET /offers/:id` shows a draft only to the people who work on it, and a
 * merchant's personal contact only to that merchant and to staff, over real
 * HTTP against a real MongoDB, through the real exception filter and pipes.
 *
 * `OffersService.findById` matched on `_id` alone, so anyone signed in who
 * held a draft's id read it (and counted as a view of it), and every caller
 * got the offer creator's personal email and phone number from the merchant
 * lookup. The mobile app reads only `merchantId.profileImage` there.
 *
 * Who may see a draft: its creator, the owner of its establishment, the
 * location manager assigned to that establishment, administrators and
 * moderators. Everyone else gets the 404 an unknown id gets. Offers that were
 * public once (sold out, expired, cancelled, suspended) stay readable: the
 * app opens them from favourites, notifications and deep links.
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
import { UserSchema } from '../../users/schemas/user.schema';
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

describe('GET /offers/:id shows drafts and merchant contact only to whom they belong (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<never>;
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

  const merchantA = new Types.ObjectId();
  const merchantB = new Types.ObjectId();
  const managerOfA = new Types.ObjectId();
  const establishmentA = new Types.ObjectId();
  const establishmentB = new Types.ObjectId();

  /** Created by merchant A on their own establishment. */
  const draftByOwner = new Types.ObjectId();
  /** Created by A's location manager: `merchantId` is the manager, not A. */
  const draftByManager = new Types.ObjectId();
  const published: Record<string, Types.ObjectId> = {
    [OfferStatus.ACTIVE]: new Types.ObjectId(),
    [OfferStatus.SOLD_OUT]: new Types.ObjectId(),
    [OfferStatus.EXPIRED]: new Types.ObjectId(),
    [OfferStatus.CANCELLED]: new Types.ObjectId(),
    [OfferStatus.SUSPENDED]: new Types.ObjectId(),
  };
  const publishedAs = (status: OfferStatus): Types.ObjectId => {
    const found = published[status];
    if (found === undefined) {
      throw new Error(`no offer seeded as ${status}`);
    }
    return found;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_detail_visibility_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const userModel = connection.model('User', UserSchema);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      establishmentsService,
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
        _id: establishmentA,
        ownerId: merchantA,
        name: 'Boulangerie A',
        status: EstablishmentStatus.ACTIVE,
        isDeleted: false,
        phoneNumber: '+21670000001',
        email: 'shop-a@test.tn',
        address,
      },
      {
        _id: establishmentB,
        ownerId: merchantB,
        name: 'Patisserie B',
        status: EstablishmentStatus.ACTIVE,
        isDeleted: false,
        address,
      },
    ] as never[]);
    await userModel.collection.insertMany([
      {
        _id: merchantA,
        role: 'merchant',
        firstName: 'Amel',
        lastName: 'Merchant',
        email: 'amel.private@test.tn',
        phoneNumber: '+21698000001',
        profileImage: 'https://img.test/amel.jpg',
      },
      {
        _id: managerOfA,
        role: 'location_manager',
        firstName: 'Mehdi',
        lastName: 'Manager',
        email: 'mehdi.private@test.tn',
        phoneNumber: '+21698000002',
      },
    ] as never[]);

    const now = Date.now();
    const offer = (_id: Types.ObjectId, status: OfferStatus, merchantId: Types.ObjectId) => ({
      _id,
      title: `Panier ${status}`,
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
      viewCount: 0,
      viewedBy: [],
      availableFrom: new Date(now - HOUR_MS),
      availableUntil: new Date(now + 4 * HOUR_MS),
    });
    await offerModel.collection.insertMany([
      offer(draftByOwner, OfferStatus.DRAFT, merchantA),
      offer(draftByManager, OfferStatus.DRAFT, managerOfA),
      ...Object.entries(published).map(([status, id]) =>
        offer(id, status as OfferStatus, merchantA),
      ),
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function view(id: Types.ObjectId, as: Caller): Promise<{ status: number; json: Json }> {
    caller = as;
    const res = await fetch(`${base}/offers/${id.toHexString()}`);
    const json = (await res.json()) as Json;
    return { status: res.status, json };
  }

  const as = (
    role: UserRole,
    userId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const outsiders: Array<[string, Caller]> = [
    ['a consumer', as(UserRole.CONSUMER)],
    ['a driver', as(UserRole.DRIVER)],
    ['another merchant', as(UserRole.MERCHANT, merchantB)],
    [
      "another establishment's location manager",
      as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), establishmentB),
    ],
    ['a location manager with no assignment', as(UserRole.LOCATION_MANAGER)],
  ];

  describe('a draft', () => {
    it.each(outsiders)(
      '%s gets the same 404 an unknown id gets, for either draft',
      async (_who, outsider) => {
        const unknown = await view(new Types.ObjectId(), outsider);
        expect(unknown.status).toBe(404);

        for (const draft of [draftByOwner, draftByManager]) {
          const { status, json } = await view(draft, outsider);
          expect(status).toBe(404);
          expect(json['code']).toBe('OFFER_NOT_FOUND');
          expect(json['code']).toBe(unknown.json['code']);
          expect(json['message']).toBe(unknown.json['message']);
          expect(json['data']).toBeUndefined();
        }
      },
    );

    it('is not counted as viewed by someone refused it', async () => {
      await view(draftByOwner, as(UserRole.CONSUMER));

      const stored = await offerModel.collection.findOne({ _id: draftByOwner } as never);
      expect((stored as unknown as { viewCount: number }).viewCount).toBe(0);
    });

    it.each([
      ['its creator, the owner', as(UserRole.MERCHANT, merchantA), draftByOwner],
      ["the owner, for their manager's draft", as(UserRole.MERCHANT, merchantA), draftByManager],
      [
        'its creator, the manager',
        as(UserRole.LOCATION_MANAGER, managerOfA, establishmentA),
        draftByManager,
      ],
      [
        "the establishment's other location manager",
        as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), establishmentA),
        draftByOwner,
      ],
      ['an admin', as(UserRole.ADMIN), draftByOwner],
      ['a moderator', as(UserRole.MODERATOR), draftByManager],
    ])('%s sees it', async (_who, viewer, draft) => {
      const { status, json } = await view(draft, viewer);

      expect(status).toBe(200);
      expect((json['data'] as Json)['status']).toBe(OfferStatus.DRAFT);
    });
  });

  describe('an offer that was public', () => {
    it.each(Object.keys(published))('a consumer still opens a %s offer', async status => {
      const { status: http, json } = await view(
        publishedAs(status as OfferStatus),
        as(UserRole.CONSUMER),
      );

      expect(http).toBe(200);
      expect((json['data'] as Json)['status']).toBe(status);
    });
  });

  /**
   * The merchant web's Repeat reconciles a reactivation it could not confirm
   * by reading the offer back here, as its owner: `data.status` and
   * `data.availableUntil`, at the top level of `data`.
   */
  describe('the owner reads back the status and the window end', () => {
    it.each([
      [OfferStatus.ACTIVE, 4 * HOUR_MS],
      [OfferStatus.EXPIRED, -HOUR_MS],
    ])('of a %s offer', async (status, untilFromNow) => {
      const id = publishedAs(status);
      const until = new Date(Math.floor(Date.now() / 1000) * 1000 + untilFromNow);
      await offerModel.collection.updateOne({ _id: id } as never, {
        $set: { availableUntil: until },
      });

      const { status: http, json } = await view(id, as(UserRole.MERCHANT, merchantA));

      expect(http).toBe(200);
      const data = json['data'] as Json;
      expect(data['status']).toBe(status);
      expect(data['availableUntil']).toBe(until.toISOString());
    });
  });

  describe("the creator's personal contact", () => {
    const merchantOf = (json: Json): Json => (json['data'] as Json)['merchantId'] as Json;

    it.each(outsiders)('is not shown to %s', async (_who, outsider) => {
      const { json } = await view(publishedAs(OfferStatus.ACTIVE), outsider);

      const merchant = merchantOf(json);
      expect(merchant).not.toHaveProperty('email');
      expect(merchant).not.toHaveProperty('phoneNumber');
      // What the app does read stays.
      expect(merchant['profileImage']).toBe('https://img.test/amel.jpg');
      expect(merchant['firstName']).toBe('Amel');
    });

    it("keeps the establishment's own business contact", async () => {
      const { json } = await view(publishedAs(OfferStatus.ACTIVE), as(UserRole.CONSUMER));

      const establishment = (json['data'] as Json)['establishmentId'] as Json;
      expect(establishment['phoneNumber']).toBe('+21670000001');
      expect(establishment['email']).toBe('shop-a@test.tn');
    });

    it.each([
      ['the merchant themselves', as(UserRole.MERCHANT, merchantA)],
      ['an admin', as(UserRole.ADMIN)],
      ['a moderator', as(UserRole.MODERATOR)],
    ])('is shown to %s', async (_who, viewer) => {
      const { json } = await view(publishedAs(OfferStatus.ACTIVE), viewer);

      expect(merchantOf(json)).toMatchObject({
        email: 'amel.private@test.tn',
        phoneNumber: '+21698000001',
      });
    });
  });
});
