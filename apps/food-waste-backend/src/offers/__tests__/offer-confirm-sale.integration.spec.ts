/**
 * Confirming a sale of reserved bags (`OffersService.confirmSale`, behind
 * `PATCH /offers/:id/confirm-sale`) against a real MongoDB replica set.
 *
 * A reservation is held until it is sold or released, whatever the offer has
 * become meanwhile: the last bags reserved sold it out, the shop paused it, a
 * store stop that kept its orders suspended it, or its window ended while
 * orders were still in their grace period. Each of those must still let the
 * reserved bags be sold. Before 2026-12-01 only an ACTIVE, visible offer
 * could be confirmed, so an administrator who reserved the last bags could
 * never confirm them: the reservation itself had sold the offer out.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/offer-confirm-sale
 */
import { OfferStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OffersService } from '../offers.service';
import { OfferSchema, type OfferDocument } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();
const HOUR_MS = 60 * 60 * 1000;

type Json = Record<string, unknown>;

describe('Confirming the sale of reserved bags (real MongoDB)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let offers: OffersService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_confirm_sale_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    await offerModel.createCollection();

    offers = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offers, {
      offerModel,
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await offerModel.collection.deleteMany({});
  });

  /** Five bags, two of them reserved, on sale for four more hours, unless `extra` says otherwise. */
  async function put(status: OfferStatus, extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      merchantId: new Types.ObjectId(),
      establishmentId: new Types.ObjectId(),
      type: 'surprise_bag',
      status,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      reservedQuantity: 2,
      soldQuantity: 0,
      pickupTimeSlots: [{ startTime: '17:00', endTime: '18:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(Date.now() - HOUR_MS),
      availableUntil: new Date(Date.now() + 4 * HOUR_MS),
      ...extra,
    } as never);
    return _id;
  }

  const counts = async (id: Types.ObjectId): Promise<Json> => {
    const doc = await offerModel.collection.findOne({ _id: id });
    return {
      status: doc?.['status'],
      reservedQuantity: doc?.['reservedQuantity'],
      soldQuantity: doc?.['soldQuantity'],
    };
  };

  /** The HTTP status and code a refused call threw. */
  const refusal = async (call: Promise<unknown>): Promise<Json> => {
    try {
      await call;
    } catch (error) {
      const e = error as { getStatus?: () => number; getResponse?: () => unknown };
      return {
        status: e.getStatus?.(),
        code: (e.getResponse?.() as Json | undefined)?.['code'],
      };
    }
    throw new Error('the call was not refused');
  };

  it('the reported case: the last bags an administrator reserved sold the offer out, and their sale is confirmed', async () => {
    const id = await put(OfferStatus.ACTIVE, { reservedQuantity: 0 });
    await offers.reserveQuantity(id.toHexString(), 5);
    expect(await counts(id)).toEqual({
      status: OfferStatus.SOLD_OUT,
      reservedQuantity: 5,
      soldQuantity: 0,
    });

    const result = await offers.confirmSale(id.toHexString(), 5);

    expect([result.reservedQuantity, result.soldQuantity]).toEqual([0, 5]);
    expect(await counts(id)).toEqual({
      status: OfferStatus.SOLD_OUT,
      reservedQuantity: 0,
      soldQuantity: 5,
    });
  });

  it.each([
    ['on sale', OfferStatus.ACTIVE, {}],
    ['sold out', OfferStatus.SOLD_OUT, { reservedQuantity: 3, soldQuantity: 2 }],
    ['paused by the shop', OfferStatus.PAUSED, {}],
    ['suspended by a stop that kept its orders', OfferStatus.SUSPENDED, {}],
    [
      'ended, its orders still in their grace period',
      OfferStatus.EXPIRED,
      { availableUntil: new Date(Date.now() - 10 * 60 * 1000) },
    ],
    ['on sale but hidden by an administrator', OfferStatus.ACTIVE, { isActive: false }],
  ])(
    'an offer %s: one reserved bag becomes sold, its status unchanged',
    async (_label, status, extra) => {
      const id = await put(status, extra);
      const before = await counts(id);

      await offers.confirmSale(id.toHexString(), 1);

      expect(await counts(id)).toEqual({
        status,
        reservedQuantity: (before['reservedQuantity'] as number) - 1,
        soldQuantity: (before['soldQuantity'] as number) + 1,
      });
    },
  );

  it.each([
    ['a draft', OfferStatus.DRAFT],
    ['a cancelled offer', OfferStatus.CANCELLED],
  ])('%s holds no reservation: a count left on it is not sold', async (_label, status) => {
    const id = await put(status);

    expect(await refusal(offers.confirmSale(id.toHexString(), 1))).toEqual({
      status: 400,
      code: 'STOCK_RESERVATION_INVALID',
    });
    expect(await counts(id)).toEqual({ status, reservedQuantity: 2, soldQuantity: 0 });
  });

  it('never sells more bags than are reserved', async () => {
    const id = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 2, soldQuantity: 3 });

    expect(await refusal(offers.confirmSale(id.toHexString(), 3))).toEqual({
      status: 400,
      code: 'STOCK_RESERVATION_INVALID',
    });
    expect(await counts(id)).toEqual({
      status: OfferStatus.SOLD_OUT,
      reservedQuantity: 2,
      soldQuantity: 3,
    });
  });

  it.each([0, -1])('a quantity of %i is refused', async quantity => {
    const id = await put(OfferStatus.ACTIVE);

    expect(await refusal(offers.confirmSale(id.toHexString(), quantity))).toEqual({
      status: 400,
      code: 'QUANTITY_ABOVE_ZERO',
    });
    expect((await counts(id))['reservedQuantity']).toBe(2);
  });

  it('an unknown offer is 404', async () => {
    expect(await refusal(offers.confirmSale(new Types.ObjectId().toHexString(), 1))).toEqual({
      status: 404,
      code: 'OFFER_NOT_FOUND',
    });
  });

  it('two confirmations of the last reserved bag at the same moment: one sells it, the other is refused', async () => {
    const id = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 1, soldQuantity: 4 });

    const outcomes = await Promise.allSettled([
      offers.confirmSale(id.toHexString(), 1),
      offers.confirmSale(id.toHexString(), 1),
    ]);

    expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find(o => o.status === 'rejected');
    expect(await refusal(Promise.reject(rejected?.reason))).toEqual({
      status: 400,
      code: 'STOCK_RESERVATION_INVALID',
    });
    expect(await counts(id)).toEqual({
      status: OfferStatus.SOLD_OUT,
      reservedQuantity: 0,
      soldQuantity: 5,
    });
  });
});
