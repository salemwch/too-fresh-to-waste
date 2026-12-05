/**
 * Daily bag suggestions (`GET /establishments/:id/bag-listings/suggestions`,
 * `POST /establishments/:id/bag-listings/suggestions/dismiss`) over real HTTP
 * against a real MongoDB replica set, through the real `RolesGuard`,
 * exception filter and validation pipe. Every 2xx body is held to
 * `packages/shared/openapi.json`. Only `Date` is frozen, at 15:00 on a Tunis
 * day; the driver's timers run.
 *
 * Less-work idea 3 (owner answers 2026-12-04): the same offer made by hand
 * on at least 3 consecutive Tunis days, the last today or yesterday, and no
 * active bag of the same name, is suggested as a daily bag, prefilled. "Not
 * now" holds on every device for 14 days.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/bag-suggestions
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FeatureFlag } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { BagListingsService } from '../bag-listings.service';
import { BagSuggestionsController } from '../bag-suggestions.controller';
import { BagSuggestionsService } from '../bag-suggestions.service';
import {
  BagListing,
  BagListingSchema,
  type BagListingDocument,
} from '../schemas/bag-listing.schema';
import {
  BagSuggestionDismissal,
  BagSuggestionDismissalSchema,
  type BagSuggestionDismissalDocument,
} from '../schemas/bag-suggestion-dismissal.schema';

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
  data: unknown;
}

/** Wednesday in Tunis: today in every test. */
const TODAY = '2026-12-02';

/** `n` days before `TODAY`, as a Tunis date. */
const daysAgo = (n: number): string =>
  DateTime.fromISO(TODAY, { zone: 'Africa/Tunis' }).minus({ days: n }).toFormat('yyyy-MM-dd');

const tunis = (hhmm: string, date = TODAY): Date =>
  DateTime.fromISO(`${date}T${hhmm}`, { zone: 'Africa/Tunis' }).toJSDate();

/** Only Date moves: the driver's timers must keep running. */
const clockAt = (hhmm: string, date = TODAY): void => {
  jest.useFakeTimers({
    now: tunis(hhmm, date),
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
};

const PATH = (id: Types.ObjectId): string =>
  `/establishments/${id.toHexString()}/bag-listings/suggestions`;

describe('Daily bag suggestions (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let listingModel: Model<BagListingDocument>;
  let dismissalModel: Model<BagSuggestionDismissalDocument>;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let flags: Record<string, string> = {};

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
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
  const MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), shop);
  const OTHER_OWNER = as(UserRole.MERCHANT, otherMerchant);

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `bag_suggestions_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      // Unbuffered: the tests move `Date` (see daily-bags.integration.spec.ts).
      bufferCommands: false,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    listingModel = connection.model(
      BagListing.name,
      BagListingSchema,
    ) as unknown as Model<BagListingDocument>;
    dismissalModel = connection.model(
      BagSuggestionDismissal.name,
      BagSuggestionDismissalSchema,
    ) as unknown as Model<BagSuggestionDismissalDocument>;
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dismissalModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel, logger: noop() });

    const listings = Object.create(BagListingsService.prototype) as BagListingsService;
    Object.assign(listings, {
      bagListingModel: listingModel,
      establishmentsService,
      configService: { get: (key: string, fallback?: unknown) => flags[key] ?? fallback },
    });

    const suggestions = Object.create(BagSuggestionsService.prototype) as BagSuggestionsService;
    Object.assign(suggestions, { offerModel, dismissalModel, listings });

    const moduleRef = await Test.createTestingModule({
      controllers: [BagSuggestionsController],
      providers: [{ provide: BagSuggestionsService, useValue: suggestions }],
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
    jest.useRealTimers();
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const tradingShop = (_id: Types.ObjectId, ownerId: Types.ObjectId): Json => ({
    _id,
    ownerId,
    name: `Shop ${_id.toHexString().slice(-4)}`,
    type: 'bakery',
    phoneNumber: '+21671000000',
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
  });

  beforeEach(async () => {
    jest.useRealTimers();
    flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'true' };
    for (const m of [offerModel, establishmentModel, listingModel, dismissalModel]) {
      await (m as unknown as Model<never>).collection.deleteMany({});
    }
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(otherShop, otherMerchant),
    ] as never[]);
    clockAt('15:00');
  });

  /** A Surprise Bag offer made by hand and put on sale on `date`, pickup 19:00-21:00. */
  async function handOffer(date: string, extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const doc: Json = {
      _id,
      title: 'Panier viennoiseries',
      description: 'Croissants et pains au chocolat du jour, invendus du matin.',
      establishmentId: shop,
      merchantId: owner,
      type: 'surprise_bag',
      status: 'expired',
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 6,
      reservedQuantity: 0,
      soldQuantity: 6,
      images: [],
      categories: ['bakery'],
      items: [{ id: 'bakery' }, { id: 'other', name: 'Croissants' }],
      availableFrom: tunis('17:00', date),
      availableUntil: tunis('21:00', date),
      pickupTimeSlots: [
        { startTime: '19:00', endTime: '20:00', currentOrders: 0 },
        { startTime: '20:00', endTime: '21:00', currentOrders: 0 },
      ],
      publishedAt: tunis('17:00', date),
      isActive: true,
      isDeleted: false,
      createdAt: tunis('16:00', date),
      updatedAt: tunis('16:00', date),
      ...extra,
    };
    await offerModel.collection.insertOne(
      Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined)) as never,
    );
    return _id;
  }

  async function call(who: Caller, method: 'GET' | 'POST', path: string, body?: Json) {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.ok) {
      await assertFetchContract(method, path, res);
    }
    const json = (await res.json().catch(() => ({}))) as Json;
    const reply: Reply = { status: res.status, code: json['code'], data: json['data'] };
    return reply;
  }

  const suggested = async (who: Caller = OWNER, id = shop): Promise<Json[]> => {
    const r = await call(who, 'GET', PATH(id));
    expect(r.status).toBe(200);
    return r.data as Json[];
  };
  const dismiss = async (key: unknown, who: Caller = OWNER): Promise<Reply> => {
    const r = await call(who, 'POST', `${PATH(shop)}/dismiss`, { key });
    return r;
  };

  it('2 days in a row suggest nothing', async () => {
    await handOffer(daysAgo(1));
    await handOffer(daysAgo(0));

    expect(await suggested()).toEqual([]);
  });

  it('3 days in a row suggest one daily bag, prefilled from the latest offer', async () => {
    await handOffer(daysAgo(2));
    await handOffer(daysAgo(1));
    const latest = await handOffer(daysAgo(0), { totalQuantity: 9 });

    const [suggestion, ...more] = await suggested();

    expect(more).toEqual([]);
    expect(suggestion).toEqual({
      key: expect.stringMatching(/^[0-9a-f]{24}$/),
      days: [daysAgo(2), daysAgo(1), daysAgo(0)],
      offerId: latest.toHexString(),
      items: [{ id: 'bakery' }, { id: 'other', name: 'Croissants' }],
      listing: {
        name: 'Panier viennoiseries',
        description: 'Croissants et pains au chocolat du jour, invendus du matin.',
        categories: ['bakery'],
        pricing: { originalPrice: 20, discountedPrice: 8 },
        pickupWindow: { start: '19:00', end: '21:00' },
        quantity: 9,
      },
    });
  });

  it('a location manager of the shop sees the same suggestion', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }

    expect(await suggested(MANAGER)).toHaveLength(1);
  });

  it('a run ending yesterday still counts; one ending the day before does not', async () => {
    for (const n of [3, 2, 1]) {
      await handOffer(daysAgo(n));
    }
    expect(await suggested()).toHaveLength(1);

    await offerModel.collection.deleteMany({});
    for (const n of [4, 3, 2]) {
      await handOffer(daysAgo(n));
    }
    expect(await suggested()).toEqual([]);
  });

  it('a day missing breaks the run', async () => {
    for (const n of [3, 1, 0]) {
      await handOffer(daysAgo(n));
    }

    expect(await suggested()).toEqual([]);
  });

  it('the same offer reads its title whatever the case and spacing, and its items in any order', async () => {
    await handOffer(daysAgo(2), { title: '  panier   VIENNOISERIES ' });
    await handOffer(daysAgo(1), {
      items: [{ id: 'other', name: ' croissants' }, { id: 'bakery' }],
    });
    await handOffer(daysAgo(0));

    const [suggestion] = await suggested();
    expect(suggestion?.['days']).toEqual([daysAgo(2), daysAgo(1), daysAgo(0)]);
  });

  it.each<[string, Json]>([
    ['another title', { title: 'Panier sale du soir' }],
    ['other items', { items: [{ id: 'bakery' }] }],
    ['a bag listing’s own offer', { listingId: new Types.ObjectId() }],
    ['a draft never put on sale', { status: 'draft', publishedAt: undefined }],
    ['a deleted offer', { isDeleted: true }],
    ['an offer that is not a Surprise Bag', { type: 'specific_items' }],
  ])('a middle day made of %s is not the same offer', async (_what, middle) => {
    await handOffer(daysAgo(2));
    await handOffer(daysAgo(1), middle);
    await handOffer(daysAgo(0));

    expect(await suggested()).toEqual([]);
  });

  it('an active bag of the same name covers it; a bag still to set up does not', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }
    await listingModel.collection.insertOne({
      establishmentId: shop,
      name: 'Panier Viennoiseries',
      categories: [],
      status: 'setup_needed',
      isDefault: false,
      autoPublish: false,
      revision: 0,
    } as never);
    expect(await suggested()).toHaveLength(1);

    await listingModel.collection.updateOne(
      { establishmentId: shop },
      { $set: { status: 'active' } },
    );
    expect(await suggested()).toEqual([]);
  });

  it('another shop’s offers are never this shop’s suggestion, and its staff cannot read this one', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n), { establishmentId: otherShop, merchantId: otherMerchant });
    }

    expect(await suggested()).toEqual([]);
    expect(await suggested(OTHER_OWNER, otherShop)).toHaveLength(1);
    const stranger = await call(OTHER_OWNER, 'GET', PATH(shop));
    expect(stranger.status).toBe(403);
    expect(stranger.code).toBe('ESTABLISHMENT_NOT_YOURS');
  });

  it('reading writes nothing', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }
    await suggested();

    expect(await dismissalModel.countDocuments({})).toBe(0);
    expect(await listingModel.countDocuments({})).toBe(0);
  });

  it('"Not now" hides it for this shop on every device for 14 days, then it comes back', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }
    const [suggestion] = await suggested();
    const key = suggestion?.['key'];

    const answer = await dismiss(key);
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual([]);
    expect(await suggested(MANAGER)).toEqual([]);

    const stored = await dismissalModel.findOne({ establishmentId: shop, key }).lean().exec();
    expect(stored?.until.getTime()).toBe(tunis('15:00').getTime() + 14 * 24 * 60 * 60 * 1000);

    // A second "Not now" (another device) keeps one record.
    expect((await dismiss(key)).status).toBe(200);
    expect(await dismissalModel.countDocuments({})).toBe(1);

    await dismissalModel.updateOne({ key }, { $set: { until: tunis('14:59') } });
    expect(await suggested()).toHaveLength(1);
  });

  it('"Not now" on one suggestion answers the others, most recent first', async () => {
    for (const n of [3, 2, 1]) {
      await handOffer(daysAgo(n), { title: 'Panier du matin' });
    }
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }
    const all = await suggested();
    expect(all.map(suggestion => (suggestion['listing'] as Json)['name'])).toEqual([
      'Panier viennoiseries',
      'Panier du matin',
    ]);

    const answer = await dismiss(all[0]?.['key']);

    expect(answer.status).toBe(200);
    expect(answer.data).toEqual([all[1]]);
    expect(await suggested()).toEqual([all[1]]);
  });

  it('a dismissal holds only for its own shop', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
      await handOffer(daysAgo(n), { establishmentId: otherShop, merchantId: otherMerchant });
    }
    const [mine] = await suggested();
    expect((await dismiss(mine?.['key'])).status).toBe(200);

    expect(await suggested()).toEqual([]);
    expect(await suggested(OTHER_OWNER, otherShop)).toHaveLength(1);
  });

  it('dismissing a key that is not suggested stores nothing', async () => {
    const answer = await dismiss('0123456789abcdef01234567');

    expect(answer.status).toBe(200);
    expect(await dismissalModel.countDocuments({})).toBe(0);
  });

  it('dismissing a key that is not suggested, while one is, stores nothing and keeps it', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }
    const shown = await suggested();

    const answer = await dismiss('0123456789abcdef01234567');

    expect(answer.status).toBe(200);
    expect(answer.data).toEqual(shown);
    expect(await dismissalModel.countDocuments({})).toBe(0);
  });

  it.each<[string, unknown]>([
    ['missing', undefined],
    ['not a key', 'Panier viennoiseries'],
    ['not text', 42],
  ])('a key %s is refused with 400', async (_what, key) => {
    const answer = await dismiss(key);

    expect(answer.status).toBe(400);
    expect(await dismissalModel.countDocuments({})).toBe(0);
  });

  it('another merchant cannot dismiss this shop’s suggestion', async () => {
    for (const n of [2, 1, 0]) {
      await handOffer(daysAgo(n));
    }
    const [suggestion] = await suggested();

    const answer = await dismiss(suggestion?.['key'], OTHER_OWNER);
    expect(answer.status).toBe(403);
    expect(await dismissalModel.countDocuments({})).toBe(0);
  });

  it.each<[string, Caller, string]>([
    ['an administrator', as(UserRole.ADMIN), 'FORBIDDEN'],
    ['a customer', as(UserRole.CONSUMER), 'FORBIDDEN'],
  ])('%s is refused', async (_who, who, code) => {
    const answer = await call(who, 'GET', PATH(shop));

    expect(answer.status).toBe(403);
    expect(answer.code).toBe(code);
  });

  it('nothing while the feature is off', async () => {
    flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'false' };

    const answer = await call(OWNER, 'GET', PATH(shop));
    expect(answer.status).toBe(403);
    expect(answer.code).toBe('DAILY_BAGS_UNAVAILABLE');
  });
});
