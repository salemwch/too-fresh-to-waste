/**
 * A location manager runs the offers of the one point they are assigned to,
 * like its owner does, over HTTP against a real MongoDB
 * (`test/helpers/location-manager-points.ts`: one owner with Sousse and
 * Monastir, another owner with Nabeul).
 *
 * What was wrong:
 * - `PATCH /offers/:id/confirm-sale` and `GET /offers/pricing-suggestions`
 *   were MERCHANT (and ADMIN) only: the manager of a point got 403 on its
 *   own offers.
 * - An offer a manager created recorded the manager as `merchantId`. Orders
 *   take their merchant from the establishment, but the owner's pricing
 *   history (and the public offer page's merchant) read `merchantId`, so the
 *   owner never saw the offers their own point published. It now records the
 *   establishment's owner.
 *
 * Real: OffersController with RolesGuard, the app's validation pipe, filter
 * and envelope; OffersService and EstablishmentsService.findById on the
 * database. Stand-ins: the JWT guard (`x-test-user`), storage, cache, streaks.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/location-manager-offer-scope
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  createPointsFixture,
  accountAuthGuard,
  asAccount,
  createStaleAssignmentFixture,
  httpCall,
  scopeActors,
  seedPoints,
  seedStaleAssignments,
} from '../../../test/helpers/location-manager-points';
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
const HOUR_MS = 60 * 60 * 1000;

type Json = Record<string, unknown>;

describe('a location manager runs the offers of their own point - HTTP, real MongoDB', () => {
  let connection: Connection;
  let offerModel: Model<never>;
  let app: INestApplication;
  let base: string;

  const f = createPointsFixture();
  const actors = scopeActors(f);
  const lapsed = createStaleAssignmentFixture();

  /** Reserved, at Sousse, created by the owner. */
  const sousseReserved = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_offer_scope_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const pointState = {
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      // A paid store with no period end is stopped (storeStopCode), as the scan stops it.
      subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      type: 'bakery',
    };
    await seedPoints(connection, f, pointState);
    await seedStaleAssignments(connection, f, lapsed, pointState);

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
      .useValue(accountAuthGuard(connection))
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

  const offer = (
    _id: Types.ObjectId,
    establishmentId: Types.ObjectId,
    merchantId: Types.ObjectId,
    extra: Json = {},
  ) => ({
    _id,
    title: 'Panier du jour',
    description: 'Invendus du jour, a recuperer ce soir.',
    merchantId,
    establishmentId,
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
    availableUntil: new Date(Date.now() + 4 * HOUR_MS),
    createdAt: new Date(),
    ...extra,
  });

  beforeEach(async () => {
    await offerModel.collection.deleteMany({});
    await offerModel.collection.insertMany([
      offer(sousseReserved, f.sousse, f.owner, { reservedQuantity: 1 }),
      offer(new Types.ObjectId(), f.sousse, f.owner),
      offer(new Types.ObjectId(), f.monastir, f.owner),
      offer(new Types.ObjectId(), f.monastir, f.owner),
      offer(new Types.ObjectId(), f.monastir, f.owner),
      offer(new Types.ObjectId(), f.nabeul, f.otherOwner),
    ] as never[]);
  });

  const stored = async (id: Types.ObjectId): Promise<Json> => {
    const doc = (await offerModel.collection.findOne({ _id: id } as never)) as unknown as Json;
    return doc;
  };

  // ─── PATCH /offers/:id/confirm-sale ───────────────────────────────────────

  describe.each([
    ['the manager of Sousse', actors.ownPointManager, 200],
    ['the manager of Monastir (same owner)', actors.otherPointManager, 403],
    ['an unassigned manager', actors.unassignedManager, 403],
    ['the owner', actors.owner, 200],
    ['another merchant', actors.otherMerchant, 403],
    ['an admin', actors.admin, 200],
  ])('PATCH /offers/:id/confirm-sale on a Sousse offer, as %s', (_who, user, expected) => {
    it(
      expected === 200 ? 'moves the reserved bag to sold' : 'is refused and writes nothing',
      async () => {
        const res = await httpCall(base, 'PATCH', `/offers/${sousseReserved}/confirm-sale`, user, {
          quantity: 1,
        });

        expect(res.status).toBe(expected);
        const doc = await stored(sousseReserved);
        if (expected === 200) {
          expect({ sold: doc['soldQuantity'], reserved: doc['reservedQuantity'] }).toEqual({
            sold: 1,
            reserved: 0,
          });
        } else {
          expect({ sold: doc['soldQuantity'], reserved: doc['reservedQuantity'] }).toEqual({
            sold: 0,
            reserved: 1,
          });
        }
      },
    );
  });

  // ─── POST /offers ─────────────────────────────────────────────────────────

  const createBody = (establishmentId: Types.ObjectId): Json => ({
    title: 'Panier du soir',
    description: 'Viennoiseries et pain du jour, a recuperer avant la fermeture.',
    establishmentId: establishmentId.toString(),
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8 },
    totalQuantity: 4,
    availableFrom: new Date(Date.now() + HOUR_MS).toISOString(),
    availableUntil: new Date(Date.now() + 5 * HOUR_MS).toISOString(),
    pickupTimeSlots: [{ startTime: '17:00', endTime: '19:00', maxOrders: 4 }],
  });

  describe.each([
    ['the manager of Sousse', actors.ownPointManager, 201],
    ['the manager of Monastir (same owner)', actors.otherPointManager, 403],
    ['an unassigned manager', actors.unassignedManager, 403],
    ['the owner', actors.owner, 201],
    ['another merchant', actors.otherMerchant, 403],
    ['an admin', actors.admin, 403],
  ])('POST /offers at Sousse, as %s', (_who, user, expected) => {
    it(
      expected === 201
        ? "creates it at Sousse, owned by Sousse's owner"
        : 'is refused and creates nothing',
      async () => {
        const res = await httpCall(base, 'POST', '/offers', user, createBody(f.sousse));

        expect(res.status).toBe(expected);
        const created = (await offerModel.collection
          .find({ title: 'Panier du soir' } as never)
          .toArray()) as unknown as Json[];
        if (expected === 201) {
          expect(created).toHaveLength(1);
          expect(String(created[0]?.['establishmentId'])).toBe(f.sousse.toString());
          expect(String(created[0]?.['merchantId'])).toBe(f.owner.toString());
        } else {
          expect(created).toHaveLength(0);
        }
      },
    );
  });

  // ─── GET /offers/pricing-suggestions ──────────────────────────────────────

  describe.each([
    ["the manager of Sousse: Sousse's offers only", actors.ownPointManager, 200, 2],
    ["the manager of Monastir: Monastir's offers only", actors.otherPointManager, 200, 3],
    ['an unassigned manager: refused', actors.unassignedManager, 403, null],
    ['the owner: both of their points', actors.owner, 200, 5],
    ['another merchant: their own, none', actors.otherMerchant, 200, 0],
    ['an admin: refused', actors.admin, 403, null],
  ])('GET /offers/pricing-suggestions as %s', (_who, user, expected, offers) => {
    it('answers with the history of the points the caller works on', async () => {
      const res = await httpCall(base, 'GET', '/offers/pricing-suggestions', user);

      expect(res.status).toBe(expected);
      if (offers !== null) {
        const data = res.body['data'] as { merchantStats: { totalOffers: number } };
        expect(data.merchantStats.totalOffers).toBe(offers);
      }
    });
  });

  // ─── Pricing suggestions: the zone of the manager's own point ─────────────

  /**
   * The zone figures compare a point with other companies' points in its
   * city. A manager gets the zone of their own point, never another point's
   * (Monastir's manager never sees Sousse's zone), and the owner's other
   * points are never peers: not the ones stored under the owner, nor the
   * offers a manager created before the 2026-11 fix, stored with the
   * manager's id as `merchantId`.
   */
  describe("GET /offers/pricing-suggestions: the zone of the manager's own point", () => {
    /** Another company's bakery in each city: the peers. */
    const peerSousse = { point: new Types.ObjectId(), owner: new Types.ObjectId(), price: 5 };
    const peerMonastir = { point: new Types.ObjectId(), owner: new Types.ObjectId(), price: 9 };
    /** A second point of the owner in Sousse; its offers were stored under its manager. */
    const ownerSecondSousse = new Types.ObjectId();
    const legacyManager = new Types.ObjectId();

    beforeAll(async () => {
      const bakery = (_id: Types.ObjectId, ownerId: Types.ObjectId, city: string) => ({
        _id,
        ownerId,
        name: `Boulangerie ${city} ${_id.toString().slice(-4)}`,
        address: { street: '2 rue Test', city },
        status: EstablishmentStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        subscriptionStatus: 'paid',
        // A paid store with no period end is stopped (storeStopCode), as the scan stops it.
        subscriptionExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        type: 'bakery',
      });
      await connection
        .collection('establishments')
        .insertMany([
          bakery(peerSousse.point, peerSousse.owner, 'Sousse'),
          bakery(peerMonastir.point, peerMonastir.owner, 'Monastir'),
          bakery(ownerSecondSousse, f.owner, 'Sousse'),
        ]);
    });

    beforeEach(async () => {
      const priced = (price: number) => ({
        pricing: {
          originalPrice: 20,
          discountedPrice: price,
          discountPercentage: 50,
          currency: 'TND',
        },
      });
      await offerModel.collection.insertMany([
        offer(new Types.ObjectId(), peerSousse.point, peerSousse.owner, priced(peerSousse.price)),
        // The same peer company once more, stored under its manager: still one company.
        offer(
          new Types.ObjectId(),
          peerSousse.point,
          new Types.ObjectId(),
          priced(peerSousse.price),
        ),
        offer(
          new Types.ObjectId(),
          peerMonastir.point,
          peerMonastir.owner,
          priced(peerMonastir.price),
        ),
        // The owner's second Sousse point, under the owner and under a manager id.
        offer(new Types.ObjectId(), ownerSecondSousse, f.owner, priced(1)),
        offer(new Types.ObjectId(), ownerSecondSousse, legacyManager, priced(1)),
      ] as never[]);
    });

    const zoneOf = async (user: string) => {
      const res = await httpCall(base, 'GET', '/offers/pricing-suggestions', user);
      expect(res.status).toBe(200);
      return (res.body['data'] as { zoneStats: Json })['zoneStats'];
    };

    it("the manager of Sousse is compared with Sousse's other companies only", async () => {
      expect(await zoneOf(actors.ownPointManager)).toMatchObject({
        avgDiscountedPrice: peerSousse.price,
        totalMerchants: 1,
      });
    });

    it("the manager of Monastir gets Monastir's zone, never Sousse's", async () => {
      expect(await zoneOf(actors.otherPointManager)).toMatchObject({
        avgDiscountedPrice: peerMonastir.price,
        totalMerchants: 1,
      });
    });

    it("the owner's history leaves out the offers stored under a manager id at another point", async () => {
      const res = await httpCall(
        base,
        'GET',
        '/offers/pricing-suggestions',
        actors.ownPointManager,
      );

      // Sousse's own two offers, not the second Sousse point's.
      expect((res.body['data'] as { merchantStats: Json })['merchantStats']).toMatchObject({
        totalOffers: 2,
      });
    });
  });

  // ─── An assignment that no longer holds ───────────────────────────────────

  /**
   * Resolved from the user row on every request (`accountAuthGuard`, the
   * JwtStrategy path): the manager of a closed point, or of one moved to
   * another company, has no point any more; a paused point is still theirs.
   */
  describe('a manager whose assignment no longer holds', () => {
    it.each([
      ['a closed point', lapsed.closedPointManager],
      ['a point moved to another company (Nabeul)', lapsed.movedPointManager],
    ])('the manager of %s is refused its pricing history', async (_label, manager) => {
      const res = await httpCall(base, 'GET', '/offers/pricing-suggestions', asAccount(manager));

      expect(res.status).toBe(403);
      expect(res.text).not.toContain('merchantStats');
    });

    it('the manager of a moved point cannot publish there', async () => {
      const res = await httpCall(
        base,
        'POST',
        '/offers',
        asAccount(lapsed.movedPointManager),
        createBody(f.nabeul),
      );

      expect(res.status).toBe(403);
      const created = await offerModel.collection.countDocuments({
        title: 'Panier du soir',
      } as never);
      expect(created).toBe(0);
    });

    it('the manager of a paused point still reads its pricing history', async () => {
      const res = await httpCall(
        base,
        'GET',
        '/offers/pricing-suggestions',
        asAccount(lapsed.pausedPointManager),
      );

      expect(res.status).toBe(200);
      const data = res.body['data'] as { merchantStats: { totalOffers: number } };
      expect(data.merchantStats.totalOffers).toBe(0);
    });
  });
});
