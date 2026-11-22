/**
 * An offer's `estimatedWeight` over real HTTP against a real MongoDB: what
 * `POST /offers` and `PATCH /offers/:id` accept, and what `GET
 * /offers/my-offers` sends back for the merchant's edit form.
 *
 * The field used to take any text up to 50 characters, and no screen set it.
 * The web create and edit forms now send "1.5 kg"; the sustainability figures
 * count a stated weight as it is (no type multiplier), so the server holds it
 * to the one shared rule (`isOfferWeight` in @foodwaste/shared): "<kg> kg",
 * 0.1 to 50 kg, up to 3 decimals, or '' to clear it. A refusal is a 400
 * VALIDATION_FORMAT on the field, and nothing is written.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/offer-weight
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

const HOUR_MS = 60 * 60 * 1000;

type Json = Record<string, unknown>;

interface Reply {
  status: number;
  body: Json;
}

/** Values the rule refuses, each with why. */
const REFUSED: readonly (readonly [string, unknown])[] = [
  ['no unit', '1.5'],
  ['a comma', '1,5 kg'],
  ['grams', '500 g'],
  ['above 50 kg', '80 kg'],
  ['below 0.1 kg', '0.05 kg'],
  ['zero', '0 kg'],
  ['free text', 'environ 2 kg'],
  ['four decimals', '1.2345 kg'],
];

describe('an offer weight per bag (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let app: INestApplication;
  let base: string;

  const owner = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const OWNER = { userId: owner.toHexString(), role: UserRole.MERCHANT, email: 'o@test.tn' };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      ctx.switchToHttp().getRequest<{ user?: unknown }>().user = OWNER;
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `offer_weight_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      connection,
      establishmentsService,
      cacheService: {
        invalidateNamespace: jest.fn().mockResolvedValue(undefined),
        getOrSetInNamespace: async (
          _namespace: string,
          _key: string,
          load: () => Promise<unknown>,
        ) => {
          const value = await load();
          return value;
        },
      },
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: service },
        {
          provide: SupabaseStorageService,
          useValue: {
            uploadFiles: jest
              .fn()
              .mockResolvedValue([{ downloadURL: 'https://cdn.test/offers/a.jpg' }]),
          },
        },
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

    await establishmentModel.collection.insertOne({
      _id: shop,
      ownerId: owner,
      name: 'Boulangerie du Lac',
      type: 'bakery',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      // A paid store with no period end is stopped (storeStopCode), as the scan stops it.
      subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    } as never);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await offerModel.collection.deleteMany({});
  });

  async function send(method: 'GET' | 'POST' | 'PATCH', path: string, body?: Json) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Json } as Reply;
  }

  /** The field errors of a 400, as `{ field: code }`. */
  const fieldCodes = (reply: Reply): Record<string, unknown> =>
    Object.fromEntries(
      ((reply.body['errors'] ?? []) as { field: string; code: string }[]).map(e => [
        e.field,
        e.code,
      ]),
    );

  const createBody = (extra: Json = {}): Json => ({
    title: 'Panier du soir',
    description: 'Viennoiseries et pain du jour, a recuperer avant la fermeture.',
    establishmentId: shop.toHexString(),
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8 },
    totalQuantity: 4,
    availableFrom: new Date(Date.now() + HOUR_MS).toISOString(),
    availableUntil: new Date(Date.now() + 3 * HOUR_MS).toISOString(),
    pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 4 }],
    timezone: 'Africa/Tunis',
    ...extra,
  });

  /** A live offer as stored, with `weight` or none. */
  const live = async (weight?: string): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      title: 'Panier du jour',
      description: 'Invendus du jour, a recuperer en boutique.',
      merchantId: owner,
      establishmentId: shop,
      type: 'surprise_bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(Date.now() - HOUR_MS),
      availableUntil: new Date(Date.now() + 3 * HOUR_MS),
      createdAt: new Date(),
      ...(weight === undefined ? {} : { estimatedWeight: weight }),
    } as never);
    return id;
  };

  const storedWeight = async (id?: Types.ObjectId): Promise<unknown> => {
    const doc = (await offerModel.collection.findOne(id ? { _id: id } : {})) as Json | null;
    return doc?.['estimatedWeight'];
  };

  describe('POST /offers', () => {
    it('stores "1.5 kg" as sent', async () => {
      const res = await send('POST', '/offers', createBody({ estimatedWeight: '1.5 kg' }));

      expect(res.status).toBe(201);
      expect(await storedWeight()).toBe('1.5 kg');
    });

    it('creates an offer with no weight when none is sent', async () => {
      const res = await send('POST', '/offers', createBody());

      expect(res.status).toBe(201);
      expect(await storedWeight()).toBeUndefined();
    });

    it.each(REFUSED)(
      'refuses %s (%j) with VALIDATION_FORMAT and creates nothing',
      async (_c, w) => {
        const res = await send('POST', '/offers', createBody({ estimatedWeight: w }));

        expect(res.status).toBe(400);
        expect(fieldCodes(res)).toMatchObject({ estimatedWeight: 'VALIDATION_FORMAT' });
        expect(await offerModel.collection.countDocuments({})).toBe(0);
      },
    );

    it('refuses a number (not the "<kg> kg" text) and creates nothing', async () => {
      const res = await send('POST', '/offers', createBody({ estimatedWeight: 1.5 }));

      expect(res.status).toBe(400);
      expect(fieldCodes(res)).toHaveProperty('estimatedWeight');
      expect(await offerModel.collection.countDocuments({})).toBe(0);
    });
  });

  describe('POST /offers with an image (multipart, as the web create panel sends it)', () => {
    /** The form `dashboardService.createSurpriseBag` builds when an image is attached. */
    const multipart = async (estimatedWeight: string): Promise<Reply> => {
      const body = createBody({ estimatedWeight });
      const form = new FormData();
      form.append('images', new Blob([Buffer.from('fake-jpeg')], { type: 'image/jpeg' }), 'a.jpg');
      for (const [key, value] of Object.entries(body)) {
        if (key === 'pricing') {
          for (const [pk, pv] of Object.entries(value as Json)) {
            form.append(`pricing[${pk}]`, String(pv));
          }
        } else if (key === 'pickupTimeSlots') {
          (value as Record<string, string>[]).forEach((slot, i) => {
            form.append(`pickupTimeSlots[${i}][startTime]`, String(slot['startTime']));
            form.append(`pickupTimeSlots[${i}][endTime]`, String(slot['endTime']));
          });
        } else {
          form.append(key, String(value));
        }
      }
      const res = await fetch(`${base}/offers`, { method: 'POST', body: form });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Json };
    };

    it('stores the weight as sent', async () => {
      const res = await multipart('1.5 kg');

      expect(res.status).toBe(201);
      expect(await storedWeight()).toBe('1.5 kg');
    });

    it('refuses a weight outside the rule and creates nothing', async () => {
      const res = await multipart('80 kg');

      expect(res.status).toBe(400);
      expect(fieldCodes(res)).toMatchObject({ estimatedWeight: 'VALIDATION_FORMAT' });
      expect(await offerModel.collection.countDocuments({})).toBe(0);
    });
  });

  describe('PATCH /offers/:id', () => {
    it('changes the weight', async () => {
      const id = await live('1.5 kg');

      const res = await send('PATCH', `/offers/${id.toHexString()}`, { estimatedWeight: '2 kg' });

      expect(res.status).toBe(200);
      expect(await storedWeight(id)).toBe('2 kg');
    });

    it('sets a weight on an offer that had none', async () => {
      const id = await live();

      const res = await send('PATCH', `/offers/${id.toHexString()}`, {
        estimatedWeight: '0.75 kg',
      });

      expect(res.status).toBe(200);
      expect(await storedWeight(id)).toBe('0.75 kg');
    });

    it('an empty string clears it', async () => {
      const id = await live('1.5 kg');

      const res = await send('PATCH', `/offers/${id.toHexString()}`, { estimatedWeight: '' });

      expect(res.status).toBe(200);
      expect(await storedWeight(id)).toBe('');
    });

    it('an edit that does not send the weight leaves it as it was', async () => {
      const id = await live('1.5 kg');

      const res = await send('PATCH', `/offers/${id.toHexString()}`, { title: 'Panier du matin' });

      expect(res.status).toBe(200);
      expect(await storedWeight(id)).toBe('1.5 kg');
    });

    it.each(REFUSED)('refuses %s (%j) and leaves the weight as it was', async (_c, w) => {
      const id = await live('1.5 kg');

      const res = await send('PATCH', `/offers/${id.toHexString()}`, { estimatedWeight: w });

      expect(res.status).toBe(400);
      expect(fieldCodes(res)).toMatchObject({ estimatedWeight: 'VALIDATION_FORMAT' });
      expect(await storedWeight(id)).toBe('1.5 kg');
    });
  });

  describe('GET /offers/my-offers sends the weight the edit form opens on', () => {
    const cardOf = async (id: Types.ObjectId): Promise<Json | undefined> => {
      const res = await send('GET', '/offers/my-offers?limit=100');
      expect(res.status).toBe(200);
      return (res.body['data'] as Json[]).find(card => card['id'] === id.toHexString());
    };

    it('a stored weight is on the card', async () => {
      const id = await live('1.5 kg');

      expect(await cardOf(id)).toMatchObject({ estimatedWeight: '1.5 kg' });
    });

    it.each([
      ['none stored', undefined],
      ['an empty one (cleared)', ''],
    ])('no weight on the card when %s', async (_case, weight) => {
      const id = await live(weight);

      const card = await cardOf(id);
      expect(card).toBeDefined();
      expect(card).not.toHaveProperty('estimatedWeight');
    });
  });
});
