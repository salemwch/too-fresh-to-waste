/**
 * The public endpoints against a real MongoDB replica set.
 *
 * These figures go on the marketing homepage, so "roughly right" is not a
 * standard they can be held to — a rounded-up rescue count on a food-waste site
 * is the one number the audience will check. Every total here is asserted
 * against a fixture whose answer is known by construction.
 *
 *   docker compose up -d mongodb
 *   pnpm --filter @foodwaste/backend test:db
 */

import { EstablishmentStatus, OrderStatus, UserRole, UserStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { GeozoneSchema, GeozoneStatus } from '../../admin/schemas/geozone.schema';
import { impactFromTotals } from '../../analytics/utils/bag-impact.util';
import { LINE_WITHOUT_IMPACT } from '../../analytics/utils/order-line-impact.pipeline';
import { PublicService } from '../public.service';
import {
  DEFAULT_SEASON_BAG_TARGET,
  VotingCycleSchema,
} from '../../voting/schemas/voting-cycle.schema';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  WaitlistAudience,
  WaitlistEntrySchema,
  type WaitlistEntryDocument,
} from '../../waitlist/schemas/waitlist-entry.schema';

const MONGO_URI = requireMongoTestUri();

/** Cache-aside that actually stores, so a stale read would be caught. */
const makeCache = () => {
  const store = new Map<string, unknown>();
  return {
    store,
    getOrSet: jest.fn(async (key: string, factory: () => Promise<unknown>) => {
      if (store.has(key)) {
        return store.get(key);
      }
      const value = await factory();
      store.set(key, value);
      return value;
    }),
    del: jest.fn(async (key: string) => {
      await Promise.resolve(store.delete(key));
    }),
  };
};

const oid = () => new Types.ObjectId();

/** A line's stored impact: a stated 3 kg per bag, no multiplier. */
const STATED_3KG_LINE = {
  ...LINE_WITHOUT_IMPACT,
  kgPerUnit: 3,
  multiplier: 1,
  weightSource: 'offer_weight',
};

/**
 * The real `WaitlistService` pulls in the email module, which has no business
 * in a data test. Only the three methods `PublicService` calls are stood up,
 * and each runs the same query the real one does against the same collection.
 */
const makeWaitlistService = (model: Model<WaitlistEntryDocument>) => ({
  joinCity: async (email: string, zone: string, audience: WaitlistAudience) => {
    await model
      .updateOne(
        { email: email.toLowerCase().trim(), zone: zone.trim() },
        { $setOnInsert: { audience, source: 'rollout_map' } },
        { upsert: true },
      )
      .exec();
  },
  countByZone: async () => {
    const rows = await model
      .aggregate<{
        _id: string;
        count: number;
      }>([
        { $match: { zone: { $exists: true, $ne: null } } },
        { $group: { _id: '$zone', count: { $sum: 1 } } },
      ])
      .exec();
    return new Map(rows.map(r => [r._id, r.count]));
  },
  totalWaiting: async () => {
    const total = await model.estimatedDocumentCount().exec();
    return total;
  },
});

/**
 * A real closed ring. The geozone schema carries a 2dsphere index on
 * `boundary`, so MongoDB rejects a degenerate polygon at insert time — a
 * constraint no mocked model would ever have surfaced.
 */
const square = (lng: number, lat: number) => ({
  type: 'Polygon' as const,
  coordinates: [
    [
      [lng, lat],
      [lng + 0.2, lat],
      [lng + 0.2, lat + 0.2],
      [lng, lat + 0.2],
      [lng, lat],
    ],
  ],
});

describe('PublicService — against a real MongoDB', () => {
  let connection: Connection;
  let service: PublicService;
  let cache: ReturnType<typeof makeCache>;

  const sousseEst = oid();
  const monastirEst = oid();
  const unapprovedEst = oid();
  const outsideEst = oid();
  /** Deliberately never inserted into `establishments`. */
  const deletedEst = oid();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `public_integration_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const geozoneModel = connection.model('Geozone', GeozoneSchema);
    const waitlistModel = connection.model('CityWaitlistEntry', WaitlistEntrySchema);
    await waitlistModel.syncIndexes();

    const orders = connection.collection('orders');
    const establishments = connection.collection('establishments');
    const users = connection.collection('users');

    // Placed by coordinate. The city strings are deliberately inconsistent —
    // an accent, a suffix, an Arabic name — because attribution must not depend
    // on them, and did until it was moved onto the geometry.
    const at = (lng: number, lat: number) => ({
      type: 'Point' as const,
      coordinates: [lng, lat],
    });

    await establishments.insertMany([
      {
        _id: sousseEst,
        status: EstablishmentStatus.ACTIVE,
        address: { city: 'Sousse Ville', coordinates: at(10.6084, 35.8256) },
      },
      {
        _id: monastirEst,
        status: EstablishmentStatus.ACTIVE,
        address: { city: 'المنستير', coordinates: at(10.8113, 35.7643) },
      },
      // Inside Sousse, but not approved: not a partner and its bags do not count.
      {
        _id: unapprovedEst,
        status: EstablishmentStatus.PENDING,
        address: { city: 'Sousse', coordinates: at(10.61, 35.82) },
      },
      // A real shop in a city we have not opened. Its bags belong to the platform
      // total and to no zone.
      {
        _id: outsideEst,
        status: EstablishmentStatus.ACTIVE,
        address: { city: 'Bizerte', coordinates: at(9.8739, 37.2744) },
      },
    ]);

    await users.insertMany([
      { _id: oid(), role: UserRole.CONSUMER },
      { _id: oid(), role: UserRole.CONSUMER },
      { _id: oid(), role: UserRole.CONSUMER },
      // Merchants and admins are not "people eating better for less".
      { _id: oid(), role: UserRole.MERCHANT },
      { _id: oid(), role: UserRole.ADMIN },
      // Closed and erased accounts stay as rows (never removed), but nobody uses them.
      { _id: oid(), role: UserRole.CONSUMER, status: UserStatus.DELETED },
      { _id: oid(), role: UserRole.CONSUMER, status: UserStatus.ANONYMIZED },
    ]);

    const order = (
      establishmentId: Types.ObjectId,
      status: OrderStatus,
      quantity: number,
      impact?: Record<string, unknown>,
    ) => ({
      _id: oid(),
      establishmentId,
      status,
      items: [{ offerId: oid(), quantity, ...(impact ? { impact } : {}) }],
    });

    await orders.insertMany([
      // Sousse: 5 + 3 bags actually collected.
      order(sousseEst, OrderStatus.PICKED_UP, 5),
      order(sousseEst, OrderStatus.COMPLETED, 3),
      // Monastir: 2 delivered, each of a stated 3 kg (stored on the line).
      order(monastirEst, OrderStatus.DELIVERED, 2, STATED_3KG_LINE),
      // Its establishment does not exist. On live data this class of row was 56%
      // of the public bag total, left behind when merchant records were cleaned
      // up, so it must count towards nothing at all.
      order(deletedEst, OrderStatus.PICKED_UP, 500),
      // Inside Sousse but unapproved, and outside every zone: both count towards
      // the platform total and towards no city.
      order(unapprovedEst, OrderStatus.PICKED_UP, 7),
      order(outsideEst, OrderStatus.PICKED_UP, 4),
      // None of these reached anyone, so none of them is a rescued bag.
      order(sousseEst, OrderStatus.CANCELLED, 100),
      order(sousseEst, OrderStatus.EXPIRED, 100),
      order(sousseEst, OrderStatus.PENDING, 100),
      order(sousseEst, OrderStatus.CONFIRMED, 100),
    ]);

    await geozoneModel.insertMany([
      {
        name: 'Sousse',
        displayName: 'Sousse',
        status: GeozoneStatus.ACTIVE,
        boundary: square(10.5, 35.7),
        center: { latitude: 35.8, longitude: 10.6 },
        launchedAt: new Date('2026-03-01T00:00:00Z'),
      },
      {
        name: 'Monastir',
        displayName: 'Monastir',
        status: GeozoneStatus.COMING_SOON,
        foundingTarget: 50,
        foundingSignedCount: 34,
        boundary: square(10.7, 35.6),
        center: { latitude: 35.7, longitude: 10.8 },
      },
      {
        name: 'Gabes',
        displayName: 'Gabès',
        status: GeozoneStatus.COMING_SOON,
        foundingTarget: 0,
        boundary: square(10.0, 33.8),
        center: { latitude: 33.88, longitude: 10.09 },
      },
      {
        name: 'Mahdia',
        displayName: 'Mahdia',
        status: GeozoneStatus.INACTIVE,
        boundary: square(10.9, 35.4),
        center: { latitude: 35.5, longitude: 11.0 },
      },
    ]);

    // Built before any test inserts, so the unique index on isLive is in place
    // when "cannot have two live seasons" relies on it.
    const votingCycleModel = connection.model('VotingCycle', VotingCycleSchema);
    await votingCycleModel.init();

    cache = makeCache();
    service = Object.create(PublicService.prototype) as PublicService;
    Object.assign(service, {
      orderModel: connection.model(
        'Order',
        new mongoose.Schema({}, { strict: false, collection: 'orders' }),
      ),
      establishmentModel: connection.model(
        'Establishment',
        new mongoose.Schema({}, { strict: false, collection: 'establishments' }),
      ),
      userModel: connection.model(
        'User',
        new mongoose.Schema({}, { strict: false, collection: 'users' }),
      ),
      geozoneModel,
      votingCycleModel,
      cacheService: cache,
      waitlistService: makeWaitlistService(
        waitlistModel as unknown as Model<WaitlistEntryDocument>,
      ),
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  afterEach(() => cache.store.clear());

  describe('impact totals', () => {
    it('ignores orders whose establishment has been deleted', async () => {
      // The orphaned order carries 500 bags precisely so its inclusion could not
      // be mistaken for anything else.
      expect((await service.getImpact()).bagsRescued).toBe(21);
    });

    it('counts only bags that actually reached a person', async () => {
      const impact = await service.getImpact();
      // 5 + 3 + 2 inside zones, plus 7 unapproved and 4 outside every zone. The
      // platform total counts food that reached a person, wherever it happened —
      // only the per-zone breakdown cares about geography. The four unfulfilled
      // orders carry 100 bags each so their inclusion would be unmissable.
      expect(impact.bagsRescued).toBe(21);
    });

    it('counts only approved establishments as partners', async () => {
      // Sousse, Monastir and Bizerte are active; the pending one is not.
      expect((await service.getImpact()).partners).toBe(3);
    });

    it('counts consumers, not every account, and not closed or erased ones', async () => {
      expect((await service.getImpact()).people).toBe(3);
    });

    it('derives CO₂ and meals from each order line stored impact, not from the bag count', async () => {
      const impact = await service.getImpact();
      // 19 bags on lines with no stored impact (0.4 kg each, 7.6 kg) and 2 of a
      // stated 3 kg (6 kg): 13.6 kg of food, 34 kg of CO2e, 32 meals (420 g
      // each). Bags x an average 1 kg bag would read 52.5 kg and 50 meals.
      const legacyKg = 19 * LINE_WITHOUT_IMPACT.kgPerUnit * LINE_WITHOUT_IMPACT.multiplier;
      const expected = impactFromTotals({
        foodKg: legacyKg + 6,
        co2Kg: legacyKg * LINE_WITHOUT_IMPACT.carbonPerKg + 6 * 2.5,
        waterLitres: 0,
      });
      expect(impact.carbonAvoidedKg).toBe(34);
      expect(impact.mealsRescued).toBe(32);
      expect(impact).toMatchObject({
        bagsRescued: 21,
        carbonAvoidedKg: expected.co2Kg,
        mealsRescued: expected.meals,
      });
    });

    it('reports how many cities are live', async () => {
      expect((await service.getImpact()).citiesLive).toBe(1);
    });

    it('serves every visitor the same cached entry', async () => {
      await service.getImpact();
      await service.getImpact();

      expect(cache.getOrSet).toHaveBeenCalled();
      // One key, no viewer in it — the caching rule this codebase already
      // learned the hard way on offer pages.
      expect([...cache.store.keys()]).toEqual(['public:impact:v1']);
    });
  });

  describe('the rollout map', () => {
    it('hides queued zones that admin has not published', async () => {
      const zones = await service.getZones();
      expect(zones.map(z => z.name)).not.toContain('Mahdia');
    });

    it('puts the live city first and the unlocking one second', async () => {
      const zones = await service.getZones();

      // Gabès is announced with no campaign and sorts before Monastir by name.
      // The city carrying a founding target is the one opening next, so it has
      // to come second regardless — this ordering shipped wrong once, with the
      // panel claiming Gabès was next and showing no meter.
      expect(zones.map(z => z.name)).toEqual(['Sousse', 'Monastir', 'Gabes']);
    });

    it('ranks announced cities without a campaign by demand', async () => {
      await service.joinWaitlist('demand@example.tn', 'Gabes', WaitlistAudience.CONSUMER);

      const zones = await service.getZones();
      const gabes = zones.find(z => z.name === 'Gabes');
      expect(gabes?.peopleWaiting).toBe(1);
      // Still third: a waiting count never overtakes the city with the campaign.
      expect(zones.map(z => z.name)).toEqual(['Sousse', 'Monastir', 'Gabes']);
    });

    it('carries the unlock counter for the city opening next', async () => {
      const monastir = (await service.getZones()).find(z => z.name === 'Monastir');
      expect(monastir?.foundingTarget).toBe(50);
      expect(monastir?.foundingSigned).toBe(34);
    });

    it('attributes rescued bags by geography, not by city spelling', async () => {
      const zones = await service.getZones();

      // The Sousse shop is filed as "Sousse Ville" and the Monastir one under its
      // Arabic name. Neither string equals its zone name; both fall inside the
      // polygon, which is the only thing that should matter.
      expect(zones.find(z => z.name === 'Sousse')?.bagsRescued).toBe(8);
      expect(zones.find(z => z.name === 'Monastir')?.bagsRescued).toBe(2);
    });

    it('attributes nothing to a zone for shops outside it', async () => {
      const zones = await service.getZones();
      const attributed = zones.reduce((sum, zone) => sum + zone.bagsRescued, 0);

      // 21 rescued platform-wide, 10 of them inside a zone. The 7 unapproved and
      // 4 out-of-zone bags belong to no city — we have not opened there, and
      // saying otherwise would be the more flattering lie.
      expect(attributed).toBe(10);
    });

    it('counts partners from the shops actually inside the zone', async () => {
      const zones = await service.getZones();

      // One approved shop each. The pending shop sits inside Sousse and is not a
      // partner; the Bizerte shop is approved and belongs to no zone.
      expect(zones.find(z => z.name === 'Sousse')?.partners).toBe(1);
      expect(zones.find(z => z.name === 'Monastir')?.partners).toBe(1);
      expect(zones.find(z => z.name === 'Gabes')?.partners).toBe(0);
    });

    it('reports the launch date of a live city and null for one not yet open', async () => {
      const zones = await service.getZones();
      expect(zones.find(z => z.name === 'Sousse')?.launchedAt).toBe('2026-03-01T00:00:00.000Z');
      expect(zones.find(z => z.name === 'Monastir')?.launchedAt).toBeNull();
    });
  });

  describe('the waiting list', () => {
    it('records a sign-up and counts it against the city', async () => {
      await service.joinWaitlist('amine@example.tn', 'Monastir', WaitlistAudience.CONSUMER);

      const monastir = (await service.getZones()).find(z => z.name === 'Monastir');
      expect(monastir?.peopleWaiting).toBe(1);
    });

    it('treats a repeat sign-up as success without double-counting', async () => {
      await service.joinWaitlist('repeat@example.tn', 'Monastir', WaitlistAudience.CONSUMER);
      await expect(
        service.joinWaitlist('repeat@example.tn', 'Monastir', WaitlistAudience.CONSUMER),
      ).resolves.toBeUndefined();

      const monastir = (await service.getZones()).find(z => z.name === 'Monastir');
      expect(monastir?.peopleWaiting).toBe(2); // amine + repeat, counted once each
    });

    it('normalises case and whitespace so one person is one row', async () => {
      await service.joinWaitlist('  MiXeD@Example.TN ', 'Monastir', WaitlistAudience.MERCHANT);
      await service.joinWaitlist('mixed@example.tn', 'Monastir', WaitlistAudience.CONSUMER);

      const monastir = (await service.getZones()).find(z => z.name === 'Monastir');
      expect(monastir?.peopleWaiting).toBe(3);
    });

    it('drops the cached map so the next visitor sees the new ranking', async () => {
      await service.getZones();
      expect(cache.store.has('public:zones:v1')).toBe(true);

      await service.joinWaitlist('fresh@example.tn', 'Monastir', WaitlistAudience.CONSUMER);
      expect(cache.store.has('public:zones:v1')).toBe(false);
    });
  });

  /**
   * The homepage jar. Read straight from the `votingcycles` collection, with
   * documents written raw so a missing or malformed field is really missing,
   * the way an old cycle stored before a field existed would be.
   */
  describe('the season jar', () => {
    const cycles = () => connection.collection('votingcycles');
    const SEASON_KEY = 'public:season:v1';
    const ends = new Date('2027-04-01T00:00:00.000Z');

    const cycle = (fields: Record<string, unknown>) => ({
      _id: oid(),
      name: 'Saison',
      cycleStartDate: new Date('2026-10-01T00:00:00.000Z'),
      cycleEndDate: ends,
      status: 'active',
      cycleNumber: 1,
      ...fields,
    });

    afterEach(async () => {
      await cycles().deleteMany({});
    });

    it('is null between seasons, and that answer is cached like any other', async () => {
      await cycles().insertOne(cycle({ isLive: false, seasonBagProgress: 900 }));

      await expect(service.getSeason()).resolves.toBeNull();
      // Wrapped, because the real cache reads a stored null as a miss.
      expect(cache.store.get(SEASON_KEY)).toEqual({ season: null });
    });

    it('reports the live season: target, bags saved, end date', async () => {
      await cycles().insertMany([
        cycle({ isLive: false, cycleNumber: 1, seasonBagTarget: 30000, seasonBagProgress: 30000 }),
        cycle({ isLive: true, cycleNumber: 2, seasonBagTarget: 30000, seasonBagProgress: 18300 }),
      ]);

      await expect(service.getSeason()).resolves.toEqual({
        target: 30000,
        rescued: 18300,
        endsAt: ends.toISOString(),
        goalMet: false,
      });
    });

    it('cannot have two live seasons: the database refuses the second', async () => {
      // Why the read needs no tie-break: a partial unique index on isLive.
      await cycles().insertOne(cycle({ isLive: true, cycleNumber: 3 }));
      await expect(cycles().insertOne(cycle({ isLive: true, cycleNumber: 4 }))).rejects.toThrow(
        /E11000/,
      );
    });

    it('falls back to the default target for a cycle stored before the field existed', async () => {
      await cycles().insertOne(cycle({ isLive: true, seasonBagProgress: 5 }));

      const season = await service.getSeason();
      expect(season?.target).toBe(DEFAULT_SEASON_BAG_TARGET);
      expect(season?.rescued).toBe(5);
    });

    it('reads an unset progress as zero, never as a negative or missing count', async () => {
      await cycles().insertMany([cycle({ isLive: true, seasonBagTarget: 30000 })]);
      await expect(service.getSeason()).resolves.toMatchObject({ rescued: 0, goalMet: false });

      cache.store.clear();
      await cycles().deleteMany({});
      await cycles().insertOne(
        cycle({ isLive: true, seasonBagTarget: 30000, seasonBagProgress: -4 }),
      );
      await expect(service.getSeason()).resolves.toMatchObject({ rescued: 0 });

      // A raw write left a string: still nothing saved, never NaN (null in JSON).
      cache.store.clear();
      await cycles().updateMany({}, { $set: { seasonBagProgress: 'abc' } });
      await expect(service.getSeason()).resolves.toMatchObject({ rescued: 0, goalMet: false });
    });

    it('is met at the target exactly, past it, or once the goal was recorded as met', async () => {
      await cycles().insertOne(
        cycle({ isLive: true, seasonBagTarget: 30000, seasonBagProgress: 30000 }),
      );
      await expect(service.getSeason()).resolves.toMatchObject({ goalMet: true });

      cache.store.clear();
      await cycles().updateMany({}, { $set: { seasonBagProgress: 29999 } });
      await expect(service.getSeason()).resolves.toMatchObject({ goalMet: false });

      cache.store.clear();
      await cycles().updateMany({}, { $set: { seasonGoalMetAt: new Date() } });
      await expect(service.getSeason()).resolves.toMatchObject({ goalMet: true });
    });

    it('gives a null end date rather than throwing on an unreadable one', async () => {
      await cycles().insertOne(
        cycle({ isLive: true, seasonBagTarget: 30000, seasonBagProgress: 1, cycleEndDate: 'soon' }),
      );

      await expect(service.getSeason()).resolves.toMatchObject({ endsAt: null, rescued: 1 });
    });
  });
});
