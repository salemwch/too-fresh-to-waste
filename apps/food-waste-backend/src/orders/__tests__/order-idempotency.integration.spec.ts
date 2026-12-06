/**
 * Order creation against a real MongoDB replica set: retries, concurrency and
 * the last bag.
 *
 * The real OrdersService.create runs here (transaction, conditional stock
 * reservation, order insert, unique indexes); only its side channels
 * (notifications, cache, reminders) are replaced. Run with `pnpm test:db`.
 *
 * Why it exists: a customer whose POST /orders timed out, or whose online
 * payment failed, could submit again and get a second order holding a second
 * reservation. The Idempotency-Key makes the retry return the first order.
 */
import { ConflictException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { insertActiveShopOwner } from '../../../test/helpers/active-shop-owner';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { syncSoldOutStatus } from '../../offers/utils/offer-stock-status.util';
import { UserSchema } from '../../users/schemas/user.schema';
import type { CreateOrderDto } from '../DTO/create-order.dto';
import { OrdersService } from '../order.service';
import { OrderSchema, type OrderDocument } from '../schemas/order.schema';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `tftw_order_idempotency_${process.pid}`;

const HOUR = 60 * 60 * 1000;
const SLOT = { startTime: '17:00', endTime: '18:00' };

describe('Order creation: idempotency and stock - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  /** The cache the order stats read through, in memory: what a new order clears is read back. */
  const cache = createMemoryStatsCache();
  let orders: OrdersService;

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, { dbName: DB_NAME });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    const userModel = connection.model('User', UserSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);

    // Collections must exist before a transaction writes to them, and the
    // unique (customerId, idempotencyKey) index is the guarantee under test.
    const models = [
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
    ] as unknown as Model<never>[];
    for (const m of models) {
      await m.createCollection();
      await m.syncIndexes();
    }

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      configService: { get: (_key: string, fallback?: unknown) => fallback },
      appLogger: noop(),
      logger: noop(),
      cacheService: cache,
      eventEmitter: { emit: jest.fn() },
      // Side channels, not under test.
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  const customer = async (): Promise<string> => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      email: `c-${id.toString()}@example.test`,
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phoneNumber: '+21620123456',
    });
    return id.toString();
  };

  const shop = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('establishments').insertOne({
      _id: id,
      name: 'Patisserie Test',
      ownerId: await insertActiveShopOwner(connection),
      phoneNumber: '+21671000000',
      type: 'bakery',
      address: {
        street: '1 Rue de Test',
        city: 'Tunis',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    });
    return id;
  };

  /** An active offer with `total` bags, none reserved. */
  const bag = async (establishmentId: Types.ObjectId, total: number): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      establishmentId,
      title: 'Surprise bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      totalQuantity: total,
      reservedQuantity: 0,
      soldQuantity: 0,
      pricing: { originalPrice: 30, discountedPrice: 12 },
      availableFrom: new Date(Date.now() - HOUR),
      availableUntil: new Date(Date.now() + 6 * HOUR),
      pickupTimeSlots: [{ ...SLOT, currentOrders: 0 }],
    } as never);
    return id;
  };

  const request = (
    offerId: Types.ObjectId,
    establishmentId: Types.ObjectId,
    over: Partial<CreateOrderDto> = {},
  ): CreateOrderDto =>
    ({
      items: [{ offerId: offerId.toString(), quantity: 1 }],
      establishmentId: establishmentId.toString(),
      pickupTimeSlot: SLOT,
      pickupDate: new Date(Date.now() + 2 * HOUR).toISOString(),
      paymentMethod: 'cash_on_pickup',
      ...over,
    }) as CreateOrderDto;

  const ordersFor = async (customerId: string): Promise<number> => {
    const count = await orderModel.countDocuments({ customerId: new Types.ObjectId(customerId) });
    return count;
  };

  const reserved = async (offerId: Types.ObjectId): Promise<number> =>
    ((await offerModel.collection.findOne({ _id: offerId }))?.['reservedQuantity'] as number) ?? -1;

  const key = () => `key-${new Types.ObjectId().toString()}`;

  // ─── Cached figures ───────────────────────────────────────────────────────

  it('a new order clears the cached figures of its merchant, its point and its customer', async () => {
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);
    const merchant = (await connection.collection('establishments').findOne({ _id: where }))?.[
      'ownerId'
    ] as Types.ObjectId;
    const otherPoint = new Types.ObjectId();
    cache.seedStats(merchant, where, who, otherPoint);

    await orders.createIdempotent(request(offer, where), who, undefined);

    await cache.settled([merchant, where, who]);
    expect([cache.hasStats(merchant), cache.hasStats(where), cache.hasStats(who)]).toEqual([
      false,
      false,
      false,
    ]);
    expect(cache.hasStats(otherPoint)).toBe(true);
  });

  // ─── The number gate ──────────────────────────────────────────────────────

  describe('the order gate reads the number, not its verification', () => {
    const set = async (who: string, update: Record<string, unknown>): Promise<void> => {
      await connection
        .collection('users')
        .updateOne({ _id: new Types.ObjectId(who) }, update as never);
    };

    it.each([
      ['cleared', { $unset: { phoneNumber: '' } }],
      ['null', { $set: { phoneNumber: null } }],
      ['empty', { $set: { phoneNumber: '' } }],
    ])('a number %s refuses the order and reserves nothing', async (_case, update) => {
      const [who, where] = [await customer(), await shop()];
      const offer = await bag(where, 5);
      await set(who, update);

      await expect(
        orders.createIdempotent(request(offer, where), who, undefined),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'PHONE_VERIFICATION_REQUIRED' }),
      });

      expect(await ordersFor(who)).toBe(0);
      expect(await reserved(offer)).toBe(0);
    });

    it('a number never verified, or just changed, still orders: no SMS provider exists', async () => {
      const [who, where] = [await customer(), await shop()];
      const offer = await bag(where, 5);
      await set(who, { $set: { isPhoneVerified: false } });

      await orders.createIdempotent(request(offer, where), who, undefined);

      expect(await ordersFor(who)).toBe(1);
    });
  });

  // ─── Retries ──────────────────────────────────────────────────────────────

  it('without a key, a resubmitted order is a second order with a second reservation', async () => {
    // The behaviour this change exists for, kept for app versions that send no key.
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);

    await orders.createIdempotent(request(offer, where), who, undefined);
    await orders.createIdempotent(request(offer, where), who, undefined);

    expect(await ordersFor(who)).toBe(2);
    expect(await reserved(offer)).toBe(2);
  });

  it('a retry with the same key returns the first order and reserves nothing more', async () => {
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);
    const k = key();

    const first = await orders.createIdempotent(request(offer, where), who, k);
    const retry = await orders.createIdempotent(request(offer, where), who, k);

    expect(first.replayed).toBe(false);
    expect(retry.replayed).toBe(true);
    expect(String(retry.order._id)).toBe(String(first.order._id));
    expect(await ordersFor(who)).toBe(1);
    expect(await reserved(offer)).toBe(1);
    // Shaped like a fresh order for the controller and the app.
    expect(retry.order.orderNumber).toBe(first.order.orderNumber);
    expect((retry.order.customerId as unknown as { firstName: string }).firstName).toBe('Amira');
    expect(retry.order).not.toHaveProperty('requestFingerprint');
  });

  it('replays a retry the app rebuilt a minute later, with a new pickup time and an edited note', async () => {
    // The app sets pickupDate to "now + 2 minutes" each time it builds the
    // request, so its retry never carries the same timestamp.
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);
    const k = key();
    const first = await orders.createIdempotent(request(offer, where), who, k);

    const rebuilt = request(offer, where, {
      pickupDate: new Date(Date.now() + 2 * HOUR + 60_000).toISOString(),
      customerNotes: 'I will be a little late',
    });
    const retry = await orders.createIdempotent(rebuilt, who, k);

    expect(retry.replayed).toBe(true);
    expect(String(retry.order._id)).toBe(String(first.order._id));
    expect(await ordersFor(who)).toBe(1);
  });

  it('five simultaneous retries with one key make one order and one reservation', async () => {
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);
    const k = key();

    const results = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const result = await orders.createIdempotent(request(offer, where), who, k);
        return result;
      }),
    );

    expect(new Set(results.map(r => String(r.order._id))).size).toBe(1);
    expect(results.filter(r => !r.replayed)).toHaveLength(1);
    expect(await ordersFor(who)).toBe(1);
    expect(await reserved(offer)).toBe(1);
  });

  it('refuses a key reused for a different order, and stores nothing new', async () => {
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);
    const k = key();
    await orders.createIdempotent(request(offer, where), who, k);

    const twoBags = request(offer, where, {
      items: [{ offerId: offer.toString(), quantity: 2 }],
    } as Partial<CreateOrderDto>);
    await expect(orders.createIdempotent(twoBags, who, k)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await ordersFor(who)).toBe(1);
    expect(await reserved(offer)).toBe(1);
  });

  it('keeps keys per customer: two customers with the same key get their own orders', async () => {
    const [a, b, where] = [await customer(), await customer(), await shop()];
    const offer = await bag(where, 5);
    const shared = key();

    await orders.createIdempotent(request(offer, where), a, shared);
    await orders.createIdempotent(request(offer, where), b, shared);

    expect(await ordersFor(a)).toBe(1);
    expect(await ordersFor(b)).toBe(1);
    expect(await reserved(offer)).toBe(2);
  });

  it('places legitimate successive orders, each with its own key', async () => {
    const [who, where] = [await customer(), await shop()];
    const offer = await bag(where, 5);

    await orders.createIdempotent(request(offer, where), who, key());
    await orders.createIdempotent(request(offer, where), who, key());

    expect(await ordersFor(who)).toBe(2);
    expect(await reserved(offer)).toBe(2);
  });

  it('a failed attempt does not use up its key: the retry after stock frees up succeeds', async () => {
    const [rival, who, where] = [await customer(), await customer(), await shop()];
    const offer = await bag(where, 1);
    await orders.createIdempotent(request(offer, where), rival, key());
    const k = key();

    // Sold out: refused, and nothing stored under the key.
    await expect(orders.createIdempotent(request(offer, where), who, k)).rejects.toThrow();
    expect(await ordersFor(who)).toBe(0);

    // The rival's bag comes back (a cancellation), and the same retry goes through.
    await offerModel.collection.updateOne(
      { _id: offer },
      { $set: { reservedQuantity: 0, status: OfferStatus.ACTIVE } },
    );
    const retry = await orders.createIdempotent(request(offer, where), who, k);

    expect(retry.replayed).toBe(false);
    expect(await ordersFor(who)).toBe(1);
  });

  it.each(['expired', 'cancelled', 'refunded'])(
    'places a new order when the earlier order for the key is now %s, not a dead one',
    async status => {
      const [who, where] = [await customer(), await shop()];
      const offer = await bag(where, 5);
      const k = key();
      const first = await orders.createIdempotent(request(offer, where), who, k);
      await orderModel.collection.updateOne({ _id: first.order._id }, { $set: { status } });

      const retry = await orders.createIdempotent(request(offer, where), who, k);

      expect(retry.replayed).toBe(false);
      expect(String(retry.order._id)).not.toBe(String(first.order._id));
      expect(await ordersFor(who)).toBe(2);
      // The key now belongs to the new order only.
      expect(
        await orderModel.countDocuments({ customerId: new Types.ObjectId(who), idempotencyKey: k }),
      ).toBe(1);
      // And a further retry replays the new one.
      const again = await orders.createIdempotent(request(offer, where), who, k);
      expect(again.replayed).toBe(true);
      expect(String(again.order._id)).toBe(String(retry.order._id));
    },
  );

  // ─── The last bag ─────────────────────────────────────────────────────────

  it('sells the last bag once when several customers order it at the same moment', async () => {
    const where = await shop();
    const offer = await bag(where, 1);
    const buyers = await Promise.all(Array.from({ length: 6 }, customer));

    const outcomes = await Promise.allSettled(
      buyers.map(async who => {
        const result = await orders.createIdempotent(request(offer, where), who, key());
        return result;
      }),
    );

    expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
    // Every loser is a clean refusal (sold out / unavailable), never a 5xx.
    for (const o of outcomes) {
      if (o.status === 'rejected') {
        expect((o.reason as { getStatus?: () => number }).getStatus?.()).toBe(400);
      }
    }
    expect(await reserved(offer)).toBe(1);
    expect(await orderModel.countDocuments({ 'items.offerId': offer })).toBe(1);
  });
  // ─── The status follows the bags left ─────────────────────────────────────

  /**
   * An order reserving bags moves the offer to SOLD_OUT by the rule every
   * other stock move uses (`syncSoldOutStatus`). Each case is judged twice:
   * by placing the order, and by the shared rule on an offer left with the
   * same counts. Both must agree with the expected status and with each
   * other, so a second copy of the rule in order creation that drifts from
   * the shared one fails here.
   */
  describe('the offer status after an order, by the one stock rule', () => {
    interface Case {
      total: number;
      reserved: number;
      sold: number;
      quantity: number;
      expected: OfferStatus;
    }
    const CASES: Array<[string, Case]> = [
      [
        'a bag left after the order: still on sale',
        { total: 3, reserved: 0, sold: 0, quantity: 1, expected: OfferStatus.ACTIVE },
      ],
      [
        'the last bag reserved: sold out',
        { total: 3, reserved: 2, sold: 0, quantity: 1, expected: OfferStatus.SOLD_OUT },
      ],
      [
        'the last bag, the others sold or reserved: sold out',
        { total: 3, reserved: 1, sold: 1, quantity: 1, expected: OfferStatus.SOLD_OUT },
      ],
      [
        'every bag in one order: sold out',
        { total: 2, reserved: 0, sold: 0, quantity: 2, expected: OfferStatus.SOLD_OUT },
      ],
    ];

    const offerWith = async (
      establishmentId: Types.ObjectId,
      counts: { total: number; reserved: number; sold: number },
    ): Promise<Types.ObjectId> => {
      const id = await bag(establishmentId, counts.total);
      await offerModel.collection.updateOne(
        { _id: id },
        { $set: { reservedQuantity: counts.reserved, soldQuantity: counts.sold } },
      );
      return id;
    };

    const statusOf = async (id: Types.ObjectId): Promise<unknown> =>
      (await offerModel.collection.findOne({ _id: id }))?.['status'];

    it.each(CASES)('%s', async (_name, c) => {
      const [who, where] = [await customer(), await shop()];
      const ordered = await offerWith(where, c);
      // The same offer as the order's reservation leaves it, judged by the shared rule.
      const twin = await offerWith(where, { ...c, reserved: c.reserved + c.quantity });

      await orders.createIdempotent(
        request(ordered, where, { items: [{ offerId: ordered.toString(), quantity: c.quantity }] }),
        who,
        key(),
      );
      const twinDoc = await offerModel.findById(twin).exec();
      await syncSoldOutStatus(offerModel, [twinDoc]);

      const byOrder = await statusOf(ordered);
      expect({ byOrder, byRule: await statusOf(twin) }).toEqual({
        byOrder: c.expected,
        byRule: byOrder,
      });
    });
  });
});
