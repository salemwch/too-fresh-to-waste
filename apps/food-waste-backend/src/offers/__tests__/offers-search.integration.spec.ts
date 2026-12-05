/**
 * The Home screen's search box, against a real MongoDB.
 *
 * The mobile Home screen sends what the user types as `search` to GET /offers
 * (`useHomeFilters` -> `useHomeOffers` -> `OffersService.findAll`). That used
 * MongoDB `$text`, which matches whole stemmed words only: "msa" found
 * nothing, "msaken" missed "M'saken". And `$text` is only legal in a
 * pipeline's first `$match`, so in the branch the Home screen takes when it
 * knows the user's location (filters inside a `$lookup`) it could not run at
 * all (2026-10-18).
 *
 * Real: MongoDB, both schemas and their indexes, the three query branches of
 * `findAll` (plain, establishment filter, location). Replaced: the cache, the
 * DTO mapper and favourites, none of which decide what matches.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { SearchOffersDto } from '../DTO/search-offers.dto';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus, type OfferDocument } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();

const HOUR_MS = 60 * 60 * 1000;
const SOUSSE = { latitude: 35.8256, longitude: 10.6084 };
const MSAKEN = { latitude: 35.7292, longitude: 10.5806 };

describe('Offer search from the Home screen (real MongoDB)', () => {
  let connection: Connection;
  let offers: Model<OfferDocument>;
  let establishments: Model<EstablishmentDocument>;
  let service: OffersService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offers_search_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offers = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishments = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    // The location branch's $geoNear needs the establishments' 2dsphere index.
    await Promise.all([offers.syncIndexes(), establishments.syncIndexes()]);

    service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel: offers,
      cacheService: {
        getOrSetInNamespace: async (
          _namespace: string,
          _key: string,
          load: () => Promise<unknown>,
        ) => {
          const value = await load();
          return value;
        },
        invalidateNamespace: jest.fn(),
      },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
      // findAll awaits the mapper; a plain return is awaited just the same.
      mapOffersToDto: jest.fn((docs: unknown[]) => docs),
      getUserFavoriteOfferIds: jest.fn().mockResolvedValue([]),
    });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await Promise.all([offers.collection.deleteMany({}), establishments.collection.deleteMany({})]);
  });

  async function shop(name: string, at: { latitude: number; longitude: number }) {
    const id = new Types.ObjectId();
    await establishments.collection.insertOne({
      _id: id,
      name,
      ownerId: new Types.ObjectId(),
      type: EstablishmentType.BAKERY,
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      address: {
        street: '1 Avenue Habib Bourguiba',
        city: 'Sousse',
        postalCode: '4000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [at.longitude, at.latitude] },
      },
    });
    return id;
  }

  async function offer(
    establishmentId: Types.ObjectId,
    title: string,
    extra: Record<string, unknown> = {},
  ) {
    const now = Date.now();
    await offers.collection.insertOne({
      _id: new Types.ObjectId(),
      title,
      description: 'Invendus du jour, à récupérer avant la fermeture.',
      merchantId: new Types.ObjectId(),
      establishmentId,
      type: 'surprise_bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      availableFrom: new Date(now - HOUR_MS),
      availableUntil: new Date(now + 4 * HOUR_MS),
      createdAt: new Date(now - HOUR_MS),
      updatedAt: new Date(now - HOUR_MS),
      ...extra,
    });
  }

  async function titlesFor(filters: Partial<SearchOffersDto>): Promise<string[]> {
    const { data } = await service.findAll(
      1,
      20,
      {
        page: 1,
        limit: 20,
        ...filters,
      } as SearchOffersDto,
      { userId: new Types.ObjectId().toHexString(), role: 'consumer' },
    );
    return (data as unknown as Array<{ title: string }>).map(o => o.title).sort();
  }

  /** The three ways findAll runs the query; the Home screen uses all of them. */
  const BRANCHES: Array<[string, Partial<SearchOffersDto>]> = [
    ['without a location', {}],
    ['with a shop-type filter', { establishmentTypes: [EstablishmentType.BAKERY] }],
    ['with the user location', { ...SOUSSE, maxDistance: 20_000 }],
  ];

  describe.each(BRANCHES)('%s', (_branch, base) => {
    beforeEach(async () => {
      const msaken = await shop('Boulangerie Ennour', MSAKEN);
      const sousse = await shop('Café Sahloul', SOUSSE);
      await offer(msaken, "Panier surprise de M'saken");
      await offer(sousse, 'Café crème et croissants');
      await offer(sousse, 'Pizza du soir');
    });

    it.each([
      ['msaken', ["Panier surprise de M'saken"]],
      ['msa', ["Panier surprise de M'saken"]],
      ['MSAKEN', ["Panier surprise de M'saken"]],
      ['cafe creme', ['Café crème et croissants']],
      ['croissant', ['Café crème et croissants']],
      // words in any order, others in between, plural for singular
      ['croissants cafe', ['Café crème et croissants']],
      ['pizzas', ['Pizza du soir']],
      // a word may be in the title and another in the description
      ['pizza fermeture', ['Pizza du soir']],
      ['sushi', []],
    ])('"%s" finds %j', async (search, expected) => {
      await expect(titlesFor({ ...base, search })).resolves.toEqual(expected);
    });

    it('lists everything when nothing is typed', async () => {
      await expect(titlesFor(base)).resolves.toHaveLength(3);
    });

    it('keeps the Surprise Bag listing a daily bag came from', async () => {
      // Every branch reaches the card with it, so a list never drops the marker.
      const listingId = new Types.ObjectId();
      const sousse = await shop('Boulangerie du jour', SOUSSE);
      await offer(sousse, 'Sac du jour', { listingId });

      const { data } = await service.findAll(
        1,
        20,
        { page: 1, limit: 20, ...base, search: 'sac du jour' } as SearchOffersDto,
        { userId: new Types.ObjectId().toHexString(), role: 'consumer' },
      );
      const rows = data as unknown as Array<{ title: string; listingId?: unknown }>;
      expect(rows.map(row => row.title)).toEqual(['Sac du jour']);
      expect(String(rows[0]?.listingId)).toBe(listingId.toHexString());
    });
  });

  it('keeps the featured filter and the search both applied', async () => {
    const id = await shop('Café Sahloul', SOUSSE);
    await offer(id, 'Café du matin', { isFeaturedManual: true });
    await offer(id, 'Café du soir', { isFeaturedManual: false, isFeaturedAuto: false });
    await offer(id, 'Pizza vedette', { isFeaturedManual: true });

    await expect(titlesFor({ search: 'cafe', isFeatured: true })).resolves.toEqual([
      'Café du matin',
    ]);
  });
});
