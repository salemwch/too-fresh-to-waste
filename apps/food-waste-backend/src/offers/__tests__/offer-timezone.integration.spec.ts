/**
 * The `timezone` of `POST /offers` and `PATCH /offers/:id/reactivate`, over
 * real HTTP against a real MongoDB.
 *
 * The merchant web sends Tunisia wall-clock times with no offset
 * (`YYYY-MM-DDTHH:MM:00`) and `timezone: 'Africa/Tunis'`; the server turns
 * them into instants with Luxon (`TimezoneUtil.toUTC`). An unknown zone used
 * to reach Luxon, which threw a plain Error: a 500. `@IsTimeZone()` answers
 * 400 before anything is read or written.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/offer-timezone
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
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
const HOUR_MS = 60 * 60 * 1000;

type Json = Record<string, unknown>;

describe('offer windows in a named timezone (real MongoDB, HTTP)', () => {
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
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_timezone_${Date.now()}`,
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
      establishmentsService,
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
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

  /**
   * Tomorrow in Tunisia at `hh:mm`, as the web sends it (no offset), and the
   * instant it names. Tunisia keeps UTC+01:00 all year (no daylight saving
   * since 2009), so the expected instant is written out here rather than
   * computed by the code under test.
   */
  function tomorrowAt(hh: number): { wall: string; instant: string } {
    const day = DateTime.now().setZone('Africa/Tunis').plus({ days: 1 }).toISODate() ?? '';
    const pad = String(hh).padStart(2, '0');
    const utc = String(hh - 1).padStart(2, '0');
    return { wall: `${day}T${pad}:00:00`, instant: `${day}T${utc}:00:00.000Z` };
  }

  /**
   * "Right now", as the web sends it: an instant with its `Z`
   * (`Date.toISOString()`, milliseconds included), next to an end that is a
   * Tunisia wall time with no offset. The `Z` is authoritative: the start is
   * that exact instant, never re-read as a Tunisia wall time (which would put
   * it an hour in the past).
   */
  function rightNowUntil(hh: number): {
    from: string;
    until: string;
    untilInstant: string;
  } {
    const until = tomorrowAt(hh);
    // The written-out instant and Luxon's own conversion of the wall time agree.
    expect(DateTime.fromISO(until.wall, { zone: 'Africa/Tunis' }).toUTC().toISO()).toBe(
      until.instant,
    );
    return { from: new Date().toISOString(), until: until.wall, untilInstant: until.instant };
  }

  const storedWindow = async (): Promise<{ from: string; until: string }> => {
    const stored = (await offerModel.collection.findOne({})) as unknown as Json;
    return {
      from: (stored['availableFrom'] as Date).toISOString(),
      until: (stored['availableUntil'] as Date).toISOString(),
    };
  };

  async function send(method: 'POST' | 'PATCH', path: string, body: Json) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'] };
  }

  const createBody = (timezone: string, from: string, until: string): Json => ({
    title: 'Panier du soir',
    description: 'Viennoiseries et pain du jour, a recuperer avant la fermeture.',
    establishmentId: shop.toHexString(),
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8 },
    totalQuantity: 4,
    availableFrom: from,
    availableUntil: until,
    pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 4 }],
    timezone,
  });

  describe('POST /offers', () => {
    it('refuses an unknown zone with 400 and creates nothing', async () => {
      const from = tomorrowAt(10);
      const until = tomorrowAt(12);

      const res = await send('POST', '/offers', createBody('Bad/Zone', from.wall, until.wall));

      expect(res.status).toBe(400);
      expect(await offerModel.collection.countDocuments({})).toBe(0);
    });

    it('stores a Tunisia wall-clock time as the instant it names', async () => {
      const from = tomorrowAt(10);
      const until = tomorrowAt(12);

      const res = await send('POST', '/offers', createBody('Africa/Tunis', from.wall, until.wall));

      expect(res.status).toBe(201);
      const stored = (await offerModel.collection.findOne({})) as unknown as Json;
      expect((stored['availableFrom'] as Date).toISOString()).toBe(from.instant);
      expect((stored['availableUntil'] as Date).toISOString()).toBe(until.instant);
    });

    it('stores a "right now" start as that exact instant, next to a Tunisia wall-clock end', async () => {
      const now = rightNowUntil(12);

      const res = await send('POST', '/offers', createBody('Africa/Tunis', now.from, now.until));

      expect(res.status).toBe(201);
      expect(await storedWindow()).toEqual({ from: now.from, until: now.untilInstant });
    });
  });

  describe('PATCH /offers/:id/reactivate', () => {
    async function expiredOffer(): Promise<Types.ObjectId> {
      const _id = new Types.ObjectId();
      const now = Date.now();
      await offerModel.collection.insertOne({
        _id,
        title: 'Panier du jour',
        description: 'Invendus du jour.',
        merchantId: owner,
        establishmentId: shop,
        type: 'surprise_bag',
        status: OfferStatus.EXPIRED,
        isActive: true,
        isDeleted: false,
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        totalQuantity: 5,
        soldQuantity: 3,
        reservedQuantity: 0,
        images: [],
        pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 3 }],
        availableFrom: new Date(now - 5 * HOUR_MS),
        availableUntil: new Date(now - HOUR_MS),
      } as never);
      return _id;
    }

    const reactivateBody = (timezone: string, from: string, until: string): Json => ({
      availableFrom: from,
      availableUntil: until,
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5 }],
      totalQuantity: 5,
      timezone,
    });

    it('refuses an unknown zone with 400 and leaves the offer as it was', async () => {
      const id = await expiredOffer();
      const before = await offerModel.collection.findOne({ _id: id });
      const from = tomorrowAt(10);
      const until = tomorrowAt(12);

      const res = await send(
        'PATCH',
        `/offers/${id.toHexString()}/reactivate`,
        reactivateBody('Bad/Zone', from.wall, until.wall),
      );

      expect(res.status).toBe(400);
      expect(await offerModel.collection.findOne({ _id: id })).toEqual(before);
    });

    it('stores a Tunisia wall-clock time as the instant it names', async () => {
      const id = await expiredOffer();
      const from = tomorrowAt(10);
      const until = tomorrowAt(12);

      const res = await send(
        'PATCH',
        `/offers/${id.toHexString()}/reactivate`,
        reactivateBody('Africa/Tunis', from.wall, until.wall),
      );

      expect(res.status).toBe(200);
      const stored = (await offerModel.collection.findOne({ _id: id })) as unknown as Json;
      expect(stored['status']).toBe(OfferStatus.ACTIVE);
      expect((stored['availableFrom'] as Date).toISOString()).toBe(from.instant);
      expect((stored['availableUntil'] as Date).toISOString()).toBe(until.instant);
    });

    it('stores a "right now" start as that exact instant, next to a Tunisia wall-clock end', async () => {
      const id = await expiredOffer();
      const now = rightNowUntil(12);

      const res = await send(
        'PATCH',
        `/offers/${id.toHexString()}/reactivate`,
        reactivateBody('Africa/Tunis', now.from, now.until),
      );

      expect(res.status).toBe(200);
      expect(await storedWindow()).toEqual({ from: now.from, until: now.untilInstant });
    });
  });
});
