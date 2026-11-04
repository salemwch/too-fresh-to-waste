/**
 * Every outcome of an online payment, on a real replica set: what the app's
 * check after Konnect (POST /orders/:id/payment/check), the payment-window
 * expiry and the general order expiry each do with an order that is waiting
 * for its payment (owner rules, 2026-10-22):
 *
 * - succeeded: confirmed at once, `paidAt` = the moment it was verified;
 *   completed for the wrong amount: set aside for a refund and closed;
 * - still pending: the food stays held, nothing changes;
 * - failed (Konnect's fail page and Konnect answers anything but completed,
 *   including a status it does not document; or no Konnect page was ever
 *   opened): closed, the food goes back on sale;
 * - unknown (Konnect slow or unreachable): nothing is ever closed on it - the
 *   app keeps checking and expiry asks again;
 * - and the races between the app's check, the webhook and expiry.
 *
 * Real code: UnpaidOrderService, KonnectOrderService.handleOrderWebhook,
 * PaymentExpiryTask, OrdersService.updateExpiredOrders, releaseReservation and
 * the sold-out sync, on the real Order, Offer, PaymentAttempt and
 * RefundRequest schemas. Stubbed at the boundary only: Konnect's HTTP API (a
 * map of what it reports per payment) and createSaleRecords (a marker written
 * in the same transaction, so a rolled-back confirmation is visible).
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import mongoose, { Connection, Model, Types, type ClientSession } from 'mongoose';

import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrdersService } from '../../orders/order.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { PaymentAttemptSchema, type PaymentAttempt } from '../schemas/payment-attempt.schema';
import { RefundRequestSchema } from '../schemas/refund-request.schema';
import { KonnectOrderService } from '../services/konnect-order.service';
import { UnpaidOrderService } from '../services/unpaid-order.service';
import { PaymentExpiryTask } from '../tasks/payment-expiry.task';

const MONGO_URI = requireMongoTestUri();
const AMOUNT = 24; // TND: two bags at 12
const HELD = 2;

/** What Konnect answers for a payment: a status, or a thrown error (unreachable / timeout). */
type KonnectAnswer = 'completed' | 'pending' | 'expired' | 'weird' | Error | { amount: number };

describe('Online payment outcomes - against a real MongoDB replica set', () => {
  let connection: Connection;
  /** The cache the order stats read through, in memory: what closing an order clears is read back. */
  const cache = createMemoryStatsCache();
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<Record<string, unknown>>;
  let attemptModel: Model<PaymentAttempt>;
  let refundModel: Model<unknown>;
  let webhook: KonnectOrderService;
  let unpaid: UnpaidOrderService;
  let expiryTask: PaymentExpiryTask;
  let orders: OrdersService;

  const captureMessage = jest.fn();
  const konnect = new Map<string, KonnectAnswer>();
  const konnectService = {
    getPaymentDetails: jest.fn(async (ref: string) => {
      const answer = await Promise.resolve(konnect.get(ref) ?? 'pending');
      if (answer instanceof Error) {
        throw answer;
      }
      if (typeof answer === 'object') {
        return { payment: { status: 'completed', amount: answer.amount * 1000, id: `kp-${ref}` } };
      }
      return { payment: { status: answer, amount: AMOUNT * 1000, id: `kp-${ref}` } };
    }),
  };

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  interface Placed {
    orderId: Types.ObjectId;
    customerId: Types.ObjectId;
    offerId: Types.ObjectId;
    ref: string;
  }

  /**
   * An online order waiting for its payment, holding HELD bags of one offer.
   * `soldOut` makes this hold the offer's last stock (status SOLD_OUT).
   */
  const placed = async (
    opts: {
      deliveryMode?: 'pickup' | 'delivery';
      withSession?: boolean;
      paymentEndsInMs?: number;
      expiresInMs?: number;
      soldOut?: boolean;
      status?: OrderStatus;
      paymentStatus?: string;
    } = {},
  ): Promise<Placed> => {
    const orderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const ref = `ref-${orderId.toString()}`;
    await offerModel.collection.insertOne({
      _id: offerId,
      title: 'Surprise bag',
      totalQuantity: opts.soldOut ? HELD : 10,
      reservedQuantity: HELD,
      soldQuantity: 0,
      status: opts.soldOut ? 'sold_out' : 'active',
    } as never);
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId,
      merchantId: new Types.ObjectId(),
      establishmentId: new Types.ObjectId(),
      status: opts.status ?? OrderStatus.PENDING_PAYMENT,
      paymentStatus: opts.paymentStatus ?? 'pending',
      paymentProvider: 'konnect',
      paymentMethod: 'online',
      deliveryMode: opts.deliveryMode ?? 'pickup',
      paymentExpiresAt: new Date(Date.now() + (opts.paymentEndsInMs ?? 8 * 60_000)),
      expiresAt: new Date(Date.now() + (opts.expiresInMs ?? 3 * 60 * 60_000)),
      ...(opts.withSession === false
        ? {}
        : { paymentSession: { reference: ref, payUrl: 'https://pay.test', provider: 'konnect' } }),
      items: [{ offerId, quantity: HELD }],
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
    return { orderId, customerId, offerId, ref };
  };

  /** Everything a payment outcome can move, in one comparable object. */
  const state = async (p: Placed) => {
    const order = await orderModel.findById(p.orderId).lean();
    const attempt = await attemptModel.findOne({ orderId: p.orderId }).lean();
    const offer = await offerModel.collection.findOne({ _id: p.offerId });
    return {
      status: order?.status,
      paymentStatus: order?.paymentStatus,
      held: offer?.['reservedQuantity'],
      offer: offer?.['status'],
      attempt: attempt ? { status: attempt.status, active: attempt.active } : null,
      refunds: await refundModel.countDocuments({ orderId: p.orderId }),
      sales: await connection.collection('sale_markers').countDocuments({ orderId: p.orderId }),
    };
  };

  const check = async (p: Placed, outcome?: 'failed'): Promise<void> => {
    await unpaid.checkOrderPayment(p.orderId.toString(), p.customerId.toString(), outcome);
  };

  const WAITING = {
    status: OrderStatus.PENDING_PAYMENT,
    paymentStatus: 'pending',
    held: HELD,
    offer: 'active',
    attempt: { status: 'pending', active: true },
    refunds: 0,
    sales: 0,
  };
  const CONFIRMED_PICKUP = {
    status: OrderStatus.RESERVED,
    paymentStatus: 'paid',
    held: HELD, // still held for the customer until pickup
    offer: 'active',
    attempt: { status: 'paid', active: false },
    refunds: 0,
    sales: 1,
  };
  const CLOSED_BACK_ON_SALE = {
    status: OrderStatus.EXPIRED,
    paymentStatus: 'failed',
    held: 0,
    offer: 'active',
    attempt: { status: 'expired', active: false },
    refunds: 0,
    sales: 0,
  };
  const CLOSED_THEN_PAID_REFUNDED = {
    status: OrderStatus.EXPIRED,
    paymentStatus: 'failed',
    held: 0,
    offer: 'active',
    attempt: { status: 'anomalous', active: false },
    refunds: 1,
    sales: 0,
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `payment_check_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<
      Record<string, unknown>
    >;
    attemptModel = connection.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<PaymentAttempt>;
    refundModel = connection.model(
      'RefundRequest',
      RefundRequestSchema,
    ) as unknown as Model<unknown>;
    for (const m of [orderModel, attemptModel, refundModel] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }
    await offerModel.createCollection();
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

    unpaid = new UnpaidOrderService(
      connection,
      orderModel as never,
      offerModel as never,
      attemptModel as never,
      konnectService as never,
      webhook,
      cache as never,
    );
    Object.assign(unpaid, { logger: noop() });

    expiryTask = new PaymentExpiryTask(
      orderModel as never,
      konnectService as never,
      unpaid,
      {
        runExclusive: async (_n: string, _t: number, fn: () => Promise<void>) => {
          await fn();
        },
      } as never,
      { captureMessage } as never,
    );
    Object.assign(expiryTask, { logger: noop() });

    // Only what updateExpiredOrders reads.
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      logger: noop(),
      appLogger: noop(),
    });
  }, 60_000);

  beforeEach(async () => {
    konnect.clear();
    captureMessage.mockClear();
    konnectService.getPaymentDetails.mockClear();
    for (const name of ['orders', 'offers', 'paymentattempts', 'refund_requests', 'sale_markers']) {
      await connection.collection(name).deleteMany({});
    }
    await refundModel.deleteMany({});
    await attemptModel.deleteMany({});
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── The app's check after Konnect ────────────────────────────────────────

  describe('succeeded', () => {
    it('a pickup order is confirmed at once: RESERVED, paid, one sale, the food still held', async () => {
      const p = await placed();
      konnect.set(p.ref, 'completed');
      await check(p);
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it('a delivery order is confirmed as CONFIRMED', async () => {
      const p = await placed({ deliveryMode: 'delivery' });
      konnect.set(p.ref, 'completed');
      await check(p);
      expect((await state(p)).status).toBe(OrderStatus.CONFIRMED);
    });

    it('paidAt is the moment the payment was verified: the 30-minute cancel window starts then', async () => {
      const p = await placed();
      konnect.set(p.ref, 'completed');
      const before = Date.now();
      await check(p);
      const after = Date.now();
      const paidAt = (await orderModel.findById(p.orderId).lean())?.paidAt?.getTime() ?? 0;
      expect(paidAt).toBeGreaterThanOrEqual(before);
      expect(paidAt).toBeLessThanOrEqual(after);
    });

    it("Konnect's fail page, but Konnect says completed: the payment wins, nothing is released", async () => {
      const p = await placed();
      konnect.set(p.ref, 'completed');
      await check(p, 'failed');
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it('checked twice (or by two screens): confirmed once, one sale', async () => {
      const p = await placed();
      konnect.set(p.ref, 'completed');
      await check(p);
      await check(p);
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it('the check and the webhook at the same moment: confirmed once, one sale', async () => {
      const p = await placed();
      konnect.set(p.ref, 'completed');
      await Promise.allSettled([check(p), webhook.handleOrderWebhook(p.ref), check(p)]);
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it('completed for the wrong amount: never confirmed, set aside for a refund, and the order closed so the food goes back on sale', async () => {
      const p = await placed();
      konnect.set(p.ref, { amount: AMOUNT - 1 });
      await check(p);
      expect(await state(p)).toEqual(CLOSED_THEN_PAID_REFUNDED);
      expect((await orderModel.findById(p.orderId).lean())?.cancellationReason).toBe(
        'Payment amount did not match the order',
      );
    });

    it('a settlement that fails (database error) answers normally and leaves the order as it was', async () => {
      const p = await placed();
      konnect.set(p.ref, 'completed');
      const spy = jest
        .spyOn(webhook, 'handleOrderWebhook')
        .mockRejectedValueOnce(new Error('WriteConflict'));
      try {
        await expect(check(p)).resolves.toBeUndefined();
      } finally {
        spy.mockRestore();
      }
      expect(await state(p)).toEqual(WAITING);
      await check(p); // the next check confirms it
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it('a close that fails (database error) on the fail page answers normally and leaves the order as it was', async () => {
      const p = await placed();
      const spy = jest.spyOn(unpaid, 'close').mockRejectedValueOnce(new Error('WriteConflict'));
      try {
        await expect(check(p, 'failed')).resolves.toBeUndefined();
      } finally {
        spy.mockRestore();
      }
      expect(await state(p)).toEqual(WAITING);
    });
  });

  describe('still pending', () => {
    it('no outcome: the food stays held and nothing changes', async () => {
      const p = await placed();
      konnect.set(p.ref, 'pending');
      await check(p);
      expect(await state(p)).toEqual(WAITING);
    });

    it('checked again and again while pending: still nothing changes', async () => {
      const p = await placed();
      for (let i = 0; i < 5; i++) {
        await check(p);
      }
      expect(await state(p)).toEqual(WAITING);
      expect(konnectService.getPaymentDetails).toHaveBeenCalledTimes(5);
    });

    it('pending, then completed on a later check: confirmed then', async () => {
      const p = await placed();
      await check(p);
      expect(await state(p)).toEqual(WAITING);
      konnect.set(p.ref, 'completed');
      await check(p);
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });
  });

  describe('failed', () => {
    const figuresOf = async (p: Placed) => {
      const o = await orderModel.findById(p.orderId).lean();
      return [o?.merchantId, o?.establishmentId, o?.customerId] as Types.ObjectId[];
    };

    it('a closed order clears the cached figures of its merchant, its point and its customer', async () => {
      const p = await placed();
      const ids = await figuresOf(p);
      cache.seedStats(...ids);
      konnect.set(p.ref, 'pending');

      await check(p, 'failed');

      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
      expect(ids.map(cache.hasStats)).toEqual([false, false, false]);
    });

    it('an order left waiting keeps the cached figures', async () => {
      const p = await placed();
      const ids = await figuresOf(p);
      cache.seedStats(...ids);
      konnect.set(p.ref, 'pending');

      await check(p);

      expect(ids.map(cache.hasStats)).toEqual([true, true, true]);
    });

    it("Konnect's fail page and Konnect says not completed: closed, the food back on sale", async () => {
      const p = await placed();
      konnect.set(p.ref, 'pending');
      await check(p, 'failed');
      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
      const order = await orderModel.findById(p.orderId).lean();
      expect(order?.cancellationReason).toBe('Payment did not go through');
      expect(order?.expiredAt).toBeInstanceOf(Date);
    });

    it('the last bags were held: the SOLD_OUT offer is open again for other families', async () => {
      const p = await placed({ soldOut: true });
      expect((await state(p)).offer).toBe('sold_out');
      await check(p, 'failed');
      expect(await state(p)).toMatchObject({ held: 0, offer: 'active' });
    });

    it('reported twice, or by two screens at once: the stock is released once', async () => {
      const p = await placed();
      await Promise.allSettled([check(p, 'failed'), check(p, 'failed')]);
      await check(p, 'failed');
      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
    });

    it('a payment that completes after all, once the order is closed: never resurrected, refunded', async () => {
      const p = await placed();
      await check(p, 'failed');
      konnect.set(p.ref, 'completed');
      await webhook.handleOrderWebhook(p.ref);
      await check(p); // the app checking again changes nothing
      expect(await state(p)).toEqual(CLOSED_THEN_PAID_REFUNDED);
    });

    it('no Konnect page was ever opened (init failed): a reported failure closes it without asking Konnect', async () => {
      const p = await placed({ withSession: false });
      await check(p, 'failed');
      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });

    it('no Konnect page and no failure reported: left for the payment window to end', async () => {
      const p = await placed({ withSession: false });
      await check(p);
      expect(await state(p)).toEqual(WAITING);
      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });
  });

  describe('unknown: slowness is never a failure', () => {
    it.each([
      ['a timeout', new Error('timeout of 8000ms exceeded')],
      ['a network error', new Error('ECONNRESET')],
      ['a Konnect 500', new Error('Request failed with status code 500')],
    ])('%s with no outcome: nothing changes', async (_label, error) => {
      const p = await placed();
      konnect.set(p.ref, error);
      await check(p);
      expect(await state(p)).toEqual(WAITING);
    });

    it('Konnect unreachable even with the fail page reported: nothing is closed - it may have gone through', async () => {
      const p = await placed();
      konnect.set(p.ref, new Error('timeout of 8000ms exceeded'));
      await check(p, 'failed');
      expect(await state(p)).toEqual(WAITING);
    });

    it('unreachable, then it answers completed: confirmed', async () => {
      const p = await placed();
      konnect.set(p.ref, new Error('ECONNRESET'));
      await check(p);
      konnect.set(p.ref, 'completed');
      await check(p);
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it.each(['expired', 'weird'] as const)(
      'an answer other than completed (%s) is "not completed": kept with no outcome, closed with the fail page',
      async status => {
        const kept = await placed();
        konnect.set(kept.ref, status);
        await check(kept);
        expect(await state(kept)).toEqual(WAITING);

        const closed = await placed();
        konnect.set(closed.ref, status);
        await check(closed, 'failed');
        expect(await state(closed)).toEqual(CLOSED_BACK_ON_SALE);
      },
    );
  });

  describe('orders that are not waiting for a payment', () => {
    it.each([
      ['paid', { status: OrderStatus.RESERVED, paymentStatus: 'paid' }],
      ['expired', { status: OrderStatus.EXPIRED, paymentStatus: 'failed' }],
      ['cancelled', { status: OrderStatus.CANCELLED, paymentStatus: 'pending' }],
      ['picked up', { status: OrderStatus.PICKED_UP, paymentStatus: 'paid' }],
    ] as const)('%s: left exactly as it is, Konnect not even asked', async (_label, shape) => {
      const p = await placed(shape);
      konnect.set(p.ref, 'completed');
      const before = await state(p);
      await check(p, 'failed');
      expect(await state(p)).toEqual(before);
      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });

    it('an order paid but still marked PENDING_PAYMENT is not touched (the paid flag wins)', async () => {
      const p = await placed({ paymentStatus: 'paid' });
      await check(p, 'failed');
      expect((await state(p)).held).toBe(HELD);
      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });
  });

  describe('who may check', () => {
    it("someone else's order: 403, nothing changes, Konnect not asked", async () => {
      const p = await placed();
      const before = await state(p);
      const error = await unpaid
        .checkOrderPayment(p.orderId.toString(), new Types.ObjectId().toString(), 'failed')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'ACCESS_DENIED' });
      expect(await state(p)).toEqual(before);
      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });

    it('an order that does not exist: 404', async () => {
      const error = await unpaid
        .checkOrderPayment(new Types.ObjectId().toString(), new Types.ObjectId().toString())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'ORDER_NOT_FOUND' });
    });
  });

  // ─── The payment window ends ──────────────────────────────────────────────

  describe('the payment window ends (PaymentExpiryTask)', () => {
    it('Konnect says not completed: closed, the food back on sale, the SOLD_OUT offer reopened', async () => {
      const p = await placed({ paymentEndsInMs: -60_000, soldOut: true });
      await expiryTask.handlePaymentExpiry();
      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
      expect((await orderModel.findById(p.orderId).lean())?.cancellationReason).toBe(
        'Payment not completed in time',
      );
    });

    it('Konnect unreachable: nothing closed, the food stays held; the next run closes it once Konnect answers', async () => {
      const p = await placed({ paymentEndsInMs: -60_000 });
      konnect.set(p.ref, new Error('timeout of 8000ms exceeded'));
      await expiryTask.handlePaymentExpiry();
      expect(await state(p)).toEqual(WAITING);

      konnect.set(p.ref, 'pending');
      await expiryTask.handlePaymentExpiry();
      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
    });

    it('Konnect says completed: confirmed instead of closed', async () => {
      const p = await placed({ paymentEndsInMs: -60_000 });
      konnect.set(p.ref, 'completed');
      await expiryTask.handlePaymentExpiry();
      expect(await state(p)).toEqual(CONFIRMED_PICKUP);
    });

    it('still inside the window: untouched, Konnect not asked', async () => {
      const p = await placed({ paymentEndsInMs: 5 * 60_000 });
      await expiryTask.handlePaymentExpiry();
      expect(await state(p)).toEqual(WAITING);
      expect(konnectService.getPaymentDetails).not.toHaveBeenCalled();
    });

    it("the app's fail-page check and the expiry at the same moment: closed once", async () => {
      const p = await placed({ paymentEndsInMs: -60_000 });
      await Promise.allSettled([check(p, 'failed'), expiryTask.handlePaymentExpiry()]);
      expect(await state(p)).toEqual(CLOSED_BACK_ON_SALE);
    });

    it('a close that arrives after the payment was marked paid writes nothing, even if the status lags', async () => {
      // The caller read the order before the payment landed; the claim is
      // what stops the close, not the caller's earlier read.
      const p = await placed({ paymentStatus: 'paid' });
      const before = await state(p);
      await expect(unpaid.close(p.orderId, 'payment_window_ended')).resolves.toBe(false);
      expect(await state(p)).toEqual(before);
    });

    it('a completed payment for the wrong amount: set aside for a refund and the order closed', async () => {
      const p = await placed({ paymentEndsInMs: -60_000 });
      konnect.set(p.ref, { amount: AMOUNT + 5 });
      await expiryTask.handlePaymentExpiry();
      expect(await state(p)).toEqual(CLOSED_THEN_PAID_REFUNDED);
    });

    it('completed on Konnect but no attempt matches the reference: kept, stamped, never closed', async () => {
      const p = await placed({ paymentEndsInMs: -60_000 });
      await attemptModel.deleteMany({ orderId: p.orderId });
      konnect.set(p.ref, 'completed');
      await expiryTask.handlePaymentExpiry();
      const after = await state(p);
      expect(after).toMatchObject({ status: OrderStatus.PENDING_PAYMENT, held: HELD, sales: 0 });
      expect((await orderModel.findById(p.orderId).lean())?.paymentCheckedAt).toBeInstanceOf(Date);
      expect(captureMessage).not.toHaveBeenCalled(); // its expiry has not passed
    });

    it('one order failing to close does not stop the others in the run', async () => {
      const first = await placed({ paymentEndsInMs: -2 * 60_000 });
      const second = await placed({ paymentEndsInMs: -60_000 });
      const real = unpaid.close.bind(unpaid);
      const spy = jest.spyOn(unpaid, 'close').mockImplementation(async (id, reason) => {
        if (id.equals(first.orderId)) {
          throw new Error('WriteConflict');
        }
        const closed = await real(id, reason);
        return closed;
      });
      try {
        await expiryTask.handlePaymentExpiry();
      } finally {
        spy.mockRestore();
      }
      expect(await state(first)).toEqual(WAITING);
      expect(await state(second)).toEqual(CLOSED_BACK_ON_SALE);
    });

    describe('Konnect keeps failing on an order', () => {
      it('is never closed, and one alert is raised once its own expiry has passed - not on every run', async () => {
        const p = await placed({ paymentEndsInMs: -60 * 60_000, expiresInMs: -60_000 });
        konnect.set(p.ref, new Error('Request failed with status code 404'));

        await expiryTask.handlePaymentExpiry();
        await expiryTask.handlePaymentExpiry();
        await expiryTask.handlePaymentExpiry();

        expect(await state(p)).toEqual(WAITING);
        expect(captureMessage).toHaveBeenCalledTimes(1);
        expect(captureMessage).toHaveBeenCalledWith(
          expect.stringContaining(p.orderId.toString()),
          'error',
          expect.anything(),
          ['payment-unresolved-past-expiry'],
        );
      });

      it('no alert while the order can still be collected', async () => {
        const p = await placed({ paymentEndsInMs: -60_000 });
        konnect.set(p.ref, new Error('ECONNRESET'));
        await expiryTask.handlePaymentExpiry();
        expect(await state(p)).toEqual(WAITING);
        expect(captureMessage).not.toHaveBeenCalled();
      });

      it('an order checked before its expiry and failing after it raises the alert then', async () => {
        const p = await placed({ paymentEndsInMs: -60_000 });
        konnect.set(p.ref, new Error('ECONNRESET'));
        await expiryTask.handlePaymentExpiry();
        expect(captureMessage).not.toHaveBeenCalled();
        // The order expires just after that first check (as if the clock
        // moved past its expiry between two runs).
        const firstCheck = (await orderModel.findById(p.orderId).lean())?.paymentCheckedAt;
        expect(firstCheck).toBeInstanceOf(Date);
        await orderModel.updateOne(
          { _id: p.orderId },
          { $set: { expiresAt: new Date((firstCheck as Date).getTime() + 1) } },
        );
        await new Promise(resolve => setTimeout(resolve, 5));
        await expiryTask.handlePaymentExpiry();
        expect(captureMessage).toHaveBeenCalledTimes(1);
        await expiryTask.handlePaymentExpiry();
        expect(captureMessage).toHaveBeenCalledTimes(1); // and only once
      });

      it('goes to the back of the queue: 50 stuck orders cannot starve the next one', async () => {
        const stuck: Placed[] = [];
        for (let i = 0; i < 50; i++) {
          const s = await placed({ paymentEndsInMs: -(60 + i) * 60_000 });
          konnect.set(s.ref, new Error('Request failed with status code 404'));
          stuck.push(s);
        }
        // Expired most recently, so it sorts after every stuck one.
        const next = await placed({ paymentEndsInMs: -60_000 });

        await expiryTask.handlePaymentExpiry(); // the 50 stuck ones fill the batch
        expect(await state(next)).toEqual(WAITING);
        await expiryTask.handlePaymentExpiry(); // never checked, so first now
        expect(await state(next)).toEqual(CLOSED_BACK_ON_SALE);
        expect(await state(stuck[0] as Placed)).toEqual(WAITING);
      });
    });
  });

  // ─── The general order expiry ─────────────────────────────────────────────

  describe('the general order expiry (OrdersService.updateExpiredOrders)', () => {
    it('never closes an order still waiting for its payment, even past its expiry time', async () => {
      const p = await placed({ paymentEndsInMs: -60 * 60_000, expiresInMs: -60_000 });
      konnect.set(p.ref, new Error('Konnect down'));
      await orders.updateExpiredOrders();
      expect(await state(p)).toEqual(WAITING);
    });

    it('still expires a paid order nobody collected (unchanged behaviour)', async () => {
      const p = await placed({
        status: OrderStatus.RESERVED,
        paymentStatus: 'paid',
        expiresInMs: -60_000,
      });
      await orders.updateExpiredOrders();
      expect(await state(p)).toMatchObject({ status: OrderStatus.EXPIRED, held: 0 });
    });
  });
});
