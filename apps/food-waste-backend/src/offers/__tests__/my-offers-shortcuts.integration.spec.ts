/**
 * `GET /offers/my-offers/shortcuts`: the merchant's usual offers and the
 * offers that ran on the previous Tunisia day, over real HTTP against a real
 * MongoDB. Plan: `.claude/work/merchant-offer-shortcuts.md`, PR B.
 *
 * Each test builds its own merchant and shop (`world`), so one test's offers
 * never reach another's lists. Days are counted from the real clock in
 * Tunisia time (Luxon), as the route counts them.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/my-offers-shortcuts
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';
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

interface Shortcuts {
  usual: Json[];
  yesterday: Json[];
  truncated: boolean;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const PATH = '/offers/my-offers/shortcuts';

describe('GET /offers/my-offers/shortcuts (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<unknown>;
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

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `my_offers_shortcuts_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<unknown>;

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      connection,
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
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  /** Today's midnight in Tunisia, as the route counts it. */
  const todayStart = (): number =>
    DateTime.now().setZone(BUSINESS_TIMEZONE).startOf('day').toMillis();
  const yesterdayStart = (): number => todayStart() - DAY_MS;

  /** A merchant who owns one shop (more with `addShop`), and offers in it. */
  async function world(shopName = 'Boulangerie du Lac') {
    const owner = new Types.ObjectId();
    const firstShop = await shopOf(owner, shopName);
    const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };

    /**
     * An offer whose hour-long window ended three days ago (or at
     * `availableUntil`), reused once, with no reservation: a usual offer
     * unless `extra` says otherwise. Three days ago never touches yesterday.
     */
    const offer = async (extra: Json = {}, shop = firstShop): Promise<Types.ObjectId> => {
      const _id = (extra['_id'] as Types.ObjectId | undefined) ?? new Types.ObjectId();
      const now = Date.now();
      const until = (extra['availableUntil'] as Date | undefined) ?? new Date(now - 3 * DAY_MS);
      await offerModel.collection.insertOne({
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
        soldQuantity: 2,
        reservedQuantity: 0,
        images: ['https://img.test/first.jpg', 'https://img.test/second.jpg'],
        pickupTimeSlots: [{ startTime: '18:00', endTime: '19:00', maxOrders: 5, currentOrders: 2 }],
        availableFrom: new Date(until.getTime() - HOUR_MS),
        availableUntil: until,
        comeback: { seq: 1, at: new Date(now - DAY_MS), reason: 'time' },
        ...extra,
        _id,
      } as never);
      return _id;
    };

    /** An offer whose window ran from `from` to `until` (ms instants), ended, never reused. */
    const ran = async (
      from: number,
      until: number,
      extra: Json = {},
      shop = firstShop,
    ): Promise<Types.ObjectId> => {
      const id = await offer(
        {
          availableFrom: new Date(from),
          availableUntil: new Date(until),
          comeback: null,
          ...extra,
        },
        shop,
      );
      return id;
    };

    return { owner, OWNER, shop: firstShop, offer, ran };
  }

  async function shopOf(owner: Types.ObjectId, name: string): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      ownerId: owner,
      name,
      type: 'bakery',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    } as never);
    return _id;
  }

  async function shortcuts(who: Caller, query = ''): Promise<Shortcuts> {
    caller = who;
    const path = `${PATH}${query ? `?${query}` : ''}`;
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    await assertFetchContract('GET', path, res);
    const json = (await res.json()) as Json;
    return json['data'] as Shortcuts;
  }

  /** Two ids, the lower first. */
  const idPair = (): [Types.ObjectId, Types.ObjectId] => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    return a.toHexString() < b.toHexString() ? [a, b] : [b, a];
  };
  const idsOf = (rows: Json[]): string[] => rows.map(row => String(row['id']));
  const hex = (...list: Types.ObjectId[]): string[] => list.map(id => id.toHexString());
  const sortedHex = (...list: Types.ObjectId[]): string[] => hex(...list).sort();

  describe('usual offers', () => {
    it('ranks by comebacks, then the latest window end, then _id; never one with no comeback', async () => {
      const w = await world();
      const now = Date.now();
      const [low, high] = idPair();
      const twice = await w.offer({
        comeback: { seq: 2, at: new Date(now), reason: 'time' },
        availableUntil: new Date(now - 5 * DAY_MS),
      });
      const tieHigh = await w.offer({ _id: high, availableUntil: new Date(now - DAY_MS) });
      const tieLow = await w.offer({ _id: low, availableUntil: new Date(now - DAY_MS) });
      const older = await w.offer({ availableUntil: new Date(now - 3 * DAY_MS) });
      await w.offer({ comeback: null, availableUntil: new Date(now - HOUR_MS) });
      await w.offer({
        comeback: { seq: 0, at: new Date(now), reason: 'time' },
        availableUntil: new Date(now - HOUR_MS),
      });

      const { usual } = await shortcuts(w.OWNER);

      expect(idsOf(usual)).toEqual(hex(twice, tieHigh, tieLow, older));
      expect(usual.map(row => row['comebackCount'])).toEqual([2, 1, 1, 1]);
    });

    it('shows at most 4, the most reused first', async () => {
      const w = await world();
      const now = Date.now();
      const bySeq: Types.ObjectId[] = [];
      for (const seq of [5, 4, 3, 2, 1]) {
        bySeq.push(await w.offer({ comeback: { seq, at: new Date(now), reason: 'stock' } }));
      }

      const { usual } = await shortcuts(w.OWNER);

      expect(idsOf(usual)).toEqual(hex(...bySeq.slice(0, 4)));
    });

    it('keeps an offer whose window ended just inside 30 days, not one just outside', async () => {
      const w = await world();
      const now = Date.now();
      const inside = await w.offer({
        availableUntil: new Date(now - 30 * DAY_MS + 10 * MINUTE_MS),
      });
      await w.offer({ availableUntil: new Date(now - 30 * DAY_MS - 10 * MINUTE_MS) });

      const { usual } = await shortcuts(w.OWNER);

      expect(idsOf(usual)).toEqual(hex(inside));
    });

    it('takes expired, sold-out and active-past-its-window offers, nothing else', async () => {
      const w = await world();
      const now = Date.now();
      const expired = await w.offer({ status: OfferStatus.EXPIRED });
      const soldOut = await w.offer({ status: OfferStatus.SOLD_OUT });
      const activePast = await w.offer({ status: OfferStatus.ACTIVE });
      await w.offer({ status: OfferStatus.ACTIVE, availableUntil: new Date(now + HOUR_MS) });
      await w.offer({ status: OfferStatus.CANCELLED });
      await w.offer({ status: OfferStatus.DRAFT });
      await w.offer({ status: OfferStatus.SUSPENDED });
      await w.offer({ status: OfferStatus.EXPIRED, isDeleted: true });

      const { usual } = await shortcuts(w.OWNER);

      expect([...idsOf(usual)].sort()).toEqual(sortedHex(expired, soldOut, activePast));
    });

    it('leaves out an offer a customer still holds a reservation on', async () => {
      const w = await world();
      await w.offer({ reservedQuantity: 1, comeback: { seq: 9, at: new Date(), reason: 'time' } });
      const free = await w.offer();

      const { usual } = await shortcuts(w.OWNER);

      expect(idsOf(usual)).toEqual(hex(free));
    });
  });

  describe('repeat yesterday', () => {
    it('lists the windows that overlapped the previous Tunisia day, earliest first', async () => {
      const w = await world();
      const day = yesterdayStart();
      const today = todayStart();
      const endsAt2359 = await w.ran(day + 22 * HOUR_MS, today - MINUTE_MS);
      const crossesMidnight = await w.ran(day + 22 * HOUR_MS + MINUTE_MS, today + 2 * HOUR_MS);
      const morning = await w.ran(day + 8 * HOUR_MS, day + 10 * HOUR_MS);
      const startedTheDayBefore = await w.ran(day - 2 * HOUR_MS, day + MINUTE_MS);
      await w.ran(today, today + HOUR_MS); // starts 00:00 today
      await w.ran(day - 3 * HOUR_MS, day); // ends 00:00 yesterday
      await w.ran(day - 2 * DAY_MS, day - DAY_MS); // the day before

      const { yesterday, truncated } = await shortcuts(w.OWNER);

      expect(idsOf(yesterday)).toEqual(
        hex(startedTheDayBefore, morning, endsAt2359, crossesMidnight),
      );
      expect(truncated).toBe(false);
    });

    it('breaks a tie on the start by _id', async () => {
      const w = await world();
      const day = yesterdayStart();
      const [low, high] = idPair();
      await w.ran(day + HOUR_MS, day + 2 * HOUR_MS, { _id: high });
      await w.ran(day + HOUR_MS, day + 2 * HOUR_MS, { _id: low });

      const { yesterday } = await shortcuts(w.OWNER);

      expect(idsOf(yesterday)).toEqual(hex(low, high));
    });

    it('keeps cancelled offers, never drafts, suspended or deleted ones', async () => {
      const w = await world();
      const day = yesterdayStart();
      const window = [day + 9 * HOUR_MS, day + 11 * HOUR_MS] as const;
      const cancelled = await w.ran(...window, { status: OfferStatus.CANCELLED });
      const soldOut = await w.ran(...window, { status: OfferStatus.SOLD_OUT });
      await w.ran(...window, { status: OfferStatus.DRAFT });
      await w.ran(...window, { status: OfferStatus.SUSPENDED });
      await w.ran(...window, { isDeleted: true });

      const { yesterday } = await shortcuts(w.OWNER);

      expect([...idsOf(yesterday)].sort()).toEqual(sortedHex(cancelled, soldOut));
    });

    it('returns 50 and says nothing was cut at 50; returns 50 and says so at 51', async () => {
      const w = await world();
      const day = yesterdayStart();
      const ids: Types.ObjectId[] = [];
      for (let i = 0; i < 50; i += 1) {
        ids.push(await w.ran(day + i * MINUTE_MS, day + 12 * HOUR_MS));
      }

      const atCap = await shortcuts(w.OWNER);
      expect(idsOf(atCap.yesterday)).toEqual(hex(...ids));
      expect(atCap.truncated).toBe(false);

      await w.ran(day + 60 * MINUTE_MS, day + 12 * HOUR_MS);
      const overCap = await shortcuts(w.OWNER);
      expect(idsOf(overCap.yesterday)).toEqual(hex(...ids));
      expect(overCap.truncated).toBe(true);
    });

    it('says whether each row can be repeated now: ended, on sale, being collected', async () => {
      const w = await world();
      const day = yesterdayStart();
      const now = Date.now();
      const ended = await w.ran(day + HOUR_MS, day + 3 * HOUR_MS);
      const onSale = await w.ran(day + 2 * HOUR_MS, now + 3 * HOUR_MS, {
        status: OfferStatus.ACTIVE,
      });
      const collecting = await w.ran(day + 3 * HOUR_MS, day + 5 * HOUR_MS, {
        reservedQuantity: 1,
      });
      const activePast = await w.ran(day + 4 * HOUR_MS, day + 6 * HOUR_MS, {
        status: OfferStatus.ACTIVE,
      });

      const { yesterday } = await shortcuts(w.OWNER);

      const byId = Object.fromEntries(yesterday.map(row => [row['id'], row['repeatable']]));
      expect(byId).toEqual({
        [ended.toHexString()]: 'yes',
        [onSale.toHexString()]: 'on_sale',
        [collecting.toHexString()]: 'collecting',
        [activePast.toHexString()]: 'yes',
      });
    });

    it('sends the card the Repeat modal needs, with the first image and the shop name', async () => {
      const w = await world('Patisserie Carthage');
      const day = yesterdayStart();
      const id = await w.ran(day + HOUR_MS, day + 3 * HOUR_MS, {
        comeback: { seq: 3, at: new Date(day), reason: 'stock' },
      });

      const { yesterday } = await shortcuts(w.OWNER);

      expect(yesterday).toEqual([
        {
          id: id.toHexString(),
          title: 'Panier du jour',
          type: 'surprise_bag',
          image: 'https://img.test/first.jpg',
          pricing: {
            originalPrice: 20,
            discountedPrice: 8,
            discountPercentage: 60,
            currency: 'TND',
          },
          totalQuantity: 5,
          availableFrom: new Date(day + HOUR_MS).toISOString(),
          availableUntil: new Date(day + 3 * HOUR_MS).toISOString(),
          pickupTimeSlots: [{ startTime: '18:00', endTime: '19:00' }],
          status: OfferStatus.EXPIRED,
          comebackCount: 3,
          establishment: { id: w.shop.toHexString(), name: 'Patisserie Carthage' },
          repeatable: 'yes',
        },
      ]);
    });

    it('omits the image of an offer that has none', async () => {
      const w = await world();
      const day = yesterdayStart();
      await w.ran(day + HOUR_MS, day + 3 * HOUR_MS, { images: [] });

      const { yesterday } = await shortcuts(w.OWNER);

      expect(yesterday[0]).not.toHaveProperty('image');
    });
  });

  describe('offers a daily Surprise Bag made', () => {
    it('are in neither list: their bag puts each day on sale from its schedule', async () => {
      const w = await world();
      const day = yesterdayStart();
      const fromBag = (): Json => ({
        listingId: new Types.ObjectId(),
        availabilityDate: DateTime.fromMillis(day, { zone: BUSINESS_TIMEZONE }).toISODate(),
      });
      await w.offer({ ...fromBag(), comeback: { seq: 9, at: new Date(), reason: 'time' } });
      await w.ran(day + HOUR_MS, day + 3 * HOUR_MS, fromBag());
      const usual = await w.offer();
      const ran = await w.ran(day + HOUR_MS, day + 3 * HOUR_MS);

      const got = await shortcuts(w.OWNER);

      expect(idsOf(got.usual)).toEqual(hex(usual));
      expect(idsOf(got.yesterday)).toEqual(hex(ran));
      expect(got.truncated).toBe(false);
    });

    it('an offer stored with no bag (null) is listed like any other', async () => {
      const w = await world();
      const day = yesterdayStart();
      const usual = await w.offer({ listingId: null });
      const ran = await w.ran(day + HOUR_MS, day + 3 * HOUR_MS, { listingId: null });

      const got = await shortcuts(w.OWNER);

      expect(idsOf(got.usual)).toEqual(hex(usual));
      expect(idsOf(got.yesterday)).toEqual(hex(ran));
    });
  });

  describe('scope: only the shops the caller works on', () => {
    async function twoShops() {
      const w = await world('Shop A');
      const shopC = await shopOf(w.owner, 'Shop C');
      const day = yesterdayStart();
      const inA = await w.offer();
      const inC = await w.offer({}, shopC);
      const ranA = await w.ran(day + HOUR_MS, day + 2 * HOUR_MS);
      const ranC = await w.ran(day + HOUR_MS, day + 2 * HOUR_MS, {}, shopC);
      const stranger = await world('Shop B');
      await stranger.offer();
      await stranger.ran(day + HOUR_MS, day + 2 * HOUR_MS);
      return { w, shopC, inA, inC, ranA, ranC, stranger };
    }

    it('the owner of two shops gets both, each card naming its shop', async () => {
      const s = await twoShops();

      const { usual, yesterday } = await shortcuts(s.w.OWNER);

      expect([...idsOf(usual)].sort()).toEqual(sortedHex(s.inA, s.inC));
      expect([...idsOf(yesterday)].sort()).toEqual(sortedHex(s.ranA, s.ranC));
      const names = Object.fromEntries(
        usual.map(row => [row['id'], (row['establishment'] as Json)['name']]),
      );
      expect(names).toEqual({
        [s.inA.toHexString()]: 'Shop A',
        [s.inC.toHexString()]: 'Shop C',
      });
    });

    it('naming one of their shops narrows both lists to it', async () => {
      const s = await twoShops();

      const { usual, yesterday } = await shortcuts(
        s.w.OWNER,
        `establishmentId=${s.shopC.toHexString()}`,
      );

      expect(idsOf(usual)).toEqual(hex(s.inC));
      expect(idsOf(yesterday)).toEqual(hex(s.ranC));
    });

    it('another merchant never gets these offers, even naming the shop', async () => {
      const s = await twoShops();

      const own = await shortcuts(s.stranger.OWNER);
      expect(own.usual).toHaveLength(1);
      expect(own.yesterday).toHaveLength(1);
      expect([...idsOf(own.usual), ...idsOf(own.yesterday)]).not.toEqual(
        expect.arrayContaining(hex(s.inA, s.inC, s.ranA, s.ranC)),
      );

      const named = await shortcuts(s.stranger.OWNER, `establishmentId=${s.w.shop.toHexString()}`);
      expect(named).toEqual({ usual: [], yesterday: [], truncated: false });
    });

    it('a location manager gets the assigned shop, with or without naming it', async () => {
      const s = await twoShops();
      const manager: Caller = {
        userId: new Types.ObjectId().toHexString(),
        role: UserRole.LOCATION_MANAGER,
        assignedEstablishmentId: s.w.shop.toHexString(),
      };

      for (const query of ['', `establishmentId=${s.w.shop.toHexString()}`]) {
        const { usual, yesterday } = await shortcuts(manager, query);
        expect(idsOf(usual)).toEqual(hex(s.inA));
        expect(idsOf(yesterday)).toEqual(hex(s.ranA));
      }
    });

    it('a location manager naming another shop gets nothing', async () => {
      const s = await twoShops();
      const manager: Caller = {
        userId: new Types.ObjectId().toHexString(),
        role: UserRole.LOCATION_MANAGER,
        assignedEstablishmentId: s.w.shop.toHexString(),
      };

      for (const shop of [s.shopC, s.stranger.shop]) {
        const got = await shortcuts(manager, `establishmentId=${shop.toHexString()}`);
        expect(got).toEqual({ usual: [], yesterday: [], truncated: false });
      }
    });

    it('a location manager with no shop and a merchant with none get nothing', async () => {
      const none = { usual: [], yesterday: [], truncated: false };
      expect(
        await shortcuts({
          userId: new Types.ObjectId().toHexString(),
          role: UserRole.LOCATION_MANAGER,
        }),
      ).toEqual(none);
      expect(
        await shortcuts({ userId: new Types.ObjectId().toHexString(), role: UserRole.MERCHANT }),
      ).toEqual(none);
    });
  });

  describe('the route', () => {
    it('answers 200, not INVALID_ID: it is not GET /offers/:id', async () => {
      const w = await world();
      caller = w.OWNER;
      const res = await fetch(`${base}${PATH}`);
      const json = (await res.json()) as Json;
      expect(res.status).toBe(200);
      expect(JSON.stringify(json)).not.toContain('INVALID_ID');
    });

    it.each([
      ['an unknown parameter', 'limit=5'],
      ['another unknown parameter', 'merchantId=abc'],
    ])('refuses %s (400)', async (_name, query) => {
      const w = await world();
      caller = w.OWNER;
      const res = await fetch(`${base}${PATH}?${query}`);
      expect(res.status).toBe(400);
    });

    it('a malformed shop id is INVALID_ID', async () => {
      const w = await world();
      caller = w.OWNER;
      const res = await fetch(`${base}${PATH}?establishmentId=nope`);
      const json = (await res.json()) as Json;
      expect(res.status).toBe(400);
      expect(JSON.stringify(json)).toContain('INVALID_ID');
    });

    it.each([UserRole.CONSUMER, UserRole.ADMIN])('refuses a %s (403)', async role => {
      caller = { userId: new Types.ObjectId().toHexString(), role };
      const res = await fetch(`${base}${PATH}`);
      expect(res.status).toBe(403);
    });
  });
});
