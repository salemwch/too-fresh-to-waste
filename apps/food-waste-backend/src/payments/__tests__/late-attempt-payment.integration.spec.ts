/**
 * Captured payments that must not fulfil their order, on a real replica set.
 *
 * A retry supersedes the customer's earlier attempt, but the earlier checkout
 * can still be paid. That capture used to be dropped as "already claimed":
 * customer charged, no refund case. And refund cases were unique per order,
 * so a second captured payment on the same order got none, and an order with
 * one could not be cancelled-and-refunded at all.
 *
 * Every captured payment that will not fulfil its order is now reconciled
 * once: attempt 'anomalous' + a refund case keyed by its provider reference,
 * in one transaction. The order, its stock and the merchant's credit are only
 * ever moved by the one attempt that confirms it.
 *
 * Real code: KonnectOrderService (webhook, retry, refund request) and
 * PaymentExpiryTask. Konnect is mocked; createSaleRecords writes a marker in
 * the same transaction so a merchant credit is countable and a rollback
 * visible.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { BadRequestException } from '@nestjs/common';
import mongoose, { Connection, Model, Types, type ClientSession } from 'mongoose';

import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  applyRefundIndexScope,
  COLLECTION as REFUND_COLLECTION,
  planRefundIndexScope,
} from '../../../scripts/migrations/scope-refund-request-index';
import { PaymentAttemptSchema, type PaymentAttempt } from '../schemas/payment-attempt.schema';
import { RefundRequestSchema } from '../schemas/refund-request.schema';
import { KonnectOrderService } from '../services/konnect-order.service';
import { UnpaidOrderService } from '../services/unpaid-order.service';
import { PaymentExpiryTask } from '../tasks/payment-expiry.task';

const MONGO_URI = requireMongoTestUri();
const AMOUNT = 24;

describe('Late and stray captured payments - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let attemptModel: Model<PaymentAttempt>;
  let refundModel: Model<Record<string, unknown>>;
  let service: KonnectOrderService;
  let task: PaymentExpiryTask;

  /** What Konnect reports per reference. */
  const konnect = new Map<string, 'pending' | 'completed' | 'failed'>();
  let nextRef = 0;
  const konnectService = {
    getPaymentDetails: jest.fn(async (ref: string) => {
      const status = await Promise.resolve(konnect.get(ref) ?? 'pending');
      return { payment: { status, amount: AMOUNT * 1000, id: `kp-${ref}` } };
    }),
    initPayment: jest.fn(async () => {
      const paymentRef = await Promise.resolve(`retry-${++nextRef}-${Date.now()}`);
      return { payUrl: `https://pay.test/${paymentRef}`, paymentRef };
    }),
  };
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  /** An online order awaiting payment, with its first attempt open on Konnect. */
  const awaitingPayment = async (): Promise<{ orderId: Types.ObjectId; refA: string }> => {
    const orderId = new Types.ObjectId();
    const refA = `first-${orderId.toString()}`;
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
      paymentAttemptSequence: 1,
      paymentExpiresAt: new Date(Date.now() + 60_000),
      paymentSession: { provider: 'konnect', reference: refA, payUrl: `https://pay.test/${refA}` },
      items: [{ offerId: new Types.ObjectId(), quantity: 2 }],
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
      reference: refA,
      amount: AMOUNT,
      currency: 'TND',
      status: 'pending',
      active: true,
      // Already past its Konnect lifespan, so a retry opens a new session.
      providerExpiresAt: new Date(Date.now() - 60_000),
    } as never);
    return { orderId, refA };
  };

  const order = async (id: Types.ObjectId): Promise<OrderDocument> =>
    (await orderModel.findById(id)) as OrderDocument;

  /** The customer retries: the first attempt is superseded, a second opened. */
  const retry = async (id: Types.ObjectId): Promise<string> => {
    const { paymentRef } = await service.createRetrySession(await order(id), {
      firstName: 'Amel',
      lastName: 'Test',
      email: 'amel@test.local',
    });
    return paymentRef;
  };

  const captured = async (ref: string): Promise<void> => {
    konnect.set(ref, 'completed');
    await service.handleOrderWebhook(ref);
  };

  const ledger = async (id: Types.ObjectId) => {
    const o = await orderModel.findById(id).lean();
    const attempts = await attemptModel.find({ orderId: id }).sort({ attemptNumber: 1 }).lean();
    const refunds = await refundModel.find({ orderId: id }).sort({ createdAt: 1 }).lean();
    return {
      order: `${String(o?.status)}/${String(o?.paymentStatus)}`,
      attempts: attempts.map(a => a.status),
      refunds: refunds.map(r => `${String(r['reason'])}:${String(r['providerReference'])}`),
      sales: await connection.collection('sale_markers').countDocuments({ orderId: id }),
    };
  };

  // ─── Setup ────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `late_attempt_payment_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    attemptModel = connection.model(
      'PaymentAttempt',
      PaymentAttemptSchema,
    ) as unknown as Model<PaymentAttempt>;
    refundModel = connection.model('RefundRequest', RefundRequestSchema) as unknown as Model<
      Record<string, unknown>
    >;
    const offerModel = connection.model('Offer', new mongoose.Schema({}, { strict: false }));
    for (const m of [
      orderModel,
      attemptModel,
      refundModel,
      offerModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes(); // the per-payment unique index is part of the guarantee
    }
    await connection.createCollection('sale_markers');

    service = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(service, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      refundRequestModel: refundModel,
      konnectService,
      logger: noop(),
      mobileDeepLink: 'toofreshtowaste',
      orderWebhookUrl: 'https://api.test/webhook',
      paymentTimeoutMinutes: 15,
      // Retrying a payment is starting one, which obeys FEATURE_ONLINE_PAYMENT;
      // these scenarios are about online payments, so it is on.
      configService: {
        get: (key: string, fallback?: unknown) =>
          key === 'FEATURE_ONLINE_PAYMENT' ? 'true' : fallback,
      },
      createSaleRecords: async (o: OrderDocument, _a: unknown, session: ClientSession) => {
        await connection.collection('sale_markers').insertOne({ orderId: o._id }, { session });
      },
      // This suite is about refund cases. The wallet reversal has its own
      // suite, refund-wallet-reversal.integration.spec.ts (real wallets).
      saleFor: async () => {
        const none = await Promise.resolve(null);
        return none;
      },
      reverseLegacyPaymentBookings: async () => {
        await Promise.resolve();
      },
    });

    task = Object.create(PaymentExpiryTask.prototype) as PaymentExpiryTask;
    Object.assign(task, {
      connection,
      orderModel,
      offerModel,
      paymentAttemptModel: attemptModel,
      konnectService,
      konnectOrderService: service,
      // The real close (claim, attempts, stock back on sale).
      unpaidOrders: new UnpaidOrderService(
        connection,
        orderModel as never,
        offerModel as never,
        attemptModel as never,
        konnectService as never,
        service,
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

  // ─── The superseded attempt ───────────────────────────────────────────────

  describe('an earlier attempt captured after a retry replaced it', () => {
    it('is refunded, never fulfils the order, and the retry still can', async () => {
      const { orderId, refA } = await awaitingPayment();
      const refB = await retry(orderId);

      await captured(refA);

      expect(await ledger(orderId)).toEqual({
        order: 'pending_payment/pending',
        attempts: ['anomalous', 'pending'],
        refunds: [`anomalous_payment:${refA}`],
        sales: 0,
      });

      await captured(refB);

      expect(await ledger(orderId)).toEqual({
        order: 'reserved/paid',
        attempts: ['anomalous', 'paid'],
        refunds: [`anomalous_payment:${refA}`],
        sales: 1,
      });
    });

    it('arriving after the retry already paid: refunded as a late capture', async () => {
      const { orderId, refA } = await awaitingPayment();
      const refB = await retry(orderId);
      await captured(refB);

      await captured(refA);

      expect(await ledger(orderId)).toEqual({
        order: 'reserved/paid',
        attempts: ['anomalous', 'paid'],
        refunds: [`anomalous_payment:${refA}`],
        sales: 1,
      });
    });

    it('a retry while the first payment is being settled is refused, so nobody pays twice', async () => {
      const { orderId } = await awaitingPayment();
      await attemptModel.updateOne({ orderId }, { status: 'processing' });

      await expect(retry(orderId)).rejects.toBeInstanceOf(BadRequestException);

      expect(await attemptModel.countDocuments({ orderId })).toBe(1);
    });
  });

  // ─── Duplicates and order ─────────────────────────────────────────────────

  describe('duplicate and out-of-order webhooks', () => {
    it('repeated webhooks for every payment, in any order, reconcile each exactly once', async () => {
      const { orderId, refA } = await awaitingPayment();
      const refB = await retry(orderId);

      for (const ref of [refA, refB, refA, refB, refA]) {
        await captured(ref);
      }

      expect(await ledger(orderId)).toEqual({
        order: 'reserved/paid',
        attempts: ['anomalous', 'paid'],
        refunds: [`anomalous_payment:${refA}`],
        sales: 1,
      });
    });

    it('concurrent duplicates of the stray payment open one refund case', async () => {
      const { orderId, refA } = await awaitingPayment();
      await retry(orderId);
      konnect.set(refA, 'completed');

      await Promise.allSettled(
        Array.from({ length: 5 }, async () => {
          await service.handleOrderWebhook(refA);
        }),
      );

      expect(await refundModel.countDocuments({ providerReference: refA })).toBe(1);
      expect((await ledger(orderId)).attempts[0]).toBe('anomalous');
    });

    it('a duplicate of the paying webhook that read its attempt before the first committed refunds nothing', async () => {
      const { orderId, refA } = await awaitingPayment();
      const beforePayment = await attemptModel.findOne({ orderId });
      await captured(refA); // the first delivery pays the order
      // The duplicate's attempt read predates that commit: it saw 'pending'.
      jest.spyOn(attemptModel, 'findOne').mockResolvedValueOnce(beforePayment as never);

      await service.handleOrderWebhook(refA);

      expect(await ledger(orderId)).toEqual({
        order: 'reserved/paid',
        attempts: ['paid'],
        refunds: [],
        sales: 1,
      });
    });

    it('concurrent duplicates of the paying webhook credit the merchant once', async () => {
      const { orderId, refA } = await awaitingPayment();
      konnect.set(refA, 'completed');

      await Promise.allSettled(
        Array.from({ length: 5 }, async () => {
          await service.handleOrderWebhook(refA);
        }),
      );

      expect(await ledger(orderId)).toEqual({
        order: 'reserved/paid',
        attempts: ['paid'],
        refunds: [],
        sales: 1,
      });
    });
  });

  // ─── With expiry in the mix ───────────────────────────────────────────────

  it('stray, paying and expiry at the same moment: one consistent outcome, every capture accounted for', async () => {
    const outcomes = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const { orderId, refA } = await awaitingPayment();
      const refB = await retry(orderId);
      await orderModel.updateOne(
        { _id: orderId },
        { paymentExpiresAt: new Date(Date.now() - 1000) },
      );
      konnect.set(refA, 'completed');
      konnect.set(refB, 'completed');
      const stale = await order(orderId);
      // The expiry step that writes: PaymentExpiryTask hands the stale candidate to it.
      const expire = async function (this: unknown, o: OrderDocument): Promise<void> {
        void this;
        const unpaid = (task as unknown as { unpaidOrders: UnpaidOrderService }).unpaidOrders;
        await unpaid.close(o._id, 'payment_window_ended');
      };

      await Promise.allSettled([
        service.handleOrderWebhook(refA),
        service.handleOrderWebhook(refB),
        expire.call(task, stale),
      ]);

      const after = await ledger(orderId);
      // A always refunded; B either paid the order, or is refunded too.
      expect([
        {
          order: 'reserved/paid',
          attempts: ['anomalous', 'paid'],
          refunds: [`anomalous_payment:${refA}`],
          sales: 1,
        },
        {
          order: 'expired/failed',
          attempts: ['anomalous', 'anomalous'],
          refunds: [`anomalous_payment:${refA}`, `anomalous_payment:${refB}`].sort(),
          sales: 0,
        },
      ]).toContainEqual({ ...after, refunds: [...after.refunds].sort() });
      outcomes.add(after.order);
    }
    console.info(`outcomes seen: ${[...outcomes].join(', ')}`);
  });

  // ─── Refund failure and retry ─────────────────────────────────────────────

  it('a refund case that fails to write rolls the reconciliation back; the provider retry completes it once', async () => {
    const { orderId, refA } = await awaitingPayment();
    await retry(orderId);
    jest.spyOn(refundModel, 'findOneAndUpdate').mockImplementationOnce(() => {
      throw new Error('refund store unavailable');
    });

    await expect(captured(refA)).rejects.toThrow('refund store unavailable');
    // Rolled back: the attempt is not left 'anomalous' without its case.
    expect((await ledger(orderId)).attempts[0]).toBe('expired');
    expect(await refundModel.countDocuments({ orderId })).toBe(0);

    jest.restoreAllMocks();
    await captured(refA); // Konnect retries the webhook
    await captured(refA); // and again

    expect(await ledger(orderId)).toMatchObject({
      attempts: ['anomalous', 'pending'],
      refunds: [`anomalous_payment:${refA}`],
      sales: 0,
    });
  });

  // ─── Refund cases are per payment ─────────────────────────────────────────

  describe('refund cases are per payment, not per order', () => {
    it("a cancellation refund opens its own case beside a stray payment's", async () => {
      const { orderId, refA } = await awaitingPayment();
      const refB = await retry(orderId);
      await captured(refA);
      await captured(refB);

      const session = await connection.startSession();
      await session.withTransaction(async () => {
        await service.processRefundRequest(
          await order(orderId),
          new Types.ObjectId(),
          'consumer_cancel',
          session,
        );
      });
      await session.endSession();

      expect((await ledger(orderId)).refunds.sort()).toEqual(
        [`anomalous_payment:${refA}`, `consumer_cancel:${refB}`].sort(),
      );
    });

    it('the same payment can never be refunded twice', async () => {
      const { orderId, refA } = await awaitingPayment();
      await captured(refA);
      const refundOnce = async (): Promise<void> => {
        const session = await connection.startSession();
        try {
          await session.withTransaction(async () => {
            await service.processRefundRequest(
              await order(orderId),
              new Types.ObjectId(),
              'consumer_cancel',
              session,
            );
          });
        } finally {
          await session.endSession();
        }
      };

      await refundOnce();
      await expect(refundOnce()).rejects.toThrow(/E11000/);

      expect(await refundModel.countDocuments({ providerReference: refA })).toBe(1);
    });
  });

  // ─── The index migration ──────────────────────────────────────────────────

  describe('scope-refund-request-index migration', () => {
    const legacyDb = () => {
      const db = connection.useDb(`refund_index_legacy_${Date.now()}`).db;
      if (!db) {
        throw new Error('No database handle on the test connection.');
      }
      return db;
    };

    it('targets the collection the RefundRequest model actually uses', () => {
      // The schema names it explicitly; the default pluralisation is wrong.
      expect(REFUND_COLLECTION).toBe(refundModel.collection.collectionName);
      expect(REFUND_COLLECTION).toBe('refund_requests');
    });

    it('dry run reports the steps and changes nothing; execute applies them once', async () => {
      const db = legacyDb();
      const col = db.collection(REFUND_COLLECTION);
      await col.createIndex({ orderId: 1 }, { unique: true, name: 'orderId_1' });
      await col.insertOne({ orderId: new Types.ObjectId(), providerReference: 'p-1' });
      const before = (await col.indexes()).map(i => i.name).sort();

      const plan = await planRefundIndexScope(db);
      expect(plan).toEqual({
        steps: [
          'createIndex providerReference_1 (unique, partial)',
          'createIndex orderId_1_createdAt_-1',
          'dropIndex orderId_1',
        ],
        duplicates: [],
      });
      expect((await col.indexes()).map(i => i.name).sort()).toEqual(before);

      await applyRefundIndexScope(db);
      await applyRefundIndexScope(db); // idempotent

      expect((await col.indexes()).map(i => i.name).sort()).toEqual(
        ['_id_', 'orderId_1_createdAt_-1', 'providerReference_1'].sort(),
      );
      // Two cases for one order are now allowed; two for one payment are not.
      const orderId = new Types.ObjectId();
      await col.insertMany([
        { orderId, providerReference: 'p-2' },
        { orderId, providerReference: 'p-3' },
      ]);
      await expect(col.insertOne({ orderId, providerReference: 'p-2' })).rejects.toThrow(/E11000/);
      await db.dropDatabase();
    });

    it('refuses before touching anything when one payment already has two cases', async () => {
      const db = legacyDb();
      const col = db.collection(REFUND_COLLECTION);
      await col.insertMany([
        { orderId: new Types.ObjectId(), providerReference: 'dup' },
        { orderId: new Types.ObjectId(), providerReference: 'dup' },
      ]);
      const before = (await col.indexes()).map(i => i.name);

      await expect(applyRefundIndexScope(db)).rejects.toThrow(/more than one refund case/);

      expect((await col.indexes()).map(i => i.name)).toEqual(before);
      await db.dropDatabase();
    });
  });
});
