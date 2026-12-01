/**
 * The comeback stamp (Offer.comeback): written in the same update that puts an
 * offer back on sale, so an aborted transaction leaves none and the
 * favourite-back sweep can trust every stamp it reads. Real replica set. The
 * stock paths all reach syncSoldOutStatus through releaseReservation or
 * OffersService.update, so the release is driven directly here; the HTTP
 * writes are in offer-update-lifecycle.integration.spec.ts.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/offer-comeback-stamp
 */
import { OfferStatus } from '@foodwaste/shared';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { releaseReservation } from '../utils/offer-inventory.util';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { syncSoldOutStatus } from '../../offers/utils/offer-stock-status.util';

const MONGO_URI = requireMongoTestUri();
const MIN = 60_000;

type Json = Record<string, unknown>;

describe('the comeback stamp', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_comeback_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    await offerModel.createIndexes();
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await offerModel.collection.deleteMany({});
  });

  /** A sold-out offer with every field the schema requires: one bag, held by one reservation. */
  async function soldOut(extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const now = Date.now();
    await offerModel.collection.insertOne({
      _id,
      establishmentId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      type: 'surprise_bag',
      status: OfferStatus.SOLD_OUT,
      isActive: true,
      isDeleted: false,
      totalQuantity: 1,
      reservedQuantity: 1,
      soldQuantity: 0,
      availableFrom: new Date(now - 60 * MIN),
      availableUntil: new Date(now + 240 * MIN),
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 1 }],
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      ...extra,
    } as never);
    return _id;
  }

  /** Releases the one reserved bag in a transaction; `abort` throws inside it. */
  async function release(offerId: Types.ObjectId, abort = false): Promise<void> {
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await releaseReservation(offerModel, [{ offerId, quantity: 1 }], session);
        if (abort) {
          throw new Error('aborted on purpose');
        }
      });
    } catch (error) {
      if (!abort) {
        throw error;
      }
    } finally {
      await session.endSession();
    }
  }

  const read = async (id: Types.ObjectId): Promise<Json> =>
    (await offerModel.collection.findOne({ _id: id } as never)) as unknown as Json;

  it('a released bag reopens a sold-out offer and stamps comeback 1, by stock', async () => {
    const id = await soldOut();
    const before = Date.now();
    await release(id);

    const offer = await read(id);
    expect(offer['status']).toBe(OfferStatus.ACTIVE);
    expect(offer['comeback']).toEqual({ seq: 1, at: expect.any(Date), reason: 'stock' });
    expect((offer['comeback'] as { at: Date }).at.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('a release after the window ended reopens the status as before, and stamps nothing', async () => {
    const now = Date.now();
    const id = await soldOut({
      availableFrom: new Date(now - 300 * MIN),
      availableUntil: new Date(now - 30 * MIN),
    });
    await release(id);

    const offer = await read(id);
    expect(offer['status']).toBe(OfferStatus.ACTIVE);
    expect(offer['comeback']).toBeUndefined();
  });

  it('a release on a hidden sold-out offer stamps nothing', async () => {
    const id = await soldOut({ isActive: false });
    await release(id);
    expect((await read(id))['comeback']).toBeUndefined();
  });

  it('a released bag leaves a paused offer paused: no reopening, no stamp', async () => {
    const id = await soldOut({
      status: OfferStatus.PAUSED,
      pause: { scope: 'offer', at: new Date(Date.now() - 10 * MIN) },
    });
    await release(id);

    const offer = await read(id);
    expect({ status: offer['status'], reserved: offer['reservedQuantity'] }).toEqual({
      status: OfferStatus.PAUSED,
      reserved: 0,
    });
    expect(offer['comeback']).toBeUndefined();
  });

  it('an aborted transaction leaves neither the status nor a stamp', async () => {
    const id = await soldOut();
    await release(id, true);

    const offer = await read(id);
    expect(offer['status']).toBe(OfferStatus.SOLD_OUT);
    expect(offer['comeback']).toBeUndefined();
  });

  it('back, sold out again, back again: the second comeback is 2', async () => {
    const id = await soldOut();
    await release(id);
    await offerModel.collection.updateOne({ _id: id } as never, {
      $set: { reservedQuantity: 1, status: OfferStatus.SOLD_OUT },
    });
    await release(id);

    expect((await read(id))['comeback']).toMatchObject({ seq: 2, reason: 'stock' });
  });

  it('the stock sync selling an offer out (ACTIVE -> SOLD_OUT) stamps nothing', async () => {
    const id = await soldOut({ status: OfferStatus.ACTIVE });
    const offer = await offerModel.findById(id).exec();
    await syncSoldOutStatus(offerModel, [offer]);

    const stored = await read(id);
    expect(stored['status']).toBe(OfferStatus.SOLD_OUT);
    expect(stored['comeback']).toBeUndefined();
  });

  it('the stamp carries the instant the sync was given, not a fresh clock reading', async () => {
    // One bag is free (nothing reserved) on a sold-out offer; the sync is told
    // it is a minute ago, a moment the offer was already orderable at.
    const id = await soldOut({ reservedQuantity: 0 });
    const offer = await offerModel.findById(id).exec();
    const aMinuteAgo = new Date(Date.now() - MIN);

    await syncSoldOutStatus(offerModel, [offer], undefined, aMinuteAgo);

    const stored = await read(id);
    expect(stored['status']).toBe(OfferStatus.ACTIVE);
    expect((stored['comeback'] as { at: Date }).at).toEqual(aMinuteAgo);
  });

  describe('the save hook (only create() saves an offer today; this guards a later save())', () => {
    it('a stored sold-out offer given more bags and saved stamps a comeback, by stock', async () => {
      const id = await soldOut();
      const offer = await offerModel.findById(id).exec();
      if (!offer) {
        throw new Error('seeded offer missing');
      }
      offer.totalQuantity = 3;
      await offer.save();

      expect(await read(id)).toMatchObject({
        status: OfferStatus.ACTIVE,
        comeback: { seq: 1, reason: 'stock' },
      });
    });

    it('a stored comeback sequence goes up by one', async () => {
      const id = await soldOut({ comeback: { seq: 4, at: new Date(0), reason: 'time' } });
      const offer = await offerModel.findById(id).exec();
      if (!offer) {
        throw new Error('seeded offer missing');
      }
      const started = Date.now();
      offer.totalQuantity = 3;
      await offer.save();

      const { comeback } = await read(id);
      expect(comeback).toMatchObject({ seq: 5, reason: 'stock' });
      // `at` moved on from the seeded stamp to the later comeback.
      expect((comeback as { at: Date }).at.getTime()).toBeGreaterThanOrEqual(started);
    });

    it('a new offer saved for the first time is never a comeback', async () => {
      const now = Date.now();
      const created = await new offerModel({
        establishmentId: new Types.ObjectId(),
        merchantId: new Types.ObjectId(),
        title: 'Panier neuf',
        description: 'Invendus du jour.',
        type: 'surprise_bag',
        status: OfferStatus.ACTIVE,
        isActive: true,
        totalQuantity: 3,
        availableFrom: new Date(now),
        availableUntil: new Date(now + 240 * MIN),
        pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5 }],
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      }).save();

      expect((await read(created._id as Types.ObjectId))['comeback']).toBeUndefined();
    });

    it('a new offer saved as sold out with bags is opened by the hook, without a comeback', async () => {
      const now = Date.now();
      const created = await new offerModel({
        establishmentId: new Types.ObjectId(),
        merchantId: new Types.ObjectId(),
        title: 'Panier neuf',
        description: 'Invendus du jour.',
        type: 'surprise_bag',
        status: OfferStatus.SOLD_OUT,
        isActive: true,
        totalQuantity: 3,
        availableFrom: new Date(now),
        availableUntil: new Date(now + 240 * MIN),
        pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5 }],
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      }).save();

      const stored = await read(created._id as Types.ObjectId);
      expect(stored['status']).toBe(OfferStatus.ACTIVE);
      expect(stored['comeback']).toBeUndefined();
    });
  });

  it('the sweep index exists, partial on comeback.at', async () => {
    const indexes = await offerModel.collection.indexes();
    expect(indexes.find(index => index.name === 'offers_comeback_at')).toMatchObject({
      key: { 'comeback.at': 1 },
      partialFilterExpression: { 'comeback.at': { $exists: true } },
    });
  });
});
