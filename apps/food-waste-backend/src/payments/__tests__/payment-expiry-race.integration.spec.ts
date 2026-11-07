/**
 * Unpaid-order expiry against the payment webhook, on a real replica set.
 *
 * The expiry task selects candidates, asks Konnect, then expires them; the
 * webhook reads the order, then confirms it. Each acted on a read that could be
 * stale by the time it wrote, and both writes were unconditional:
 *
 * - webhook first, expiry second: a paid order was overwritten to EXPIRED and
 *   its stock released
 * - expiry first, webhook second: an expired order was resurrected as PAID with
 *   its stock already released
 *
 * Both now claim the order on PENDING_PAYMENT inside their transaction. A
 * payment that loses goes through the existing "payment completed after the
 * order was closed" path: anomalous attempt plus refund request, merchant never
 * credited.
 *
 * Real code: PaymentExpiryTask and KonnectOrderService.handleOrderWebhook. The
 * Konnect API is mocked; createSaleRecords is replaced by a marker written in
 * the same transaction, so a rolled-back confirmation is visible.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types, type ClientSession } from 'mongoose';

import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PaymentAttemptSchema, type PaymentAttempt } from '../schemas/payment-attempt.schema';
import { RefundRequestSchema } from '../schemas/refund-request.schema';
import { KonnectOrderService } from '../services/konnect-order.service';
import { UnpaidOrderService } from '../services/unpaid-order.service';
import { PaymentExpiryTask } from '../tasks/payment-expiry.task';

const MONGO_URI = requireMongoTestUri();
const AMOUNT = 24; // TND, two bags at 12

type Payment = 'pending' | 'completed';

describe('Unpaid-order expiry vs payment webhook - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  /** Schemaless: payments may not import the offers module (import/no-restricted-paths). */
  let offerModel: Model<Record<string, unknown>>;
  let attemptModel: Model<PaymentAttempt>;
  let refundModel: Model<unknown>;
  let webhook: KonnectOrderService;
  let task: PaymentExpiryTask;

  /** What Konnect reports for each payment reference. */
  const konnect = new Map<string, Payment>();
  const konnectService = {
    getPaymentDetails: jest.fn(async (ref: string) => {
      const status = await Promise.resolve(konnect.get(ref) ?? 'pending');
      return { payment: { status, amount: AMOUNT * 1000, id: `kp-${ref}` } };
    }),
  };

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  interface Placed {
    orderId: Types.ObjectId;
    offerIds: Types.ObjectId[];
    ref: string;
  }

  /** An unpaid online order past its payment deadline, holding 2 per offer. */
  const unpaidOrder = async (
    opts: { offers?: unknown[]; withSession?: boolean } = {},
  ): Promise<Placed> => {
    const orderId = new Types.ObjectId();
    const ref = `ref-${orderId.toString()}`;
    const offerIds: Types.ObjectId[] = [];
    for (const reserved of opts.offers ?? [2]) {
      const id = new Types.ObjectId();
      await offerModel.collection.insertOne({
        _id: id,
        title: 'Surprise bag',
        totalQuantity: 10,
        reservedQuantity: reserved,
        soldQuantity: 0,
        status: 'active',
      } as never);
      offerIds.push(id);
    }
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      establishmentId: new Types.ObjectId(),
      status: OrderStatus.PENDING_PAYMENT,
      paymentStatus: 'pending',
      paymentProvider: 'konnect',
      deliveryMode: 'pickup',
      paymentExpiresAt: new Date(Date.now() - 60_000),
      ...(opts.withSession === false
        ? {}
        : { paymentSession: { reference: ref, payUrl: 'https://pay.test' } }),
      items: offerIds.map(offerId => ({ offerId, quantity: 2 })),
      pricing: { subtotal: AMOUNT, total: AMOUNT, currency: 'TND' },
      pickupDetails: {
        pickupCode: orderId.toString().slice(-6),
        qrCode: `QR-${orderId.toString()}`,
      },
    } as never);
    await attemptModel.collection.insertOne({
      orderId,
      attemptNumber: 1,
      provider: 'konnect',
      reference: ref,
      amount: AMOUNT,
      currency: 'TND',
      status: 'pending',
      active: true,
    } as never);
    return { orderId, offerIds, ref };
  };

  const state = async (p: Placed) => {
    const order = await orderModel.findById(p.orderId).lean();
    const attempt = await attemptModel.findOne({ orderId: p.orderId }).lean();
    const reserved: unknown[] = [];
    for (const id of p.offerIds) {
      reserved.push((await offerModel.collection.findOne({ _id: id }))?.['reservedQuantity']);
    }
    return {
      status: order?.status,
      paymentStatus: order?.paymentStatus,
      reserved,
      attempt: attempt ? { status: attempt.status, active: attempt.active } : null,
      refunds: await refundModel.countDocuments({ orderId: p.orderId }),
      sales: await connection.collection('sale_markers').countDocuments({ orderId: p.orderId }),
    };
  };

  /** The order as the expiry task saw it when it selected it. */
  const candidate = async (p: Placed): Promise<OrderDocument> => {
    const doc = await orderModel.findById(p.orderId);
    return doc as OrderDocument;
  };

  /** Run the task with its candidate list fixed to `candidates` (a stale selection). */
  const expireFrom = async (candidates: OrderDocument[]): Promise<void> => {
    const selection = {
      sort: () => selection,
      limit: async () => {
        const selected = await Promise.resolve(candidates);
        return selected;
      },
    };
    jest.spyOn(orderModel, 'find').mockReturnValueOnce(selection as never);
    await task.handlePaymentExpiry();
  };

  const pay = async (p: Placed): Promise<void> => {
    konnect.set(p.ref, 'completed');
    await webhook.handleOrderWebhook(p.ref);
  };

  const PAID_WON = {
    status: OrderStatus.RESERVED,
    paymentStatus: 'paid',
    reserved: [2],
    attempt: { status: 'paid', active: false },
    refunds: 0,
    sales: 1,
  };
  const EXPIRY_WON_PAYMENT_REFUNDED = {
    status: OrderStatus.EXPIRED,
    paymentStatus: 'failed',
    reserved: [0],
    attempt: { status: 'anomalous', active: false },
    refunds: 1,
    sales: 0,
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `payment_expiry_race_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model<Record<string, unknown>>(
      'Offer',
      new mongoose.Schema<Record<string, unknown>>({}, { strict: false }),
    );
    attemptModel = connection.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<PaymentAttempt>;
    refundModel = connection.model(
      'RefundRequest',
      RefundRequestSchema,
    ) as unknown as Model<unknown>;
    for (const m of [
      orderModel,
      offerModel,
      attemptModel,
      refundModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    await connection.createCollection('sale_markers');

    webhook = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(webhook, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      refundRequestModel: refundModel,
      konnectService,
      logger: noop(),
      createSaleRecords: async (order: OrderDocument, _a: unknown, session: ClientSession) => {
        await connection.collection('sale_markers').insertOne({ orderId: order._id }, { session });
      },
    });

    task = Object.create(PaymentExpiryTask.prototype) as PaymentExpiryTask;
    Object.assign(task, {
      connection,
      orderModel,
      offerModel,
      paymentAttemptModel: attemptModel,
      konnectService,
      konnectOrderService: webhook,
      // The real close (claim, attempts, stock back on sale).
      unpaidOrders: new UnpaidOrderService(
        connection,
        orderModel as never,
        offerModel as never,
        attemptModel as never,
        konnectService as never,
        webhook,
        { delByPrefix: jest.fn().mockResolvedValue(0) } as never,
      ),
      cronLock: {
        runExclusive: async (_n: string, _t: number, fn: () => Promise<void>) => {
          await fn();
        },
      },
      sentry: { captureMessage: jest.fn() },
      logger: noop(),
    });
  }, 60_000);

  afterEach(() => {
    jest.restoreAllMocks();
    konnect.clear();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── Existing behaviour ───────────────────────────────────────────────────

  describe('unpaid orders still expire', () => {
    it('expires the order, releases its stock and closes its attempts', async () => {
      const p = await unpaidOrder();

      await expireFrom([await candidate(p)]);

      expect(await state(p)).toEqual({
        status: OrderStatus.EXPIRED,
        paymentStatus: 'failed',
        reserved: [0],
        attempt: { status: 'expired', active: false },
        refunds: 0,
        sales: 0,
      });
    });

    it('expires an order that never opened a payment session, without asking Konnect', async () => {
      const p = await unpaidOrder({ withSession: false });

      await expireFrom([await candidate(p)]);

      expect(konnectService.getPaymentDetails).not.toHaveBeenCalledWith(p.ref);
      expect(await state(p)).toMatchObject({ status: OrderStatus.EXPIRED, reserved: [0] });
    });

    it('confirms instead when Konnect reports the payment completed', async () => {
      const p = await unpaidOrder();
      konnect.set(p.ref, 'completed');

      await expireFrom([await candidate(p)]);

      expect(await state(p)).toEqual(PAID_WON);
    });

    it('selects candidates with the real query (no stub) and expires them', async () => {
      const p = await unpaidOrder();

      await task.handlePaymentExpiry();

      expect(await state(p)).toMatchObject({ status: OrderStatus.EXPIRED, reserved: [0] });
    });
  });

  // ─── Duplicates ───────────────────────────────────────────────────────────

  describe('duplicate expiry runs', () => {
    it('a second run with the same stale selection releases nothing more', async () => {
      const p = await unpaidOrder();
      const stale = await candidate(p);

      await expireFrom([stale]);
      await expireFrom([stale]);

      expect(await state(p)).toMatchObject({ status: OrderStatus.EXPIRED, reserved: [0] });
    });

    it('two concurrent runs release the stock once', async () => {
      const p = await unpaidOrder();
      const stale = await candidate(p);
      // The expiry step that writes: PaymentExpiryTask hands the stale candidate to it.
      const run = async function (this: unknown, o: OrderDocument): Promise<void> {
        void this;
        const unpaid = (task as unknown as { unpaidOrders: UnpaidOrderService }).unpaidOrders;
        await unpaid.close(o._id, 'payment_window_ended');
      };

      await Promise.allSettled([run.call(task, stale), run.call(task, stale)]);

      expect(await state(p)).toMatchObject({ status: OrderStatus.EXPIRED, reserved: [0] });
    });
  });

  // ─── The state changed after selection ────────────────────────────────────

  describe('an order that changed after it was selected is left alone', () => {
    it('paid in between (webhook first): not expired, stock still reserved', async () => {
      const p = await unpaidOrder();
      const stale = await candidate(p);
      await pay(p);
      konnect.set(p.ref, 'pending'); // the expiry task's own, earlier, view

      await expireFrom([stale]);

      expect(await state(p)).toEqual(PAID_WON);
    });

    it('cancelled in between: not overwritten, its released stock not released again', async () => {
      const p = await unpaidOrder();
      const stale = await candidate(p);
      // The customer's cancellation: CANCELLED, reservation returned.
      await orderModel.updateOne({ _id: p.orderId }, { status: OrderStatus.CANCELLED });
      await offerModel.collection.updateOne(
        { _id: p.offerIds[0] as Types.ObjectId },
        { $inc: { reservedQuantity: -2 } },
      );

      await expireFrom([stale]);

      expect(await state(p)).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'pending',
        reserved: [0],
        attempt: { status: 'pending', active: true },
      });
    });

    it.each([OrderStatus.CONFIRMED, OrderStatus.EXPIRED, OrderStatus.RESERVED])(
      '%s in between: untouched',
      async status => {
        const p = await unpaidOrder();
        const stale = await candidate(p);
        await orderModel.updateOne({ _id: p.orderId }, { status });

        await expireFrom([stale]);

        expect(await state(p)).toMatchObject({ status, reserved: [2] });
      },
    );
  });

  // ─── Payment arriving after expiry ────────────────────────────────────────

  describe('a payment that completes after the order expired', () => {
    it('expiry commits between the webhook claiming the attempt and confirming: no resurrection, payment refunded', async () => {
      const p = await unpaidOrder();
      const stale = await candidate(p);
      // The expiry step that writes: PaymentExpiryTask hands the stale candidate to it.
      const expire = async function (this: unknown, o: OrderDocument): Promise<void> {
        void this;
        const unpaid = (task as unknown as { unpaidOrders: UnpaidOrderService }).unpaidOrders;
        await unpaid.close(o._id, 'payment_window_ended');
      };
      const startSession = connection.startSession.bind(connection);
      // The webhook opens its transaction right after claiming the attempt:
      // run the expiry to completion at exactly that point.
      jest.spyOn(connection, 'startSession').mockImplementationOnce((async (...args: never[]) => {
        await expire.call(task, stale);
        const session = await startSession(...args);
        return session;
      }) as never);

      await pay(p);

      expect(await state(p)).toEqual(EXPIRY_WON_PAYMENT_REFUNDED);
    });

    it('expiry commits after the webhook read the order but before it claimed the attempt: payment refunded, not dropped', async () => {
      const p = await unpaidOrder();
      const beforeExpiry = await candidate(p);
      await expireFrom([await candidate(p)]);
      // The webhook's own order read happened before the expiry committed.
      jest.spyOn(orderModel, 'findById').mockResolvedValueOnce(beforeExpiry as never);

      await pay(p);

      expect(await state(p)).toEqual(EXPIRY_WON_PAYMENT_REFUNDED);
    });

    it('webhook reading the order after expiry takes the same refund path (unchanged)', async () => {
      const p = await unpaidOrder();
      await expireFrom([await candidate(p)]);

      await pay(p);

      expect(await state(p)).toEqual(EXPIRY_WON_PAYMENT_REFUNDED);
    });

    it('a repeated webhook for the refunded payment changes nothing', async () => {
      const p = await unpaidOrder();
      await expireFrom([await candidate(p)]);
      await pay(p);

      await pay(p);

      expect(await state(p)).toEqual(EXPIRY_WON_PAYMENT_REFUNDED);
    });
  });

  // ─── Truly simultaneous ───────────────────────────────────────────────────

  it('payment success and expiry at the same moment: always one consistent outcome', async () => {
    const outcomes = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const p = await unpaidOrder();
      const stale = await candidate(p);
      konnect.set(p.ref, 'completed');
      // The expiry step that writes: PaymentExpiryTask hands the stale candidate to it.
      const expire = async function (this: unknown, o: OrderDocument): Promise<void> {
        void this;
        const unpaid = (task as unknown as { unpaidOrders: UnpaidOrderService }).unpaidOrders;
        await unpaid.close(o._id, 'payment_window_ended');
      };

      await Promise.allSettled([webhook.handleOrderWebhook(p.ref), expire.call(task, stale)]);

      const after = await state(p);
      expect([PAID_WON, EXPIRY_WON_PAYMENT_REFUNDED]).toContainEqual(after);
      outcomes.add(String(after.status));
    }
    // Not asserted: which side wins is up to the server. Logged for the record.
    console.info(`simultaneous outcomes seen: ${[...outcomes].join(', ')}`);
  });

  // ─── Failure ──────────────────────────────────────────────────────────────

  it('a release the server rejects rolls the whole expiry back', async () => {
    // Second offer's counter is not a number: its $inc fails after the first
    // offer was already released inside the transaction.
    const p = await unpaidOrder({ offers: [2, 'n/a'] });

    await expireFrom([await candidate(p)]);

    expect(await state(p)).toEqual({
      status: OrderStatus.PENDING_PAYMENT,
      paymentStatus: 'pending',
      reserved: [2, 'n/a'],
      attempt: { status: 'pending', active: true },
      refunds: 0,
      sales: 0,
    });
  });
});
