/**
 * Offer stock across the delivery lifecycle, against a real MongoDB replica set.
 *
 * Every order reserves its quantity at creation, and that reservation must end
 * exactly once: sold when the sale completes, available again when it does
 * not. A delivered order used to keep its reservation forever (nothing moved
 * it to sold), so soldQuantity-based statistics never counted a delivery, and
 * two writers that released stock without re-checking the status (cancel and
 * the expiry cron) could release it a second time.
 *
 * Failed deliveries follow their commission ("Failed deliveries" in
 * `.claude/work/commission-settlement-model.md`): returned to the merchant ->
 * available; lost -> sold; pending -> still reserved until an admin resolves it.
 *
 * Real code throughout: DriverCashService, CommissionService, and
 * OrdersService.cancel / updateExpiredOrders, built the same way as
 * driver-cash.integration.spec.ts and pickup-refund-event-flow.integration.spec.ts.
 * Only collaborators outside the stock path (refunds, cache, the populated
 * order read) are stubbed.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { UserRole } from '@foodwaste/shared';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { OrderManagementService } from '../../admin/services/order-management.service';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { OrdersService } from '../../orders/order.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { CommissionLedgerSchema } from '../../payments/schemas/commission-ledger.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { PaymentSchema, PaymentStatus } from '../../payments/schemas/payment.schema';
import { PlatformTransactionSchema } from '../../payments/schemas/platform-transaction.schema';
import { CommissionService } from '../../payments/services/commission.service';
import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { DriverCashHandoverSchema } from '../schemas/driver-cash-handover.schema';
import {
  DriverDeliveryCashSchema,
  type DriverDeliveryCashDocument,
} from '../schemas/driver-delivery-cash.schema';
import { DriverFloatMovementSchema } from '../schemas/driver-float-movement.schema';
import { DriverCashService } from '../services/driver-cash.service';

const MONGO_URI = requireMongoTestUri();

type Stock = { reservedQuantity: unknown; soldQuantity: number; status: string };

describe('Delivery inventory accounting - against a real MongoDB replica set', () => {
  let connection: Connection;
  /** The cache the order stats read through, in memory: what the expiry cron clears is read back. */
  const cache = createMemoryStatsCache();
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let cashModel: Model<DriverDeliveryCashDocument>;
  let driverCash: DriverCashService;
  let orders: OrdersService;
  let admin: OrderManagementService;

  const refundService = {
    processFullRefund: jest.fn(),
    processCancelledOrderRefund: jest.fn(),
    scheduleRefundRetry: jest.fn(),
  };
  const konnectOrderService = { processRefundRequest: jest.fn() };
  /** When set, the next cancel() reads this instead of the stored order. */
  let staleRead: Record<string, unknown> | null = null;

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  const offer = async (counters: {
    reserved: unknown;
    sold?: number;
    total?: number;
    status?: OfferStatus;
  }): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id: id,
      title: 'Surprise bag',
      totalQuantity: counters.total ?? 10,
      reservedQuantity: counters.reserved,
      soldQuantity: counters.sold ?? 0,
      status: counters.status ?? OfferStatus.ACTIVE,
    } as never);
    return id;
  };

  const stock = async (id: Types.ObjectId): Promise<Stock> => {
    const o = await offerModel.collection.findOne({ _id: id });
    return {
      reservedQuantity: o?.['reservedQuantity'],
      soldQuantity: o?.['soldQuantity'] as number,
      status: o?.['status'] as string,
    };
  };

  const statusOf = async (id: Types.ObjectId): Promise<string | undefined> =>
    (await orderModel.findById(id).select('status').lean())?.status;

  const establishment = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('establishments').insertOne({
      _id: id,
      name: 'Patisserie Test',
      ownerId: new Types.ObjectId(),
      commissionDue: 0,
    });
    return id;
  };

  interface Placed {
    orderId: Types.ObjectId;
    driverId: Types.ObjectId;
    merchantId: Types.ObjectId;
    customerId: Types.ObjectId;
  }

  /** An order holding a reservation of `qty` on `offerId`, in `status`. */
  const placeOrder = async (opts: {
    offerId: Types.ObjectId;
    qty: number;
    status: OrderStatus;
    deliveryMode?: 'pickup' | 'delivery';
    method?: 'pay_on_delivery' | 'online' | 'cash_on_pickup';
    extra?: Record<string, unknown>;
  }): Promise<Placed> => {
    const orderId = new Types.ObjectId();
    const driverId = new Types.ObjectId();
    const merchantId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const delivery = (opts.deliveryMode ?? 'delivery') === 'delivery';
    const method = opts.method ?? (delivery ? 'pay_on_delivery' : 'cash_on_pickup');
    const online = method === 'online';
    const subtotal = 12 * opts.qty;
    const fee = delivery ? 4 : 0;
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId,
      merchantId,
      establishmentId: await establishment(),
      status: opts.status,
      deliveryMode: delivery ? 'delivery' : 'pickup',
      ...(delivery ? { driverId } : {}),
      paymentStatus: online ? 'paid' : 'pending',
      paymentDetails: { method, amount: subtotal + fee, currency: 'TND' },
      paymentControl: online
        ? { controlledBy: 'TFTW', collector: 'PAYMENT_GATEWAY' }
        : { controlledBy: 'TFTW', collector: delivery ? 'DRIVER' : 'MERCHANT' },
      ...(online ? { paymentProvider: 'konnect' } : {}),
      pricing: {
        subtotal,
        discountAmount: 0,
        taxAmount: 0,
        deliveryFee: fee,
        total: subtotal + fee,
        currency: 'TND',
      },
      ...(delivery ? { driverEarnings: 3.2, platformDeliveryCommission: 0.8 } : {}),
      items: [
        {
          offerId: opts.offerId,
          offerTitle: 'Surprise bag',
          quantity: opts.qty,
          unitPrice: 12,
          totalPrice: subtotal,
          originalPrice: 30,
          discountAmount: 18,
        },
      ],
      expiresAt: tomorrow,
      pickupDetails: {
        timeSlot: { startTime: '17:00', endTime: '18:00' },
        scheduledDate: tomorrow,
        pickupCode: orderId.toString().slice(-6),
        qrCode: `QR-${orderId.toString()}`,
      },
      ...opts.extra,
    } as never);
    return { orderId, driverId, merchantId, customerId };
  };

  /** A delivery the driver has collected from the merchant (cash record EXPECTED). */
  const outForDelivery = async (
    offerId: Types.ObjectId,
    qty: number,
    method: 'pay_on_delivery' | 'online' = 'pay_on_delivery',
  ): Promise<Placed> => {
    const placed = await placeOrder({
      offerId,
      qty,
      status: OrderStatus.DRIVER_ASSIGNED,
      method,
    });
    await driverCash.onMerchantPickup(placed.orderId.toString(), placed.driverId.toString());
    return placed;
  };

  /** The driver types the customer's code (the seeded pickup code) at the door. */
  const deliver = async (p: Placed): Promise<boolean> => {
    const deliveredNow = await driverCash.onDelivered(
      p.orderId.toString(),
      p.driverId.toString(),
      p.orderId.toString().slice(-6),
    );
    return deliveredNow;
  };

  const fail = async (
    p: Placed,
    recovery: 'RETURNED_TO_MERCHANT' | 'UNRECOVERABLE' | 'RECOVERABLE_PENDING',
  ): Promise<OrderDocument> => {
    const order = await driverCash.onFailed(p.orderId.toString(), p.driverId.toString(), {
      reason: 'CUSTOMER_REFUSED',
      recovery,
    });
    return order;
  };

  const cancelAs = async (p: Placed, role: UserRole): Promise<OrderDocument> => {
    const order = await orders.cancel(
      p.orderId.toString(),
      { reason: 'Test cancellation' } as never,
      role === UserRole.MERCHANT ? p.merchantId.toString() : p.customerId.toString(),
      role,
    );
    return order;
  };

  // ─── Setup ────────────────────────────────────────────────────────────────

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `delivery_inventory_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    cashModel = connection.model(
      'DriverDeliveryCash',
      DriverDeliveryCashSchema,
    ) as unknown as Model<DriverDeliveryCashDocument>;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const ledgerModel = connection.model('CommissionLedger', CommissionLedgerSchema);
    const handoverModel = connection.model('DriverCashHandover', DriverCashHandoverSchema);
    const floatModel = connection.model('DriverFloatMovement', DriverFloatMovementSchema);
    const paymentModel = connection.model('Payment', PaymentSchema);
    const platformTxModel = connection.model('PlatformTransaction', PlatformTransactionSchema);

    // Collections must exist before a transaction writes to them, and the
    // unique indexes are part of the idempotency guarantees.
    const models: Model<never>[] = [
      orderModel,
      offerModel,
      cashModel,
      establishmentModel,
      ledgerModel,
      handoverModel,
      floatModel,
      paymentModel,
      platformTxModel,
    ] as never;
    for (const m of models) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const commission = Object.create(CommissionService.prototype) as CommissionService;
    Object.assign(commission, {
      establishmentModel,
      ledgerModel,
      orderModel,
      platformTxModel,
      configService: {
        get: (key: string) =>
          key === 'COMMISSION_MODEL_EFFECTIVE_AT' ? '2026-01-01T00:00:00+01:00' : undefined,
      },
      logger: noop(),
    });

    driverCash = new DriverCashService(
      connection,
      orderModel,
      cashModel,
      handoverModel as never,
      floatModel as never,
      paymentModel as never,
      commission,
      offerModel,
    );

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      paymentAttemptModel: connection.model('PaymentAttempt', PaymentAttemptSchema),
      paymentModel,
      refundService,
      konnectOrderService,
      appLogger: noop(),
      logger: noop(),
      cacheService: cache,
      // The populated read is not under test; the status it returns is.
      findById: jest.fn(async (id: string) => {
        if (staleRead) {
          const read = staleRead;
          staleRead = null;
          return read;
        }
        const o = await orderModel.findById(id).lean();
        return o
          ? { ...o, merchantId: { _id: o.merchantId }, customerId: { _id: o.customerId } }
          : null;
      }),
    });

    admin = Object.create(OrderManagementService.prototype) as OrderManagementService;
    Object.assign(admin, {
      orderModel,
      offerModel,
      konnectOrderService,
      auditService: { createAuditLog: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
      // The detail view is a separate populated read; not under test.
      getOrderDetail: jest.fn().mockResolvedValue({}),
    });
  }, 60_000);

  beforeEach(() => {
    jest.clearAllMocks();
    staleRead = null;
    refundService.processCancelledOrderRefund.mockResolvedValue({
      success: true,
      paymentId: '',
      amount: 0,
    });
    konnectOrderService.processRefundRequest.mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  // ─── Successful delivery ──────────────────────────────────────────────────

  describe('successful delivery', () => {
    it('moves the reservation to sold, once', async () => {
      const offerId = await offer({ reserved: 5, sold: 1 });
      const p = await outForDelivery(offerId, 2);

      await deliver(p);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.DELIVERED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 3, soldQuantity: 3 });
    });

    it('a retried delivery is told it was already done, and moves nothing', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      await expect(deliver(p)).resolves.toBe(true);

      await expect(deliver(p)).resolves.toBe(false);

      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });

    it('two concurrent deliveries of the same order move the stock once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);

      const results = await Promise.all([deliver(p), deliver(p)]);

      // Both succeed; only one of them made the delivery.
      expect(results.filter(deliveredNow => deliveredNow)).toHaveLength(1);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });

    it('is what soldQuantity-based sales statistics now count', async () => {
      const offerId = await offer({ reserved: 3 });
      const a = await outForDelivery(offerId, 1);
      const b = await outForDelivery(offerId, 2);

      await deliver(a);
      await deliver(b);

      // The figure admin category sales, sell-through and totalSoldBags sum.
      const totals = await offerModel.aggregate<{ sold: number }>([
        { $match: { _id: offerId } },
        { $group: { _id: null, sold: { $sum: '$soldQuantity' } } },
      ]);
      expect(totals).toEqual([{ _id: null, sold: 3 }]);
    });
  });

  // ─── Failed delivery ──────────────────────────────────────────────────────

  describe('failed delivery', () => {
    it('food returned to the merchant: the reservation is released and a sold-out offer reopens', async () => {
      const offerId = await offer({ reserved: 2, sold: 8, status: OfferStatus.SOLD_OUT });
      const p = await outForDelivery(offerId, 2);

      await fail(p, 'RETURNED_TO_MERCHANT');

      expect(await stock(offerId)).toEqual({
        reservedQuantity: 0,
        soldQuantity: 8,
        status: OfferStatus.ACTIVE,
      });
    });

    it('food lost: the sale stands, so the reservation becomes sold', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);

      await fail(p, 'UNRECOVERABLE');

      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });

    it('recovery pending: still reserved, then settled once when an admin resolves it', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);

      await fail(p, 'RECOVERABLE_PENDING');
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 2, soldQuantity: 0 });

      await driverCash.resolveFailedRecovery(p.orderId.toString(), 'RETURNED_TO_MERCHANT');
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });

      await expect(
        driverCash.resolveFailedRecovery(p.orderId.toString(), 'UNRECOVERABLE'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
    });

    it('recovery pending, resolved as lost: sold', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      await fail(p, 'RECOVERABLE_PENDING');

      await driverCash.resolveFailedRecovery(p.orderId.toString(), 'UNRECOVERABLE');

      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });

    it('two concurrent resolutions settle the stock once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      await fail(p, 'RECOVERABLE_PENDING');

      const results = await Promise.allSettled([
        driverCash.resolveFailedRecovery(p.orderId.toString(), 'RETURNED_TO_MERCHANT'),
        driverCash.resolveFailedRecovery(p.orderId.toString(), 'UNRECOVERABLE'),
      ]);

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      const after = await stock(offerId);
      expect(after.reservedQuantity).toBe(0);
      expect([0, 2]).toContain(after.soldQuantity);
    });

    it('a retried failure report is rejected and moves nothing', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      await fail(p, 'RETURNED_TO_MERCHANT');

      await expect(fail(p, 'RETURNED_TO_MERCHANT')).rejects.toBeInstanceOf(NotFoundException);

      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
    });

    it('delivered and failed racing for the same order: exactly one wins, stock matches it', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);

      const [delivered] = await Promise.allSettled([deliver(p), fail(p, 'RETURNED_TO_MERCHANT')]);

      const after = await stock(offerId);
      expect(after.reservedQuantity).toBe(0);
      expect(after.soldQuantity).toBe(delivered.status === 'fulfilled' ? 2 : 0);
      expect(await statusOf(p.orderId)).toBe(
        delivered.status === 'fulfilled' ? OrderStatus.DELIVERED : OrderStatus.CANCELLED,
      );
    });
  });

  // ─── Transaction failure ──────────────────────────────────────────────────

  describe('transaction failure', () => {
    it('a stock update the server rejects rolls the whole delivery back', async () => {
      const offerId = await offer({ reserved: 'n/a' }); // $inc on a string fails
      const p = await outForDelivery(offerId, 2);

      await expect(deliver(p)).rejects.toThrow(/non-numeric/);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect((await cashModel.findOne({ orderId: p.orderId }).lean())?.status).toBe('EXPECTED');
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 'n/a', soldQuantity: 0 });
    });

    it('a failure after the stock moved (a cash record that cannot be closed) undoes the stock too', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      // An inconsistent record: an online one that still expects cash.
      await cashModel.updateOne({ orderId: p.orderId }, { $set: { paymentMethod: 'online' } });

      await expect(deliver(p)).rejects.toBeInstanceOf(BadRequestException);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 2, soldQuantity: 0 });
    });
  });

  // ─── Cancellation ─────────────────────────────────────────────────────────

  describe('cancellation', () => {
    it('a merchant cancelling an assigned delivery releases its reservation once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.DRIVER_ASSIGNED });

      await cancelAs(p, UserRole.MERCHANT);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.CANCELLED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
    });

    it('a cancel that read the order before it was collected and delivered releases nothing', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.DRIVER_ASSIGNED });
      // Read while still cancellable; by the time it acts, the order is delivered.
      const read = await orderModel.findById(p.orderId).lean();
      await driverCash.onMerchantPickup(p.orderId.toString(), p.driverId.toString());
      await deliver(p);
      staleRead = { ...read, merchantId: { _id: p.merchantId }, customerId: { _id: p.customerId } };

      await expect(cancelAs(p, UserRole.MERCHANT)).rejects.toBeInstanceOf(BadRequestException);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.DELIVERED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });

    it('cancel and deliver racing: the stock is sold or released, never both', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);

      const [delivered] = await Promise.allSettled([deliver(p), cancelAs(p, UserRole.MERCHANT)]);

      const after = await stock(offerId);
      expect(after.reservedQuantity).toBe(0);
      expect(after.soldQuantity).toBe(delivered.status === 'fulfilled' ? 2 : 0);
    });

    it('two concurrent cancellations release the stock once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.CONFIRMED });

      const results = await Promise.allSettled([
        cancelAs(p, UserRole.MERCHANT),
        cancelAs(p, UserRole.MERCHANT),
      ]);

      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it('a refunded order cannot be cancelled, so its sold stock is never released', async () => {
      const offerId = await offer({ reserved: 0, sold: 2 });
      const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.REFUNDED });

      await expect(cancelAs(p, UserRole.MERCHANT)).rejects.toBeInstanceOf(BadRequestException);

      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });
  });

  // ─── Expiry cron ──────────────────────────────────────────────────────────

  describe('expiry cron', () => {
    it("clears the cached figures of each expired order's merchant, point and customer", async () => {
      const offerId = await offer({ reserved: 2 });
      const expiring = await placeOrder({
        offerId,
        qty: 1,
        status: OrderStatus.CONFIRMED,
        extra: past,
      });
      const collected = await outForDelivery(offerId, 1);
      await orderModel.updateOne({ _id: collected.orderId }, { $set: past });
      const pointOf = async (id: Types.ObjectId) =>
        (await orderModel.findById(id).select('establishmentId').lean())
          ?.establishmentId as Types.ObjectId;
      const [point, keptPoint] = [
        await pointOf(expiring.orderId),
        await pointOf(collected.orderId),
      ];
      cache.seedStats(expiring.merchantId, point, expiring.customerId, keptPoint);

      await orders.updateExpiredOrders();

      expect(await statusOf(expiring.orderId)).toBe(OrderStatus.EXPIRED);
      expect([
        cache.hasStats(expiring.merchantId),
        cache.hasStats(point),
        cache.hasStats(expiring.customerId),
      ]).toEqual([false, false, false]);
      // The collected delivery was not expired: its point's figures stay.
      expect(cache.hasStats(keptPoint)).toBe(true);
    });

    const past = { expiresAt: new Date(Date.now() - 60 * 60 * 1000) };

    it('never expires a delivery the driver has collected', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      await orderModel.updateOne({ _id: p.orderId }, { $set: past });

      await orders.updateExpiredOrders();

      expect(await statusOf(p.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 2 });

      // ...so the late delivery still completes, and counts as sold.
      await deliver(p);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });

    it('expires an assigned delivery before collection and releases it once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({
        offerId,
        qty: 2,
        status: OrderStatus.DRIVER_ASSIGNED,
        extra: past,
      });

      await Promise.all([orders.updateExpiredOrders(), orders.updateExpiredOrders()]);
      await orders.updateExpiredOrders();

      expect(await statusOf(p.orderId)).toBe(OrderStatus.EXPIRED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it('releases nothing for an order delivered after the cron listed it', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      await deliver(p);
      // The cron's find ran before the delivery: it hands back the stale id.
      const find = jest.spyOn(orderModel, 'find').mockReturnValueOnce({
        select: () => ({
          lean: () => ({
            limit: () => ({
              exec: async () => {
                const stale = await Promise.resolve([{ _id: p.orderId }]);
                return stale;
              },
            }),
          }),
        }),
      } as never);

      await orders.updateExpiredOrders();
      find.mockRestore();

      expect(await statusOf(p.orderId)).toBe(OrderStatus.DELIVERED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
    });
  });

  // ─── Pickup regression ────────────────────────────────────────────────────

  describe('pickup orders (regression)', () => {
    it('a consumer cancelling a reservation 1+ hour ahead releases it once and refunds', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({
        offerId,
        qty: 2,
        status: OrderStatus.RESERVED,
        deliveryMode: 'pickup',
      });

      await cancelAs(p, UserRole.CONSUMER);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.CANCELLED);
      expect(refundService.processCancelledOrderRefund).toHaveBeenCalledTimes(1);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
    });

    it('cancelling an online-paid pickup releases it once and requests one refund', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({
        offerId,
        qty: 2,
        status: OrderStatus.CONFIRMED,
        deliveryMode: 'pickup',
        method: 'online',
      });

      await cancelAs(p, UserRole.MERCHANT);

      const stored = await orderModel.findById(p.orderId).lean();
      expect(stored).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
      });
      expect(konnectOrderService.processRefundRequest).toHaveBeenCalledTimes(1);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it('cancelling an unpaid online order releases it once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({
        offerId,
        qty: 2,
        status: OrderStatus.PENDING_PAYMENT,
        deliveryMode: 'pickup',
        extra: { paymentProvider: 'konnect' },
      });

      await cancelAs(p, UserRole.CONSUMER);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.CANCELLED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it('a refund that fails rolls the cancellation and the release back', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({
        offerId,
        qty: 2,
        status: OrderStatus.CONFIRMED,
        deliveryMode: 'pickup',
        method: 'online',
      });
      konnectOrderService.processRefundRequest.mockRejectedValueOnce(new Error('ledger down'));

      await expect(cancelAs(p, UserRole.MERCHANT)).rejects.toThrow('ledger down');

      expect(await statusOf(p.orderId)).toBe(OrderStatus.CONFIRMED);
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 2 });
    });

    it('expiry of an unclaimed pickup releases it once', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({
        offerId,
        qty: 2,
        status: OrderStatus.READY_FOR_PICKUP,
        deliveryMode: 'pickup',
        extra: { expiresAt: new Date(Date.now() - 60 * 60 * 1000) },
      });

      await orders.updateExpiredOrders();
      await orders.updateExpiredOrders();

      expect(await orderModel.findById(p.orderId).lean()).toMatchObject({
        status: OrderStatus.EXPIRED,
        cancellationReason: 'Order expired automatically',
      });
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
    });
  });

  // ─── Cancellation after the driver's pickup ───────────────────────────────

  describe('cancellation after the driver collected the food', () => {
    const adminCancel = async (p: Placed): Promise<Record<string, unknown>> => {
      const detail = await admin.adminCancelOrder(
        p.orderId.toString(),
        { reason: 'Customer called support' } as never,
        { adminId: new Types.ObjectId().toString(), adminEmail: 'ops@test.local' } as never,
      );
      return detail;
    };

    const commissionDueOf = async (orderId: Types.ObjectId): Promise<number> => {
      const order = await orderModel.findById(orderId).select('establishmentId').lean();
      const est = await connection
        .collection('establishments')
        .findOne({ _id: order?.establishmentId as Types.ObjectId });
      return (est?.['commissionDue'] as number) ?? 0;
    };

    /** Everything a rejected cancellation must leave exactly as it was. */
    const snapshot = async (p: Placed, offerId: Types.ObjectId) => ({
      order: await orderModel.findById(p.orderId).lean(),
      cash: await cashModel.findOne({ orderId: p.orderId }).lean(),
      stock: await stock(offerId),
      commissionDue: await commissionDueOf(p.orderId),
    });

    it.each([
      [
        'the customer',
        async (p: Placed): Promise<unknown> => {
          const result: unknown = await cancelAs(p, UserRole.CONSUMER);
          return result;
        },
      ],
      [
        'the merchant',
        async (p: Placed): Promise<unknown> => {
          const result: unknown = await cancelAs(p, UserRole.MERCHANT);
          return result;
        },
      ],
      [
        'an admin, through the order endpoint',
        async (p: Placed): Promise<unknown> => {
          const result: unknown = await cancelAs(p, UserRole.ADMIN);
          return result;
        },
      ],
      [
        'an admin, through the admin endpoint',
        async (p: Placed): Promise<unknown> => {
          const result: unknown = await adminCancel(p);
          return result;
        },
      ],
    ])('%s is refused with a conflict, and nothing changes', async (_who, cancel) => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2);
      const before = await snapshot(p, offerId);

      await expect(cancel(p)).rejects.toBeInstanceOf(ConflictException);

      expect(await snapshot(p, offerId)).toEqual(before);
      expect(before.order?.status).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect(before.cash?.status).toBe('EXPECTED');
    });

    it('an online-paid order is refused before any refund is requested', async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await outForDelivery(offerId, 2, 'online');

      await expect(cancelAs(p, UserRole.CONSUMER)).rejects.toBeInstanceOf(ConflictException);
      await expect(adminCancel(p)).rejects.toBeInstanceOf(ConflictException);

      expect(konnectOrderService.processRefundRequest).not.toHaveBeenCalled();
      expect(await orderModel.findById(p.orderId).lean()).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        paymentStatus: 'paid',
      });
    });

    it('the conflict carries a translated message, not a technical one', async () => {
      const offerId = await offer({ reserved: 1 });
      const p = await outForDelivery(offerId, 1);

      const error = (await cancelAs(p, UserRole.CONSUMER).catch(
        (e: unknown) => e,
      )) as ConflictException;

      expect(JSON.stringify(error.getResponse())).toContain('ORDER_OUT_FOR_DELIVERY');
    });

    /*
     * Each path reads the order its own way: cancel() through the populated
     * OrdersService.findById (staleRead), the admin endpoint through
     * orderModel.findById. Stub only that read, so the claim and its status
     * re-check still hit the real database.
     */
    it.each([
      [
        'customer',
        async (p: Placed, read: Record<string, unknown>): Promise<unknown> => {
          staleRead = {
            ...read,
            merchantId: { _id: p.merchantId },
            customerId: { _id: p.customerId },
          };
          const result: unknown = await cancelAs(p, UserRole.CONSUMER);
          return result;
        },
      ],
      [
        'admin',
        async (p: Placed, read: Record<string, unknown>): Promise<unknown> => {
          jest
            .spyOn(orderModel, 'findById')
            .mockResolvedValueOnce(orderModel.hydrate(read) as never);
          const result: unknown = await adminCancel(p);
          return result;
        },
      ],
    ])(
      'a %s cancel that read the order just before the driver collected it is refused, and releases nothing',
      async (_who, cancel) => {
        const offerId = await offer({ reserved: 2 });
        const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.DRIVER_ASSIGNED });
        const read = await orderModel.findById(p.orderId).lean();
        await driverCash.onMerchantPickup(p.orderId.toString(), p.driverId.toString());
        // The cancel acts on what it read: DRIVER_ASSIGNED.
        await expect(cancel(p, read as Record<string, unknown>)).rejects.toBeInstanceOf(
          ConflictException,
        );
        jest.restoreAllMocks();
        staleRead = null;

        expect(await statusOf(p.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 2, soldQuantity: 0 });
        expect((await cashModel.findOne({ orderId: p.orderId }).lean())?.status).toBe('EXPECTED');
      },
    );

    it("cancel and the driver's pickup racing: either cancelled and released, or collected and still reserved", async () => {
      const offerId = await offer({ reserved: 2 });
      const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.DRIVER_ASSIGNED });

      const [pickup, cancel] = await Promise.allSettled([
        driverCash.onMerchantPickup(p.orderId.toString(), p.driverId.toString()),
        cancelAs(p, UserRole.MERCHANT),
      ]);

      expect([pickup.status, cancel.status].filter(s => s === 'fulfilled')).toHaveLength(1);
      const cash = await cashModel.countDocuments({ orderId: p.orderId });
      if (pickup.status === 'fulfilled') {
        expect(await statusOf(p.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 2 });
        expect(cash).toBe(1);
      } else {
        expect(await statusOf(p.orderId)).toBe(OrderStatus.CANCELLED);
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
        expect(cash).toBe(0); // the merchant was never paid from the float
      }
    });

    describe('the failed-delivery workflow is the way to end it', () => {
      it('returned to the merchant: cash back, commission reversed, stock released - once', async () => {
        const offerId = await offer({ reserved: 2 });
        const p = await outForDelivery(offerId, 2);
        expect(await commissionDueOf(p.orderId)).toBeGreaterThan(0); // NORMAL sale accrued at pickup
        await expect(cancelAs(p, UserRole.CONSUMER)).rejects.toBeInstanceOf(ConflictException);

        await fail(p, 'RETURNED_TO_MERCHANT');
        await expect(fail(p, 'RETURNED_TO_MERCHANT')).rejects.toBeInstanceOf(NotFoundException);

        expect(await orderModel.findById(p.orderId).lean()).toMatchObject({
          status: OrderStatus.CANCELLED,
          deliveryFailure: { reason: 'CUSTOMER_REFUSED', recovery: 'RETURNED_TO_MERCHANT' },
        });
        expect(await cashModel.findOne({ orderId: p.orderId }).lean()).toMatchObject({
          status: 'FAILED',
          merchantReturnedCash: 24,
          lossAmount: 0,
        });
        expect(await commissionDueOf(p.orderId)).toBe(0);
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
      });

      it('lost: the sale and its commission stand, stock is sold, the loss is booked - once', async () => {
        const offerId = await offer({ reserved: 2 });
        const p = await outForDelivery(offerId, 2);
        const commission = await commissionDueOf(p.orderId);

        await fail(p, 'UNRECOVERABLE');
        await expect(fail(p, 'UNRECOVERABLE')).rejects.toBeInstanceOf(NotFoundException);

        expect(await cashModel.findOne({ orderId: p.orderId }).lean()).toMatchObject({
          status: 'FAILED',
          lossAmount: 24,
        });
        expect(await commissionDueOf(p.orderId)).toBe(commission);
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 2 });
      });

      it('a failure report and a cancel at the same moment: the failure wins, settled once', async () => {
        const offerId = await offer({ reserved: 2 });
        const p = await outForDelivery(offerId, 2);

        const [failed, cancelled, adminCancelled] = await Promise.allSettled([
          fail(p, 'RETURNED_TO_MERCHANT'),
          cancelAs(p, UserRole.CONSUMER),
          adminCancel(p),
        ]);

        expect(failed.status).toBe('fulfilled');
        expect(cancelled.status).toBe('rejected');
        expect(adminCancelled.status).toBe('rejected');
        expect(await cashModel.findOne({ orderId: p.orderId }).lean()).toMatchObject({
          status: 'FAILED',
          merchantReturnedCash: 24,
        });
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
      });

      it('two concurrent failure reports settle once', async () => {
        const offerId = await offer({ reserved: 2 });
        const p = await outForDelivery(offerId, 2);

        const results = await Promise.allSettled([
          fail(p, 'RETURNED_TO_MERCHANT'),
          fail(p, 'UNRECOVERABLE'),
        ]);

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(await cashModel.countDocuments({ orderId: p.orderId, status: 'FAILED' })).toBe(1);
        const after = await stock(offerId);
        expect(after.reservedQuantity).toBe(0);
        expect([0, 2]).toContain(after.soldQuantity);
      });
    });

    describe('before the driver collects, ordinary cancellation still works (regression)', () => {
      it.each([
        [
          OrderStatus.CONFIRMED,
          'customer',
          async (p: Placed): Promise<unknown> => {
            const result: unknown = await cancelAs(p, UserRole.CONSUMER);
            return result;
          },
        ],
        [
          OrderStatus.CONFIRMED,
          'merchant',
          async (p: Placed): Promise<unknown> => {
            const result: unknown = await cancelAs(p, UserRole.MERCHANT);
            return result;
          },
        ],
        [
          OrderStatus.DRIVER_ASSIGNED,
          'merchant',
          async (p: Placed): Promise<unknown> => {
            const result: unknown = await cancelAs(p, UserRole.MERCHANT);
            return result;
          },
        ],
        [
          OrderStatus.DRIVER_ASSIGNED,
          'admin (admin endpoint)',
          async (p: Placed): Promise<unknown> => {
            const result: unknown = await adminCancel(p);
            return result;
          },
        ],
        [
          OrderStatus.CONFIRMED,
          'admin (admin endpoint)',
          async (p: Placed): Promise<unknown> => {
            const result: unknown = await adminCancel(p);
            return result;
          },
        ],
      ])(
        '%s delivery order, cancelled by the %s: cancelled and released once',
        async (status, _who, cancel) => {
          const offerId = await offer({ reserved: 2 });
          const p = await placeOrder({ offerId, qty: 2, status });

          await cancel(p);

          expect(await statusOf(p.orderId)).toBe(OrderStatus.CANCELLED);
          expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0, soldQuantity: 0 });
          expect(await cashModel.countDocuments({ orderId: p.orderId })).toBe(0);
        },
      );

      it('an admin cancel of an online-paid order still requests the refund, and marks it pending', async () => {
        const offerId = await offer({ reserved: 1 });
        const p = await placeOrder({
          offerId,
          qty: 1,
          status: OrderStatus.CONFIRMED,
          deliveryMode: 'pickup',
          method: 'online',
        });

        await adminCancel(p);

        expect(konnectOrderService.processRefundRequest).toHaveBeenCalledTimes(1);
        expect(await orderModel.findById(p.orderId).lean()).toMatchObject({
          status: OrderStatus.CANCELLED,
          paymentStatus: 'refund_pending',
          cancellationReason: '[Admin] Customer called support',
        });
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
      });

      it('a repeated or concurrent admin cancel releases the stock once', async () => {
        const offerId = await offer({ reserved: 2 });
        const p = await placeOrder({ offerId, qty: 2, status: OrderStatus.CONFIRMED });

        const results = await Promise.allSettled([adminCancel(p), adminCancel(p)]);
        await expect(adminCancel(p)).rejects.toBeInstanceOf(BadRequestException);

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 0 });
      });

      it('a refund request that fails rolls the admin cancel and the release back', async () => {
        const offerId = await offer({ reserved: 1 });
        const p = await placeOrder({
          offerId,
          qty: 1,
          status: OrderStatus.CONFIRMED,
          deliveryMode: 'pickup',
          method: 'online',
        });
        konnectOrderService.processRefundRequest.mockRejectedValueOnce(new Error('ledger down'));

        await expect(adminCancel(p)).rejects.toThrow('ledger down');

        expect(await orderModel.findById(p.orderId).lean()).toMatchObject({
          status: OrderStatus.CONFIRMED,
          paymentStatus: 'paid',
        });
        expect(await stock(offerId)).toMatchObject({ reservedQuantity: 1 });
      });
    });
  });

  // ─── Account closure (admin suspend / block / delete) ─────────────────────

  describe("cancelling a closed account's pending orders", () => {
    const user = () => new Types.ObjectId();
    const attempts = () => connection.collection('payment_attempts');
    const payments = () => connection.collection('payments');

    /** An order of `customerId` holding 1 of a fresh offer. */
    const userOrder = async (
      customerId: Types.ObjectId,
      status: OrderStatus,
      extra: Record<string, unknown> = {},
    ) => {
      const offerId = await offer({ reserved: 1 });
      const placed = await placeOrder({
        offerId,
        qty: 1,
        status,
        deliveryMode: 'pickup',
        extra: { customerId, ...extra },
      });
      return { ...placed, offerId };
    };

    const legacyPayment = async (orderId: Types.ObjectId): Promise<void> => {
      await payments().insertOne({
        orderId,
        status: PaymentStatus.HELD,
        amount: 12,
        merchantTransactionId: `MTX-${orderId.toString()}`,
      });
    };

    beforeEach(() => {
      refundService.processFullRefund.mockResolvedValue({
        success: true,
        paymentId: 'p',
        amount: 12,
      });
    });

    it('cancels every eligible order, refunds it by its payment type, and releases its stock once', async () => {
      const customer = user();
      const pending = await userOrder(customer, OrderStatus.PENDING);
      const unpaid = await userOrder(customer, OrderStatus.PENDING_PAYMENT, {
        paymentProvider: 'konnect',
      });
      await attempts().insertOne({
        orderId: unpaid.orderId,
        attemptNumber: 1,
        reference: `r-${unpaid.orderId.toString()}`,
        amount: 12,
        status: 'pending',
        active: true,
      });
      const paidOnline = await userOrder(customer, OrderStatus.CONFIRMED, {
        paymentProvider: 'konnect',
        paymentStatus: 'paid',
      });
      const legacy = await userOrder(customer, OrderStatus.READY_FOR_PICKUP);
      await legacyPayment(legacy.orderId);

      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account suspended'),
      ).resolves.toBe(4);

      for (const o of [pending, unpaid, paidOnline, legacy]) {
        expect(await orderModel.findById(o.orderId).lean()).toMatchObject({
          // cancelledBy is not on the Order schema, so strict mode drops it on
          // every cancel path (pre-existing, reported); the reason is stored.
          status: OrderStatus.CANCELLED,
          cancellationReason: 'Account suspended',
        });
        expect(await stock(o.offerId)).toMatchObject({ reservedQuantity: 0 });
      }
      expect(await attempts().findOne({ orderId: unpaid.orderId })).toMatchObject({
        status: 'expired',
        active: false,
      });
      expect((await orderModel.findById(paidOnline.orderId).lean())?.paymentStatus).toBe(
        'refund_pending',
      );
      expect(konnectOrderService.processRefundRequest).toHaveBeenCalledTimes(1);
      expect(refundService.processFullRefund).toHaveBeenCalledTimes(1);
    });

    it.each([
      OrderStatus.COMPLETED,
      OrderStatus.PICKED_UP,
      OrderStatus.DELIVERED,
      OrderStatus.REFUNDED,
      OrderStatus.CANCELLED,
      OrderStatus.EXPIRED,
      OrderStatus.DRIVER_ASSIGNED,
    ])('leaves a %s order exactly as it is', async status => {
      const customer = user();
      const o = await userOrder(customer, status, {
        paymentProvider: 'konnect',
        paymentStatus: 'paid',
      });
      const before = await orderModel.findById(o.orderId).lean();

      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account blocked'),
      ).resolves.toBe(0);

      expect(await orderModel.findById(o.orderId).lean()).toEqual(before);
      expect(await stock(o.offerId)).toMatchObject({ reservedQuantity: 1 });
      expect(konnectOrderService.processRefundRequest).not.toHaveBeenCalled();
    });

    // Owner, 2026-11-21: a RESERVED order holds stock for an account that can
    // no longer collect it, so closing the account ends it too.
    it('cancels a RESERVED order paid online, refunds it once and releases its stock', async () => {
      const customer = user();
      const o = await userOrder(customer, OrderStatus.RESERVED, {
        paymentProvider: 'konnect',
        paymentStatus: 'paid',
      });

      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account blocked'),
      ).resolves.toBe(1);

      expect(await orderModel.findById(o.orderId).lean()).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
        cancellationReason: 'Account blocked',
      });
      expect(await stock(o.offerId)).toMatchObject({ reservedQuantity: 0 });
      expect(konnectOrderService.processRefundRequest).toHaveBeenCalledTimes(1);
    });

    it('never ends an order out for delivery: the driver and the cash record are untouched', async () => {
      const customer = user();
      const offerId = await offer({ reserved: 1 });
      const p = await placeOrder({
        offerId,
        qty: 1,
        status: OrderStatus.DRIVER_ASSIGNED,
        extra: { customerId: customer },
      });
      await driverCash.onMerchantPickup(p.orderId.toString(), p.driverId.toString());

      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account deleted'),
      ).resolves.toBe(0);

      expect(await statusOf(p.orderId)).toBe(OrderStatus.OUT_FOR_DELIVERY);
      expect((await cashModel.findOne({ orderId: p.orderId }).lean())?.status).toBe('EXPECTED');
      expect(await stock(offerId)).toMatchObject({ reservedQuantity: 1 });
    });

    it('a second call, or two at once, cancel, refund and release once', async () => {
      const customer = user();
      const a = await userOrder(customer, OrderStatus.CONFIRMED, {
        paymentProvider: 'konnect',
        paymentStatus: 'paid',
      });
      const b = await userOrder(customer, OrderStatus.PENDING);

      const [first, second] = await Promise.all([
        orders.cancelUserPendingOrders(customer.toString(), 'Account suspended'),
        orders.cancelUserPendingOrders(customer.toString(), 'Account suspended'),
      ]);
      const third = await orders.cancelUserPendingOrders(customer.toString(), 'Account suspended');

      expect(first + second).toBe(2);
      expect(third).toBe(0);
      expect(konnectOrderService.processRefundRequest).toHaveBeenCalledTimes(1);
      expect(await stock(a.offerId)).toMatchObject({ reservedQuantity: 0 });
      expect(await stock(b.offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it('an order paid after it was listed is refunded as it is when claimed, not as it was listed', async () => {
      const customer = user();
      const o = await userOrder(customer, OrderStatus.PENDING_PAYMENT, {
        paymentProvider: 'konnect',
      });
      // Listed while awaiting payment...
      jest.spyOn(orderModel, 'find').mockReturnValueOnce({
        select: () => ({
          lean: async () => {
            const listed = await Promise.resolve([{ _id: o.orderId }]);
            return listed;
          },
        }),
      } as never);
      // ...then the payment webhook confirmed it.
      await orderModel.updateOne(
        { _id: o.orderId },
        { status: OrderStatus.RESERVED, paymentStatus: 'paid' },
      );

      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account suspended'),
      ).resolves.toBe(1);
      jest.restoreAllMocks();

      // Listed unpaid, claimed paid: the refund follows the claimed order, so
      // it is never cancelled-but-unrefunded.
      expect(await orderModel.findById(o.orderId).lean()).toMatchObject({
        status: OrderStatus.CANCELLED,
        paymentStatus: 'refund_pending',
      });
      expect(konnectOrderService.processRefundRequest).toHaveBeenCalledTimes(1);
      expect(await stock(o.offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it('the customer cancelling at the same moment: stock released once', async () => {
      const customer = user();
      const o = await userOrder(customer, OrderStatus.CONFIRMED);

      await Promise.allSettled([
        orders.cancelUserPendingOrders(customer.toString(), 'Account suspended'),
        cancelAs({ ...o, customerId: customer }, UserRole.CONSUMER),
      ]);

      expect(await statusOf(o.orderId)).toBe(OrderStatus.CANCELLED);
      expect(await stock(o.offerId)).toMatchObject({ reservedQuantity: 0 });
    });

    it.each([
      ['a legacy refund that fails', 'legacy'],
      ['a Konnect refund case that cannot be written', 'konnect'],
    ])('%s rolls that order back whole; the others still close', async (_label, kind) => {
      const customer = user();
      const failing =
        kind === 'legacy'
          ? await userOrder(customer, OrderStatus.CONFIRMED)
          : await userOrder(customer, OrderStatus.CONFIRMED, {
              paymentProvider: 'konnect',
              paymentStatus: 'paid',
            });
      if (kind === 'legacy') {
        await legacyPayment(failing.orderId);
        refundService.processFullRefund.mockResolvedValueOnce({
          success: false,
          paymentId: 'p',
          error: 'gateway down',
        });
      } else {
        konnectOrderService.processRefundRequest.mockRejectedValueOnce(
          new Error('refund store down'),
        );
      }
      const fine = await userOrder(customer, OrderStatus.PENDING);
      const before = await orderModel.findById(failing.orderId).lean();

      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account deleted'),
      ).resolves.toBe(1);

      expect(await orderModel.findById(failing.orderId).lean()).toEqual(before);
      expect(await stock(failing.offerId)).toMatchObject({ reservedQuantity: 1 });
      expect(await statusOf(fine.orderId)).toBe(OrderStatus.CANCELLED);
      expect(await stock(fine.offerId)).toMatchObject({ reservedQuantity: 0 });

      // A rerun closes exactly what failed.
      await expect(
        orders.cancelUserPendingOrders(customer.toString(), 'Account deleted'),
      ).resolves.toBe(1);
      expect(await stock(failing.offerId)).toMatchObject({ reservedQuantity: 0 });
    });
  });
});
