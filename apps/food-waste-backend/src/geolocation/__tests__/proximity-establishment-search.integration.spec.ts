/**
 * The Search tab's "shops on the platform" half, against a real MongoDB.
 *
 * Typing "msa" on the Search tab showed "no results" (2026-10-18). The cause
 * was in the mobile client, which dropped Google's answer (see
 * apps/mobile/src/services/location/__tests__/RemoteLocationService.test.ts).
 * This suite pins the other half of that dropdown, the establishments the
 * backend finds for the same text, so a partial word keeps finding a shop by
 * its name or its town through the real $geoNear pipeline and 2dsphere index.
 *
 * Real: MongoDB, the Establishment schema and its indexes, ProximitySearchService.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Offer, OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { ProximitySearchService } from '../services/proximity-search.service';

const MONGO_URI = requireMongoTestUri();

/** Sousse centre, where the user's map was. Msaken is ~11 km south. */
const SOUSSE = { latitude: 35.8256, longitude: 10.6084 };
const MSAKEN = { latitude: 35.7292, longitude: 10.5806 };
const RADIUS_15_KM = 15_000;

interface ShopSeed {
  name: string;
  city: string;
  at: { latitude: number; longitude: number };
  status?: EstablishmentStatus;
  isActive?: boolean;
}

describe('Establishment search by text (real MongoDB)', () => {
  let connection: Connection;
  let establishments: Model<EstablishmentDocument>;
  let service: ProximitySearchService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `proximity_establishment_search_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    establishments = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const offers = connection.model(Offer.name, OfferSchema) as unknown as Model<OfferDocument>;
    // $geoNear refuses to run without the 2dsphere index the schema declares.
    await establishments.syncIndexes();
    service = new ProximitySearchService(establishments, offers);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await establishments.deleteMany({});
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function seed(shops: ShopSeed[]): Promise<void> {
    await establishments.create(
      shops.map((shop, i) => ({
        name: shop.name,
        description: 'Fresh food',
        ownerId: new Types.ObjectId(),
        type: EstablishmentType.BAKERY,
        status: shop.status ?? EstablishmentStatus.ACTIVE,
        isActive: shop.isActive ?? true,
        address: {
          street: `${i + 1} Avenue Habib Bourguiba`,
          city: shop.city,
          postalCode: '4070',
          country: 'TN',
          coordinates: { type: 'Point', coordinates: [shop.at.longitude, shop.at.latitude] },
        },
        phoneNumber: `+2162200000${i}`,
        email: `shop${i}@example.tn`,
      })),
    );
  }

  async function namesFor(query: string, radius = RADIUS_15_KM): Promise<string[]> {
    const results = await service.searchEstablishments({
      center: SOUSSE,
      radius,
      limit: 10,
      query,
      sortByDistance: true,
    });
    return results.map(r => r.item.name);
  }

  it('finds a shop by the first letters of its town, in any case', async () => {
    await seed([
      { name: 'Pâtisserie Ennour', city: 'Msaken', at: MSAKEN },
      { name: 'Café Sahloul', city: 'Sousse', at: SOUSSE },
    ]);

    await expect(namesFor('msa')).resolves.toEqual(['Pâtisserie Ennour']);
    await expect(namesFor('MSA')).resolves.toEqual(['Pâtisserie Ennour']);
  });

  it('finds a shop by part of its name, nearest first', async () => {
    await seed([
      { name: 'Pâtisserie Ennour', city: 'Msaken', at: MSAKEN },
      { name: 'Boulangerie Msaken Centre', city: 'Sousse', at: SOUSSE },
    ]);

    // Both match "msa": one by name, one by town. Sousse centre is nearer.
    await expect(namesFor('msa')).resolves.toEqual([
      'Boulangerie Msaken Centre',
      'Pâtisserie Ennour',
    ]);
  });

  it('returns nothing for text no shop carries', async () => {
    await seed([{ name: 'Café Sahloul', city: 'Sousse', at: SOUSSE }]);

    await expect(namesFor('msa')).resolves.toEqual([]);
  });

  it('only searches inside the radius: Msaken is out of reach at 5 km', async () => {
    await seed([{ name: 'Pâtisserie Ennour', city: 'Msaken', at: MSAKEN }]);

    await expect(namesFor('msa', 5_000)).resolves.toEqual([]);
    await expect(namesFor('msa', RADIUS_15_KM)).resolves.toEqual(['Pâtisserie Ennour']);
  });

  it.each([
    ['pending review', { status: EstablishmentStatus.PENDING }],
    ['suspended', { status: EstablishmentStatus.SUSPENDED }],
    ['switched off', { isActive: false }],
  ])('never offers a %s shop, even when the text matches', async (_label, state) => {
    await seed([{ name: 'Pâtisserie Ennour', city: 'Msaken', at: MSAKEN, ...state }]);

    await expect(namesFor('msa')).resolves.toEqual([]);
  });

  /*
   * The forgiving match, run by MongoDB's own regex engine (PCRE), not
   * Node's: the letter classes are literal Unicode characters, and this is
   * what proves the server reads them as intended.
   */
  it.each([
    ['msaken', "Pâtisserie M'saken", 'Msaken'],
    ['msaken', 'Pâtisserie M’saken', 'Msaken'],
    ["m'saken", 'Pâtisserie Msaken', 'Msaken'],
    ['patisserie', 'PÂTISSERIE ENNOUR', 'Msaken'],
    ['sidibou', 'Café Sidi Bou', 'Msaken'],
    ['مساكن', 'مَخْبَزَة مَسَاكِن', 'مساكن'],
    ['مخبزه', 'مخبزة الأمل', 'مساكن'],
    ['احمد', 'حلويات أحمد', 'مساكن'],
  ])('"%s" finds "%s" whatever the spelling', async (query, name, city) => {
    await seed([
      { name, city, at: MSAKEN },
      { name: 'Café Sahloul', city: 'Sousse', at: SOUSSE },
    ]);

    await expect(namesFor(query)).resolves.toEqual([name]);
  });

  it('treats regex characters in the text as plain text', async () => {
    await seed([{ name: 'Pâtisserie Ennour', city: 'Msaken', at: MSAKEN }]);

    // Unescaped, "m.a" would match "Msa" and ".*" would match every shop.
    await expect(namesFor('m.a')).resolves.toEqual([]);
    await expect(namesFor('.*')).resolves.toEqual([]);
  });
});
