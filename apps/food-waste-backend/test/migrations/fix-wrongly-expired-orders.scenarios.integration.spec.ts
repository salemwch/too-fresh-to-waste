/**
 * End-to-end scenarios for scripts/migrations/fix-wrongly-expired-orders.ts
 * against a real replica set, with synthetic records shaped like production.
 *
 * Isolation. The migration module loads apps/food-waste-backend/.env, whose
 * DATABASE_URL may point at a hosted cluster. This suite never reads it: it
 * connects only through MONGO_TEST_URI, refuses any host other than the local
 * container, and writes only to TEST_DB, which it drops before and after.
 *
 * Realism. Every fixture is validated against the real OrderSchema and
 * OfferSchema before it is inserted, so a field the application could never
 * have stored fails the suite instead of producing a test that proves nothing.
 * Inserts go through the raw driver so no hook rewrites the historical state.
 * Offer counters follow what the code does: create() reserves stock for every
 * order, only confirmPickup moves it reserved -> sold, and the expiry cron
 * releases a reservation once per expiry.
 *
 * Coverage. Every OrderStatus and every PaymentStatus appears, every shape of
 * the fields the selector reads (actualPickupTime, deliveryMode,
 * paymentStatus), duplicate lines, soft deletion, and both failure paths (a
 * planned skip and an error thrown by the server mid-transaction).
 */
import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { MongoClient, ObjectId, type Document } from 'mongodb';
import { Mongoose } from 'mongoose';

import { repairWronglyExpiredOrders } from '../../scripts/migrations/fix-wrongly-expired-orders';
import { OfferSchema } from '../../src/offers/schemas/offer.schema';
import { OrderSchema } from '../../src/orders/schemas/order.schema';
import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const TEST_DB = 'toofreshtowaste_repair_test';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const silent = (): void => undefined;

/**
 * Statuses whose stock is still counted in reservedQuantity: every
 * non-terminal status, plus `delivered`, because only confirmPickup moves
 * reserved -> sold and the driver's markDelivered never does. That last one is
 * a separate defect, recorded in the report, not something this suite fixes.
 */
const HOLDS_RESERVATION: string[] = [
  OrderStatus.PENDING,
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
];

function connectToLocalTestServer(): MongoClient {
  const client = new MongoClient(requireMongoTestUri());
  const hosts = client.options.hosts.map(h => h.host ?? h.socketPath ?? '');
  if (client.options.srvHost !== undefined || !hosts.every(h => LOCAL_HOSTS.has(h))) {
    throw new Error('Refusing to run: MONGO_TEST_URI must point at the local Mongo container.');
  }
  if (!TEST_DB.endsWith('_test')) {
    throw new Error('Refusing to run: the target database name must end in _test.');
  }
  return client;
}

// ─── Fixture builders ───────────────────────────────────────────────────────

const BUG_DAY = '2026-04-20'; // inside the bug window, before 8e0f2df5 (2026-05-04)
const TODAY = '2026-10-10';

const ids = {
  customer: new ObjectId(),
  merchant: new ObjectId(),
  establishment: new ObjectId(),
  driver: new ObjectId(),
  deletedOffer: new ObjectId(),
};

const at = (iso: string): Date => new Date(iso);

/** A one-day offer closing at 18:00 UTC. */
function offer(
  title: string,
  day: string,
  counters: { reservedQuantity: unknown; soldQuantity: number },
  extra: Document = {},
): Document {
  const closed = day !== TODAY;
  return {
    _id: new ObjectId(),
    title,
    description: 'Unsold items from today, packed at closing time.',
    establishmentId: ids.establishment,
    merchantId: ids.merchant,
    type: 'surprise_bag',
    status: closed ? 'expired' : 'active',
    ...(closed ? { expiredAt: at(`${day}T18:00:00Z`) } : {}),
    pricing: { originalPrice: 30, discountedPrice: 12, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 10,
    availableFrom: at(`${day}T08:00:00Z`),
    availableUntil: at(`${day}T18:00:00Z`),
    pickupTimeSlots: [{ startTime: '17:00', endTime: '18:00', currentOrders: 0 }],
    createdAt: at(`${day}T07:30:00Z`),
    updatedAt: at(`${day}T18:31:00Z`),
    ...counters,
    ...extra,
  };
}

interface Line {
  offerId: ObjectId;
  quantity: number;
}

/** An order on `day` for an offer closing at 18:00 UTC (expiresAt = +30 min). */
function order(orderNumber: string, day: string, lines: Line[], fields: Document): Document {
  const subtotal = lines.reduce((sum, l) => sum + l.quantity * 12, 0);
  const { pickupDetails, ...rest } = fields;
  return {
    _id: new ObjectId(),
    orderNumber,
    customerId: ids.customer,
    establishmentId: ids.establishment,
    merchantId: ids.merchant,
    items: lines.map(l => ({
      offerId: l.offerId,
      offerTitle: 'Surprise bag',
      quantity: l.quantity,
      unitPrice: 12,
      totalPrice: l.quantity * 12,
      originalPrice: 30,
      discountAmount: 18,
    })),
    pricing: { subtotal, discountAmount: 0, total: subtotal, currency: 'TND' },
    paymentDetails: { method: 'cash_on_pickup', amount: subtotal, currency: 'TND' },
    expiresAt: at(`${day}T18:30:00Z`),
    createdAt: at(`${day}T09:00:00Z`),
    updatedAt: at(`${day}T18:31:00Z`),
    ...rest,
    pickupDetails: {
      timeSlot: { startTime: '17:00', endTime: '18:00' },
      scheduledDate: at(`${day}T00:00:00Z`),
      qrCode: `QR-${orderNumber}`,
      pickupCode: '483920',
      ...(pickupDetails as Document | undefined),
    },
  };
}

/** What the expiry cron writes onto an order it expires, a minute after expiresAt. */
const cronExpired = (day: string): Document => ({
  status: 'expired',
  expiredAt: at(`${day}T18:31:00Z`),
  cancellationReason: 'Order expired automatically',
});
/** What confirmPickup wrote during the bug window (no pickedUpAt on that path). */
const collected = (day: string): Document => ({
  pickupDetails: { actualPickupTime: at(`${day}T17:10:00Z`) },
});
const online = (amount: number): Document => ({
  paymentProvider: 'konnect',
  paymentDetails: { method: 'online', amount, currency: 'TND' },
});
const payOnDelivery = (amount: number): Document => ({
  paymentDetails: { method: 'pay_on_delivery', amount, currency: 'TND' },
});
/** The shape of an order the bug corrupted: collected, then expired by the cron. */
const overwrittenPickup = (day: string = BUG_DAY): Document => ({
  ...cronExpired(day),
  paymentStatus: 'paid',
  deliveryMode: 'pickup',
  ...collected(day),
});

// ─── The world ──────────────────────────────────────────────────────────────

/**
 * Offers, with counters as history left them. `stored` reservedQuantity
 * subtracts the cron's second release for every overwritten order.
 */
function buildOffers() {
  return {
    // sold S1 2, S5 1, S7 1. S12 holds 2, but S1's 2 were released twice -> 0
    A: offer('Boulangerie closing bag', BUG_DAY, { reservedQuantity: 0, soldQuantity: 4 }),
    // sold S1 1, S6 3. Both released twice -> -4
    B: offer('Restaurant meal deal bag', BUG_DAY, { reservedQuantity: -4, soldQuantity: 4 }),
    // S4 expired, S11 cancelled: each released once
    C: offer('Patisserie surprise bag', BUG_DAY, { reservedQuantity: 0, soldQuantity: 0 }),
    // sold S8 1, released twice. S8 also names a deleted offer -> stays -1
    D: offer('Epicerie fruit and veg', BUG_DAY, { reservedQuantity: -1, soldQuantity: 1 }),
    // S3 and S17 delivered (never sold), then released once by the cron
    E: offer('Traiteur delivery bag', '2026-06-15', { reservedQuantity: 0, soldQuantity: 0 }),
    // S2 and S15 unclaimed, released once
    F: offer('Cafe pastry bag online', '2026-08-10', { reservedQuantity: 0, soldQuantity: 0 }),
    // S9 confirmPickup: reserved -> sold
    G: offer('Supermarche dairy bag', '2026-10-02', { reservedQuantity: 0, soldQuantity: 1 }),
    // S10 delivered, reservation still held
    H: offer('Pizzeria delivery bag', '2026-07-20', { reservedQuantity: 1, soldQuantity: 0 }),
    // S13 has two lines on this one offer (1 + 2), sold 3, released twice -> -3
    I: offer('Fromagerie mixed bag', BUG_DAY, { reservedQuantity: -3, soldQuantity: 3 }),
    // S14a-e: expired with a pickup time but not paid; released once
    J: offer('Primeur vegetable bag', BUG_DAY, { reservedQuantity: 0, soldQuantity: 0 }),
    // Live today: S21-S26 each hold 1; S27 was collected, then refunded
    K: offer('Boucherie closing bag', TODAY, { reservedQuantity: 6, soldQuantity: 1 }),
    // S16 collected, actualPickupTime stored as a string; released twice -> -1
    L: offer('Glacier summer bag', BUG_DAY, { reservedQuantity: -1, soldQuantity: 1 }),
    // S18 is a soft-deleted order; released twice -> -1
    O: offer('Salon de the bag', BUG_DAY, { reservedQuantity: -1, soldQuantity: 1 }),
    // Soft-deleted offer used by S19; released twice -> -1
    P: offer(
      'Chocolatier gift bag',
      BUG_DAY,
      { reservedQuantity: -1, soldQuantity: 1 },
      { isDeleted: true, deletedAt: at('2026-05-01T09:00:00Z') },
    ),
    // reservedQuantity corrupted to a non-number: $inc fails server-side
    Q: offer('Rotisserie chicken bag', BUG_DAY, { reservedQuantity: 'n/a', soldQuantity: 1 }),
  };
}
type OfferKey = keyof ReturnType<typeof buildOffers>;

function buildOrders(o: Record<OfferKey, Document>) {
  const id = (k: OfferKey): ObjectId => o[k]['_id'] as ObjectId;
  return {
    // ── Eligible ──────────────────────────────────────────────────────────
    S1_cash_pickup_overwritten: order(
      'ORD-1776675600000-101',
      BUG_DAY,
      [
        { offerId: id('A'), quantity: 2 },
        { offerId: id('B'), quantity: 1 },
      ],
      overwrittenPickup(),
    ),
    // Stored before deliveryMode existed and without a cancellationReason.
    S6_legacy_missing_optionals: order(
      'ORD-1776675600000-106',
      BUG_DAY,
      [{ offerId: id('B'), quantity: 3 }],
      {
        status: 'expired',
        expiredAt: at(`${BUG_DAY}T18:31:00Z`),
        paymentStatus: 'paid',
        ...collected(BUG_DAY),
      },
    ),
    S13_two_lines_same_offer: order(
      'ORD-1776675600000-113',
      BUG_DAY,
      [
        { offerId: id('I'), quantity: 1 },
        { offerId: id('I'), quantity: 2 },
      ],
      overwrittenPickup(),
    ),
    S18_soft_deleted_order: order(
      'ORD-1776675600000-118',
      BUG_DAY,
      [{ offerId: id('O'), quantity: 1 }],
      { ...overwrittenPickup(), isDeleted: true, deletedAt: at('2026-05-02T10:00:00Z') },
    ),
    S19_soft_deleted_offer: order(
      'ORD-1776675600000-119',
      BUG_DAY,
      [{ offerId: id('P'), quantity: 1 }],
      overwrittenPickup(),
    ),
    // Eligible, but rolled back: a planned skip, then a server-side error.
    S8_offer_hard_deleted: order(
      'ORD-1776675600000-108',
      BUG_DAY,
      [
        { offerId: id('D'), quantity: 1 },
        { offerId: ids.deletedOffer, quantity: 1 },
      ],
      overwrittenPickup(),
    ),
    S20_offer_counter_not_a_number: order(
      'ORD-1776675600000-120',
      BUG_DAY,
      [{ offerId: id('Q'), quantity: 1 }],
      overwrittenPickup(),
    ),

    // ── Ineligible look-alikes ────────────────────────────────────────────
    S2_konnect_paid_unclaimed: order(
      'ORD-1786352400000-202',
      '2026-08-10',
      [{ offerId: id('F'), quantity: 1 }],
      {
        ...cronExpired('2026-08-10'),
        paymentStatus: 'paid',
        deliveryMode: 'pickup',
        ...online(12),
      },
    ),
    S15_pickup_time_null: order(
      'ORD-1786352400000-215',
      '2026-08-10',
      [{ offerId: id('F'), quantity: 1 }],
      {
        ...cronExpired('2026-08-10'),
        paymentStatus: 'paid',
        deliveryMode: 'pickup',
        ...online(12),
        pickupDetails: { actualPickupTime: null },
      },
    ),
    // A real pickup whose time is a string, not a BSON date. The application
    // casts to Date, so it cannot write this; covered so the miss is visible.
    S16_pickup_time_string: order(
      'ORD-1776675600000-116',
      BUG_DAY,
      [{ offerId: id('L'), quantity: 1 }],
      {
        ...overwrittenPickup(),
        pickupDetails: { actualPickupTime: `${BUG_DAY}T17:10:00.000Z` },
      },
    ),
    S3_delivery_expired: order(
      'ORD-1781514000000-303',
      '2026-06-15',
      [{ offerId: id('E'), quantity: 1 }],
      {
        ...cronExpired('2026-06-15'),
        paymentStatus: 'paid',
        deliveryMode: 'delivery',
        deliveredAt: at('2026-06-15T17:40:00Z'),
        ...payOnDelivery(12),
      },
    ),
    // Isolates the deliveryMode guard: every other condition holds. No code
    // path writes a pickup time on a delivery order; this is defence in depth.
    S17_delivery_with_pickup_time: order(
      'ORD-1781514000000-317',
      '2026-06-15',
      [{ offerId: id('E'), quantity: 1 }],
      {
        ...overwrittenPickup('2026-06-15'),
        deliveryMode: 'delivery',
        deliveredAt: at('2026-06-15T17:40:00Z'),
        ...payOnDelivery(12),
      },
    ),
    S4_unpaid_expired: order(
      'ORD-1776675600000-404',
      BUG_DAY,
      [{ offerId: id('C'), quantity: 2 }],
      {
        ...cronExpired(BUG_DAY),
        paymentStatus: 'pending',
        deliveryMode: 'pickup',
      },
    ),
    // Every non-paid PaymentStatus, each otherwise eligible (pickup time set).
    ...Object.fromEntries(
      [
        PaymentStatus.HELD,
        PaymentStatus.FAILED,
        PaymentStatus.REFUND_PENDING,
        PaymentStatus.REFUNDED,
        PaymentStatus.PARTIALLY_REFUNDED,
      ].map((paymentStatus, i) => [
        `S14_${paymentStatus}`,
        order(`ORD-1776675600000-14${i}`, BUG_DAY, [{ offerId: id('J'), quantity: 1 }], {
          ...overwrittenPickup(),
          paymentStatus,
        }),
      ]),
    ),
    S5_suspicious_picked_up_with_expiredAt: order(
      'ORD-1776675600000-505',
      BUG_DAY,
      [{ offerId: id('A'), quantity: 1 }],
      {
        status: 'picked_up',
        expiredAt: at(`${BUG_DAY}T18:31:00Z`),
        paymentStatus: 'paid',
        deliveryMode: 'pickup',
        ...collected(BUG_DAY),
      },
    ),

    // ── Normal, one per remaining OrderStatus ─────────────────────────────
    S7_picked_up_cash: order(
      'ORD-1776675600000-707',
      BUG_DAY,
      [{ offerId: id('A'), quantity: 1 }],
      {
        status: 'picked_up',
        paymentStatus: 'paid',
        deliveryMode: 'pickup',
        ...collected(BUG_DAY),
      },
    ),
    S9_completed_konnect: order(
      'ORD-1790935200000-909',
      '2026-10-02',
      [{ offerId: id('G'), quantity: 1 }],
      {
        status: 'completed',
        paymentStatus: 'paid',
        deliveryMode: 'pickup',
        ...online(12),
        pickedUpAt: at('2026-10-02T17:15:00Z'),
        completedAt: at('2026-10-02T17:15:00Z'),
        pickupDetails: { actualPickupTime: at('2026-10-02T17:15:00Z') },
      },
    ),
    S10_delivered: order(
      'ORD-1784566800000-1010',
      '2026-07-20',
      [{ offerId: id('H'), quantity: 1 }],
      {
        status: 'delivered',
        paymentStatus: 'paid',
        deliveryMode: 'delivery',
        deliveredAt: at('2026-07-20T17:45:00Z'),
        ...payOnDelivery(12),
      },
    ),
    S11_cancelled: order('ORD-1776675600000-1111', BUG_DAY, [{ offerId: id('C'), quantity: 1 }], {
      status: 'cancelled',
      paymentStatus: 'pending',
      deliveryMode: 'pickup',
      cancellationReason: 'Customer cancelled',
    }),
    S12_reserved: order('ORD-1776675600000-1212', BUG_DAY, [{ offerId: id('A'), quantity: 2 }], {
      status: 'reserved',
      paymentStatus: 'pending',
      deliveryMode: 'pickup',
    }),
    S21_pending: order('ORD-1791622800000-2101', TODAY, [{ offerId: id('K'), quantity: 1 }], {
      status: 'pending',
      paymentStatus: 'pending',
      deliveryMode: 'pickup',
    }),
    S22_pending_payment: order(
      'ORD-1791622800000-2202',
      TODAY,
      [{ offerId: id('K'), quantity: 1 }],
      {
        status: 'pending_payment',
        paymentStatus: 'pending',
        deliveryMode: 'pickup',
        ...online(12),
      },
    ),
    S23_confirmed: order('ORD-1791622800000-2303', TODAY, [{ offerId: id('K'), quantity: 1 }], {
      status: 'confirmed',
      paymentStatus: 'paid',
      deliveryMode: 'pickup',
      ...online(12),
    }),
    S24_ready_for_pickup: order(
      'ORD-1791622800000-2404',
      TODAY,
      [{ offerId: id('K'), quantity: 1 }],
      {
        status: 'ready_for_pickup',
        paymentStatus: 'pending',
        deliveryMode: 'pickup',
      },
    ),
    S25_driver_assigned: order(
      'ORD-1791622800000-2505',
      TODAY,
      [{ offerId: id('K'), quantity: 1 }],
      {
        status: 'driver_assigned',
        paymentStatus: 'pending',
        deliveryMode: 'delivery',
        driverId: ids.driver,
        ...payOnDelivery(12),
      },
    ),
    S26_out_for_delivery: order(
      'ORD-1791622800000-2606',
      TODAY,
      [{ offerId: id('K'), quantity: 1 }],
      {
        status: 'out_for_delivery',
        paymentStatus: 'pending',
        deliveryMode: 'delivery',
        driverId: ids.driver,
        ...payOnDelivery(12),
      },
    ),
    // Collected, then refunded by an admin: stock stays sold.
    S27_refunded_after_pickup: order(
      'ORD-1791622800000-2707',
      TODAY,
      [{ offerId: id('K'), quantity: 1 }],
      {
        status: 'refunded',
        paymentStatus: 'refunded',
        deliveryMode: 'pickup',
        ...online(12),
        pickupDetails: { actualPickupTime: at(`${TODAY}T10:05:00Z`) },
      },
    ),
  };
}
type OrderKey = keyof ReturnType<typeof buildOrders>;

const ELIGIBLE: OrderKey[] = [
  'S1_cash_pickup_overwritten',
  'S6_legacy_missing_optionals',
  'S13_two_lines_same_offer',
  'S18_soft_deleted_order',
  'S19_soft_deleted_offer',
  'S8_offer_hard_deleted',
  'S20_offer_counter_not_a_number',
];
const ROLLED_BACK: OrderKey[] = ['S8_offer_hard_deleted', 'S20_offer_counter_not_a_number'];
const REPAIRED = ELIGIBLE.filter(k => !ROLLED_BACK.includes(k));

/** reservedQuantity after a run. Every offer not listed must not move. */
const RESERVED_AFTER: Partial<Record<OfferKey, number>> = { A: 2, B: 0, I: 0, O: 0, P: 0 };
/** Offers left wrong on purpose, each for a reported reason. */
const LEFT_CORRUPTED: OfferKey[] = ['D', 'L', 'Q'];

// ─── Suite ──────────────────────────────────────────────────────────────────

describe('fix-wrongly-expired-orders: production-shaped scenarios', () => {
  let client: MongoClient;
  let offers: Record<OfferKey, Document>;
  let orders: Record<OrderKey, Document>;

  const ordersCol = () => client.db(TEST_DB).collection('orders');
  const offersCol = () => client.db(TEST_DB).collection('offers');
  const run = (execute: boolean, log: (line: string) => void = silent) =>
    repairWronglyExpiredOrders(client, execute, { dbName: TEST_DB, log });

  const snapshot = async (): Promise<{ orders: Document[]; offers: Document[] }> => ({
    orders: await ordersCol().find().sort({ orderNumber: 1 }).toArray(),
    offers: await offersCol().find().sort({ title: 1 }).toArray(),
  });
  const orderNow = async (k: OrderKey) => ordersCol().findOne({ _id: orders[k]['_id'] });
  const offerNow = async (k: OfferKey) => offersCol().findOne({ _id: offers[k]['_id'] });
  const label = (k: OrderKey): string =>
    `${String(orders[k]['orderNumber'])} (${String(orders[k]['_id'])})`;
  const lineCount = (k: OrderKey): number => (orders[k]['items'] as Line[]).length;

  /** An order after a successful repair: status and cancellationReason only. */
  const repaired = (k: OrderKey): Document => {
    const { cancellationReason: _dropped, ...rest } = orders[k];
    return { ...rest, status: 'picked_up' };
  };

  beforeAll(async () => {
    client = connectToLocalTestServer();
    await client.connect();
    await client.db(TEST_DB).dropDatabase();
  });

  beforeEach(async () => {
    offers = buildOffers();
    orders = buildOrders(offers);

    // Every fixture must be a value the real schemas accept. Corrupted
    // counters (negative, or not a number) are what the bug and the failure
    // case produce, so offers are checked as they were before that.
    const mongoose = new Mongoose();
    const OrderModel = mongoose.model('Order', OrderSchema);
    const OfferModel = mongoose.model('Offer', OfferSchema);
    for (const [key, doc] of Object.entries(orders)) {
      expect([key, new OrderModel(doc).validateSync()?.message]).toEqual([key, undefined]);
    }
    for (const [key, doc] of Object.entries(offers)) {
      const r = doc['reservedQuantity'];
      const clean = { ...doc, reservedQuantity: typeof r === 'number' && r > 0 ? r : 0 };
      expect([key, new OfferModel(clean).validateSync()?.message]).toEqual([key, undefined]);
    }

    await offersCol().insertMany(Object.values(offers));
    await ordersCol().insertMany(Object.values(orders));
  });

  afterEach(async () => {
    await client.db(TEST_DB).dropDatabase();
  });

  afterAll(async () => {
    await client.db(TEST_DB).dropDatabase();
    await client.close();
  });

  it('seeds every OrderStatus and PaymentStatus into the isolated test database only', async () => {
    expect(client.db(TEST_DB).databaseName).toBe('toofreshtowaste_repair_test');
    expect(await ordersCol().countDocuments()).toBe(Object.keys(orders).length);
    expect(await offersCol().countDocuments()).toBe(Object.keys(offers).length);

    const statuses = await ordersCol().distinct('status');
    const paymentStatuses = await ordersCol().distinct('paymentStatus');
    expect(statuses.sort()).toEqual(Object.values(OrderStatus).sort());
    expect(paymentStatuses.sort()).toEqual(Object.values(PaymentStatus).sort());
  });

  it('dry run proposes exactly the eligible orders and writes nothing', async () => {
    const before = await snapshot();
    const lines: string[] = [];

    const summary = await run(false, line => lines.push(line));

    expect(summary).toEqual({ found: ELIGIBLE.length, fixed: 0, inventoryFixed: 0, errors: [] });
    expect(lines.sort()).toEqual(
      ELIGIBLE.map(
        k => `  - would restore ${label(k)}, ${lineCount(k)} inventory entr(ies)`,
      ).sort(),
    );
    expect(await snapshot()).toEqual(before);
  });

  it('execute repairs the eligible orders, rolls back the two failures, touches nothing else', async () => {
    const before = await snapshot();

    const summary = await run(true);

    expect(summary.found).toBe(ELIGIBLE.length);
    expect(summary.fixed).toBe(REPAIRED.length);
    expect(summary.inventoryFixed).toBe(REPAIRED.reduce((n, k) => n + lineCount(k), 0));
    // S8 is the planned skip; S20 is an error raised by the server itself.
    expect(summary.errors).toHaveLength(ROLLED_BACK.length);
    expect(summary.errors).toEqual(
      expect.arrayContaining([
        `Rolled back ${label('S8_offer_hard_deleted')}: offer ${ids.deletedOffer.toHexString()} not found`,
        expect.stringMatching(/^Rolled back ORD-1776675600000-120 .*non-numeric/),
      ]),
    );

    // Orders: repaired ones change status and lose cancellationReason; every
    // other field, updatedAt and expiredAt included, is exactly what it was.
    for (const k of Object.keys(orders) as OrderKey[]) {
      const expected = REPAIRED.includes(k) ? repaired(k) : orders[k];
      expect([k, await orderNow(k)]).toEqual([k, expected]);
    }

    // Offers: only reservedQuantity moves, and only where RESERVED_AFTER says.
    const offerBefore = new Map(before.offers.map(o => [String(o['_id']), o]));
    for (const k of Object.keys(offers) as OfferKey[]) {
      const { reservedQuantity, ...rest } = (await offerNow(k))!;
      const { reservedQuantity: was, ...restBefore } = offerBefore.get(String(offers[k]['_id']))!;
      expect([k, rest]).toEqual([k, restBefore]);
      expect([k, reservedQuantity]).toEqual([k, RESERVED_AFTER[k] ?? was]);
    }
  });

  it('leaves every offer it can repair consistent with the orders still holding stock', async () => {
    await run(true);

    const all = await ordersCol().find().toArray();
    const stillHeld = (offerId: ObjectId): number =>
      all
        .filter(o => HOLDS_RESERVATION.includes(o['status']))
        .flatMap(o => o['items'] as Line[])
        .filter(i => offerId.equals(i.offerId))
        .reduce((sum, i) => sum + i.quantity, 0);

    for (const k of (Object.keys(offers) as OfferKey[]).filter(x => !LEFT_CORRUPTED.includes(x))) {
      const o = (await offerNow(k))!;
      expect([k, o['reservedQuantity']]).toEqual([k, stillHeld(o['_id'])]);
      expect([k, o['reservedQuantity'] + o['soldQuantity'] <= o['totalQuantity']]).toEqual([
        k,
        true,
      ]);
    }

    // Left wrong on purpose, each one reported rather than half-fixed:
    // D - S8 also names a hard-deleted offer, so the whole order rolled back.
    // L - S16's pickup time is a string, so the selector never finds it.
    // Q - the counter is not a number; S20 rolled back.
    expect((await offerNow('D'))?.['reservedQuantity']).toBe(stillHeld(offers.D['_id']) - 1);
    expect((await offerNow('L'))?.['reservedQuantity']).toBe(stillHeld(offers.L['_id']) - 1);
    expect((await offerNow('Q'))?.['reservedQuantity']).toBe('n/a');
  });

  it('is idempotent: a second run restores no stock and repairs nothing again', async () => {
    await run(true);
    const afterFirst = await snapshot();

    const second = await run(true);

    // Only the two rolled-back orders are still eligible; both fail again.
    expect(second.found).toBe(ROLLED_BACK.length);
    expect(second.fixed).toBe(0);
    expect(second.inventoryFixed).toBe(0);
    expect(second.errors).toHaveLength(ROLLED_BACK.length);
    expect(await snapshot()).toEqual(afterFirst);
  });

  it('two concurrent runs restore the stock exactly once', async () => {
    const [a, b] = await Promise.all([run(true), run(true)]);

    expect(a.fixed + b.fixed).toBe(REPAIRED.length);
    expect(a.inventoryFixed + b.inventoryFixed).toBe(
      REPAIRED.reduce((n, k) => n + lineCount(k), 0),
    );
    for (const [k, value] of Object.entries(RESERVED_AFTER) as [OfferKey, number][]) {
      expect([k, (await offerNow(k))?.['reservedQuantity']]).toEqual([k, value]);
    }
    for (const k of REPAIRED) {
      expect([k, (await orderNow(k))?.['status']]).toEqual([k, 'picked_up']);
    }
  });

  it('leaves the picked_up + expiredAt forensic marker on what it repairs', async () => {
    const marker = { status: 'picked_up', expiredAt: { $type: 'date' } };
    const numbers = async (): Promise<string[]> =>
      (await ordersCol().find(marker).sort({ orderNumber: 1 }).toArray()).map(
        o => o['orderNumber'] as string,
      );

    expect(await numbers()).toEqual(['ORD-1776675600000-505']);

    await run(true);

    expect(await numbers()).toEqual(
      ['ORD-1776675600000-505', ...REPAIRED.map(k => orders[k]['orderNumber'] as string)].sort(),
    );
  });
});
