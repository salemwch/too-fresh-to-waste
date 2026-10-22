/**
 * What a refund and a pickup do to the merchant's wallet, on a real replica set.
 *
 * A payment credits the merchant's `pendingBalance` with a SALE row (pickup
 * only). Two things later move that money, and both must mirror the SALE row,
 * never the order: callers pass the order plain or populated, the shop may have
 * been deleted since, and the SALE may predate the current commission model.
 *
 * - KonnectOrderService.processRefundRequest: reverses the SALE (REFUND row,
 *   pending down by exactly the SALE amount), reverses legacy revenue rows, and
 *   opens the refund case - all in the caller's transaction.
 * - KonnectOrderService.processPickupConfirmation: moves the SALE amount out of
 *   pending and the merchant's share into available.
 *
 * Real code and real collections throughout; nothing about the wallet is
 * stubbed. Each case asserts the balances and rows the money left behind.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types, type ClientSession } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { MerchantWalletSchema } from '../schemas/merchant-wallet.schema';
import { PaymentAttemptSchema } from '../schemas/payment-attempt.schema';
import { PlatformTransactionSchema } from '../schemas/platform-transaction.schema';
import { RefundRequestSchema } from '../schemas/refund-request.schema';
import { WalletTransactionSchema } from '../schemas/wallet-transaction.schema';
import { KonnectOrderService } from '../services/konnect-order.service';

const MONGO_URI = requireMongoTestUri();
const SUBTOTAL = 12;
// Differs from the subtotal so a case opened for the wrong amount shows.
const TOTAL = 13.5;
/** What every wallet starts with, so a reversal on the wrong wallet shows. */
const OPENING_PENDING = 100;

describe('Refund and pickup wallet moves - against a real MongoDB replica set', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let walletModel: Model<Record<string, unknown>>;
  let walletTxModel: Model<Record<string, unknown>>;
  let platformTxModel: Model<Record<string, unknown>>;
  let attemptModel: Model<Record<string, unknown>>;
  let refundModel: Model<Record<string, unknown>>;
  let konnect: KonnectOrderService;

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  interface Paid {
    orderId: Types.ObjectId;
    orderNumber: string;
    establishmentId: Types.ObjectId;
    merchantId: Types.ObjectId;
    /** The paid attempt's reference. */
    paidRef: string;
    /** The order's payment session reference: a retry leaves it different. */
    sessionRef: string;
  }

  /**
   * An order paid online, with its paid attempt and - for a pickup - the SALE
   * row and wallet credit createSaleRecords writes. `saleAmount` overrides the
   * credited amount to model a SALE from an older commission model.
   */
  const paidOrder = async (
    opts: {
      deliveryMode?: 'pickup' | 'delivery';
      saleAmount?: number | null;
      wallet?: boolean;
      establishmentId?: Types.ObjectId;
      merchantId?: Types.ObjectId;
      paidAttempt?: boolean;
      sessionReference?: boolean;
    } = {},
  ): Promise<Paid> => {
    const orderId = new Types.ObjectId();
    const orderNumber = `ORD-${orderId.toString().slice(-8)}`;
    const establishmentId = opts.establishmentId ?? new Types.ObjectId();
    const merchantId = opts.merchantId ?? new Types.ObjectId();
    const paidRef = `paid-${orderId.toString()}`;
    const sessionRef = `session-${orderId.toString()}`;
    const deliveryMode = opts.deliveryMode ?? 'pickup';

    await connection
      .collection('establishments')
      .updateOne(
        { _id: establishmentId },
        { $setOnInsert: { name: 'Patisserie Test', ownerId: merchantId } },
        { upsert: true },
      );
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber,
      customerId: new Types.ObjectId(),
      merchantId,
      establishmentId,
      status: OrderStatus.CONFIRMED,
      deliveryMode,
      paymentStatus: 'paid',
      paymentProvider: 'konnect',
      ...(opts.sessionReference === false
        ? {}
        : {
            paymentSession: {
              provider: 'konnect',
              reference: sessionRef,
              payUrl: `https://pay.test/${sessionRef}`,
            },
          }),
      pricing: {
        subtotal: SUBTOTAL,
        discountAmount: 0,
        taxAmount: 1.5,
        deliveryFee: 0,
        total: TOTAL,
        currency: 'TND',
      },
      // Unique per order on the schema.
      pickupDetails: {
        pickupCode: orderId.toString().slice(-6),
        qrCode: `QR-${orderId.toString()}`,
      },
      createdAt: new Date(),
    } as never);
    if (opts.paidAttempt !== false) {
      await attemptModel.collection.insertOne({
        orderId,
        attemptNumber: 1,
        provider: 'konnect',
        reference: paidRef,
        amount: TOTAL,
        currency: 'TND',
        status: 'paid',
        active: false,
      } as never);
    }
    if (opts.wallet !== false) {
      await walletModel.collection.updateOne(
        { establishmentId },
        {
          $setOnInsert: {
            merchantId,
            pendingBalance: OPENING_PENDING,
            availableBalance: 0,
            currency: 'TND',
          },
        },
        { upsert: true },
      );
    }
    const saleAmount = opts.saleAmount === undefined ? SUBTOTAL : opts.saleAmount;
    if (deliveryMode === 'pickup' && saleAmount !== null) {
      await walletTxModel.collection.insertOne({
        establishmentId,
        merchantId,
        orderId,
        type: 'SALE',
        status: 'COMPLETED',
        amount: saleAmount,
        currency: 'TND',
        reference: `SALE-${orderNumber}`,
      } as never);
      await walletModel.collection.updateOne(
        { establishmentId },
        { $inc: { pendingBalance: saleAmount } },
      );
    }
    return { orderId, orderNumber, establishmentId, merchantId, paidRef, sessionRef };
  };

  /** The order the way OrdersService.cancel hands it over: populated. */
  const populated = async (p: Paid): Promise<OrderDocument> => {
    const order = await orderModel.findById(p.orderId).populate('establishmentId');
    if (order === null) {
      throw new Error('fixture order missing');
    }
    return order;
  };

  const plain = async (p: Paid): Promise<OrderDocument> => {
    const order = await orderModel.findById(p.orderId);
    if (order === null) {
      throw new Error('fixture order missing');
    }
    return order;
  };

  const inTransaction = async (work: (session: ClientSession) => Promise<void>): Promise<void> => {
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await work(session);
      });
    } finally {
      await session.endSession();
    }
  };

  const refund = async (
    order: OrderDocument,
    reason: 'consumer_cancel' | 'merchant_cancel' = 'consumer_cancel',
  ): Promise<void> => {
    const requestedBy = new Types.ObjectId();
    await inTransaction(async session => {
      await konnect.processRefundRequest(order, requestedBy, reason, session);
    });
  };

  const walletOf = async (establishmentId: Types.ObjectId) => {
    const wallet = await walletModel.collection.findOne({ establishmentId });
    return wallet === null
      ? null
      : {
          pending: wallet['pendingBalance'] as number,
          available: wallet['availableBalance'] as number,
        };
  };

  const refundRowsOf = async (orderId: Types.ObjectId) => {
    const rows = await walletTxModel.collection.find({ orderId, type: 'REFUND' }).toArray();
    return rows;
  };

  // ─── Setup ────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `refund_wallet_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    walletModel = connection.model('MerchantWallet', MerchantWalletSchema) as unknown as Model<
      Record<string, unknown>
    >;
    walletTxModel = connection.model(
      'WalletTransaction',
      WalletTransactionSchema,
    ) as unknown as Model<Record<string, unknown>>;
    platformTxModel = connection.model(
      'PlatformTransaction',
      PlatformTransactionSchema,
    ) as unknown as Model<Record<string, unknown>>;
    attemptModel = connection.model('PaymentAttempt', PaymentAttemptSchema) as unknown as Model<
      Record<string, unknown>
    >;
    refundModel = connection.model('RefundRequest', RefundRequestSchema) as unknown as Model<
      Record<string, unknown>
    >;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);

    for (const m of [
      orderModel,
      walletModel,
      walletTxModel,
      platformTxModel,
      attemptModel,
      refundModel,
      establishmentModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    konnect = Object.create(KonnectOrderService.prototype) as KonnectOrderService;
    Object.assign(konnect, {
      connection,
      orderModel,
      paymentAttemptModel: attemptModel,
      walletModel,
      walletTxModel,
      platformTxModel,
      establishmentModel,
      refundRequestModel: refundModel,
      logger: noop(),
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── Refund: the SALE reversal ────────────────────────────────────────────

  describe('a refund of a paid pickup order', () => {
    it.each(['consumer_cancel', 'merchant_cancel'] as const)(
      '%s: takes exactly the SALE back out of pending and records it',
      async reason => {
        const p = await paidOrder();
        expect(await walletOf(p.establishmentId)).toEqual({
          pending: OPENING_PENDING + SUBTOTAL,
          available: 0,
        });

        await refund(await populated(p), reason);

        expect(await walletOf(p.establishmentId)).toEqual({
          pending: OPENING_PENDING,
          available: 0,
        });
        const rows = await refundRowsOf(p.orderId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          type: 'REFUND',
          status: 'CREATED',
          amount: -SUBTOTAL,
          currency: 'TND',
          reference: `REFUND-${p.orderNumber}`,
          notes: `${reason}: reversal of SALE-${p.orderNumber}`,
        });
      },
    );

    it('stores plain ids on the REFUND row although the order arrived populated', async () => {
      const p = await paidOrder();
      const order = await populated(p);
      // The precondition that made the old code wrong: the field is an object.
      expect(order.establishmentId).not.toBeInstanceOf(Types.ObjectId);

      await refund(order);

      const [row] = await refundRowsOf(p.orderId);
      expect(row?.['establishmentId']).toBeInstanceOf(Types.ObjectId);
      expect(row?.['merchantId']).toBeInstanceOf(Types.ObjectId);
      expect((row?.['establishmentId'] as Types.ObjectId).equals(p.establishmentId)).toBe(true);
      expect((row?.['merchantId'] as Types.ObjectId).equals(p.merchantId)).toBe(true);
      expect((row?.['orderId'] as Types.ObjectId).equals(p.orderId)).toBe(true);
    });

    it('works the same with a plain (unpopulated) order', async () => {
      const p = await paidOrder();

      await refund(await plain(p));

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      expect(await refundRowsOf(p.orderId)).toHaveLength(1);
    });

    it('reverses on the SALE wallet after the shop was deleted (order.establishmentId gone)', async () => {
      const p = await paidOrder();
      await connection.collection('establishments').deleteOne({ _id: p.establishmentId });
      const order = await populated(p);
      expect(order.establishmentId).toBeNull();

      await refund(order);

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      const [row] = await refundRowsOf(p.orderId);
      expect((row?.['establishmentId'] as Types.ObjectId).equals(p.establishmentId)).toBe(true);
    });

    it('reverses the amount the SALE credited, not a recomputed share of the subtotal', async () => {
      // A SALE written under the old 81% model: 12 * 0.81.
      const p = await paidOrder({ saleAmount: 9.72 });

      await refund(await populated(p));

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      const [row] = await refundRowsOf(p.orderId);
      expect(row?.['amount']).toBe(-9.72);
    });

    it('moves only this order: another order on the same wallet keeps its credit', async () => {
      const first = await paidOrder();
      const second = await paidOrder({
        establishmentId: first.establishmentId,
        merchantId: first.merchantId,
      });
      expect((await walletOf(first.establishmentId))?.pending).toBe(OPENING_PENDING + 2 * SUBTOTAL);

      await refund(await populated(first));

      expect((await walletOf(first.establishmentId))?.pending).toBe(OPENING_PENDING + SUBTOTAL);
      expect(await refundRowsOf(first.orderId)).toHaveLength(1);
      expect(await refundRowsOf(second.orderId)).toHaveLength(0);
    });

    it('leaves every other merchant wallet untouched', async () => {
      const bystander = await paidOrder();
      const p = await paidOrder();

      await refund(await populated(p));

      expect(await walletOf(bystander.establishmentId)).toEqual({
        pending: OPENING_PENDING + SUBTOTAL,
        available: 0,
      });
    });

    it('opens the refund case for the order total, keyed by the paid attempt', async () => {
      const p = await paidOrder();

      await refund(await populated(p), 'merchant_cancel');

      const cases = await refundModel.collection.find({ orderId: p.orderId }).toArray();
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        reason: 'merchant_cancel',
        amount: TOTAL,
        currency: 'TND',
        providerReference: p.paidRef,
        status: 'pending',
      });
    });

    it('falls back to the order payment session when no paid attempt exists', async () => {
      const p = await paidOrder({ paidAttempt: false });

      await refund(await populated(p));

      const found = await refundModel.collection.findOne({ orderId: p.orderId });
      expect(found?.['providerReference']).toBe(p.sessionRef);
    });

    it('opens a case with no provider reference when neither exists', async () => {
      const p = await paidOrder({ paidAttempt: false, sessionReference: false });

      await refund(await populated(p));

      const found = await refundModel.collection.findOne({ orderId: p.orderId });
      expect(found).not.toBeNull();
      expect(found).not.toHaveProperty('providerReference');
    });
  });

  describe('a refund with nothing credited to reverse', () => {
    it('a delivery order (no SALE row): no wallet move, no REFUND row, the case still opens', async () => {
      const p = await paidOrder({ deliveryMode: 'delivery' });
      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);

      await refund(await populated(p));

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      expect(await refundRowsOf(p.orderId)).toHaveLength(0);
      expect(await refundModel.collection.countDocuments({ orderId: p.orderId })).toBe(1);
    });

    it('a SALE of 0: no wallet move and no zero-amount REFUND row', async () => {
      const p = await paidOrder({ saleAmount: 0 });

      await refund(await populated(p));

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      expect(await refundRowsOf(p.orderId)).toHaveLength(0);
      expect(await refundModel.collection.countDocuments({ orderId: p.orderId })).toBe(1);
    });

    it('a SALE whose wallet is gone: the REFUND row is recorded and no wallet is invented', async () => {
      const p = await paidOrder({ wallet: false });
      expect(await walletOf(p.establishmentId)).toBeNull();

      await refund(await populated(p));

      expect(await walletOf(p.establishmentId)).toBeNull();
      expect(await refundRowsOf(p.orderId)).toHaveLength(1);
    });
  });

  describe('a refund is all or nothing', () => {
    it('when the refund case cannot be opened, the reversal rolls back with it', async () => {
      const p = await paidOrder();
      // A case already holds the paid attempt's reference, so the insert fails.
      await refundModel.collection.insertOne({
        orderId: new Types.ObjectId(),
        requestedBy: new Types.ObjectId(),
        reason: 'consumer_cancel',
        amount: TOTAL,
        currency: 'TND',
        providerReference: p.paidRef,
        status: 'pending',
      } as never);

      await expect(refund(await populated(p))).rejects.toThrow(/E11000/);

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING + SUBTOTAL);
      expect(await refundRowsOf(p.orderId)).toHaveLength(0);
      expect(await refundModel.collection.countDocuments({ orderId: p.orderId })).toBe(0);
    });

    it('the same order refunded twice: the second fails and the wallet moves once', async () => {
      const p = await paidOrder();
      await refund(await populated(p));

      await expect(refund(await populated(p))).rejects.toThrow(/E11000/);

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      expect(await refundRowsOf(p.orderId)).toHaveLength(1);
      expect(await refundModel.collection.countDocuments({ orderId: p.orderId })).toBe(1);
    });

    it('reads the SALE through the caller transaction, so a credit written in it is reversed', async () => {
      // No SALE before the transaction: the only credit is the one written in it.
      const p = await paidOrder({ saleAmount: null });
      const order = await populated(p);

      await inTransaction(async session => {
        await walletTxModel.create(
          [
            {
              establishmentId: p.establishmentId,
              merchantId: p.merchantId,
              orderId: p.orderId,
              type: 'SALE',
              status: 'COMPLETED',
              amount: SUBTOTAL,
              currency: 'TND',
              reference: `SALE-${p.orderNumber}`,
            },
          ],
          { session },
        );
        await walletModel.updateOne(
          { establishmentId: p.establishmentId },
          { $inc: { pendingBalance: SUBTOTAL } },
          { session },
        );
        await konnect.processRefundRequest(order, new Types.ObjectId(), 'consumer_cancel', session);
      });

      expect((await walletOf(p.establishmentId))?.pending).toBe(OPENING_PENDING);
      expect(await refundRowsOf(p.orderId)).toHaveLength(1);
    });
  });

  // ─── Refund: legacy revenue rows ──────────────────────────────────────────

  describe('legacy revenue booked at payment time', () => {
    it('is reversed row for row (NET_COMMISSION and DONATION), never recomputed', async () => {
      const p = await paidOrder();
      await platformTxModel.collection.insertMany([
        {
          orderId: p.orderId,
          type: 'NET_COMMISSION',
          amount: 2.17,
          currency: 'TND',
          reference: `NC-${p.orderNumber}`,
        },
        {
          orderId: p.orderId,
          type: 'DONATION',
          amount: 0.11,
          currency: 'TND',
          reference: `DN-${p.orderNumber}`,
        },
      ] as never);

      await refund(await populated(p));

      const rows = await platformTxModel.collection
        .find({ orderId: p.orderId })
        .sort({ type: 1, amount: 1 })
        .toArray();
      const net = (type: string) =>
        rows.filter(r => r['type'] === type).reduce((sum, r) => sum + (r['amount'] as number), 0);
      expect(rows).toHaveLength(4);
      expect(net('NET_COMMISSION')).toBeCloseTo(0, 10);
      expect(net('DONATION')).toBeCloseTo(0, 10);
      expect(
        rows
          .filter(r => (r['amount'] as number) < 0)
          .map(r => r['reference'])
          .sort(),
      ).toEqual([`REFUND-DN-${p.orderNumber}`, `REFUND-NC-${p.orderNumber}`]);
    });

    it('books nothing when the order has none (paid after revenue moved to completion)', async () => {
      const p = await paidOrder();

      await refund(await populated(p));

      expect(await platformTxModel.collection.countDocuments({ orderId: p.orderId })).toBe(0);
    });
  });

  // ─── Pickup: pending to available ─────────────────────────────────────────

  describe('pickup confirmation of a paid pickup order', () => {
    const confirm = async (order: OrderDocument, merchantAmount: number): Promise<void> => {
      await inTransaction(async session => {
        await konnect.processPickupConfirmation(order, merchantAmount, session);
      });
    };

    it('moves the SALE out of pending and the merchant share into available', async () => {
      const p = await paidOrder();

      // 12 minus a 2.28 settlement taken from this sale.
      await confirm(await populated(p), 9.72);

      expect(await walletOf(p.establishmentId)).toEqual({
        pending: OPENING_PENDING,
        available: 9.72,
      });
    });

    it('uses the SALE wallet when the order arrives populated or the shop was deleted', async () => {
      const p = await paidOrder();
      await connection.collection('establishments').deleteOne({ _id: p.establishmentId });

      await confirm(await populated(p), SUBTOTAL);

      expect(await walletOf(p.establishmentId)).toEqual({
        pending: OPENING_PENDING,
        available: SUBTOTAL,
      });
    });

    it('takes a legacy SALE amount out of pending, not the subtotal', async () => {
      const p = await paidOrder({ saleAmount: 9.72 });

      await confirm(await populated(p), 9.72);

      expect(await walletOf(p.establishmentId)).toEqual({
        pending: OPENING_PENDING,
        available: 9.72,
      });
    });

    it('rounds the available credit to the millime', async () => {
      const p = await paidOrder();

      await confirm(await populated(p), 9.72049);

      expect((await walletOf(p.establishmentId))?.available).toBe(9.72);
    });

    // Plain as well as populated: a populated order matches no wallet, so it
    // would hide a credit made without a SALE row.
    it.each([
      ['plain', plain],
      ['populated', populated],
    ] as const)('does nothing for a delivery order (no SALE row), %s', async (_shape, load) => {
      const p = await paidOrder({ deliveryMode: 'delivery' });

      await confirm(await load(p), SUBTOTAL);

      expect(await walletOf(p.establishmentId)).toEqual({ pending: OPENING_PENDING, available: 0 });
    });

    it.each([Number.NaN, -1, Number.POSITIVE_INFINITY])(
      'refuses a merchant amount of %p and moves nothing',
      async bad => {
        const p = await paidOrder();

        await expect(confirm(await populated(p), bad)).rejects.toThrow(/Invalid merchantAmount/);

        expect(await walletOf(p.establishmentId)).toEqual({
          pending: OPENING_PENDING + SUBTOTAL,
          available: 0,
        });
      },
    );

    it('leaves another order on the same wallet in pending', async () => {
      const first = await paidOrder();
      await paidOrder({ establishmentId: first.establishmentId, merchantId: first.merchantId });

      await confirm(await populated(first), SUBTOTAL);

      expect(await walletOf(first.establishmentId)).toEqual({
        pending: OPENING_PENDING + SUBTOTAL,
        available: SUBTOTAL,
      });
    });
  });
});
