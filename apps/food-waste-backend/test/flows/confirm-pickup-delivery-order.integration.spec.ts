/**
 * A delivery order is never collected at the counter, against a real MongoDB
 * replica set.
 *
 * Order 6ae8f21412338a33366d771e (2026-11-02): a pay-on-delivery order no
 * driver took was confirmed by its customer with their own pickup code while
 * CONFIRMED. confirmPickup never looked at deliveryMode, so it closed the order
 * as PICKED_UP and accrued commission, and the merchant's earnings (which
 * count a delivery from driverPickedUpAt) never saw it. The driver handoff has
 * its own path (DriverCashService.onMerchantPickup); confirmPickup is for
 * store pickups only.
 *
 * Real: OrdersService.confirmPickup and CommissionService on the database.
 * Stand-ins: the payout ledger and Konnect wallet (online-only, not reached by
 * a cash order), the event bus, caches and logging.
 */

import { UserRole } from '@foodwaste/shared';
import { BadRequestException, HttpException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../src/establishments/schemas/establishment.schema';
import { OfferSchema, type OfferDocument } from '../../src/offers/schemas/offer.schema';
import { OrdersService } from '../../src/orders/order.service';
import {
  OrderSchema,
  OrderStatus,
  type OrderDocument,
} from '../../src/orders/schemas/order.schema';
import {
  CommissionLedgerSchema,
  type CommissionLedgerDocument,
} from '../../src/payments/schemas/commission-ledger.schema';
import { PaymentSchema, type PaymentDocument } from '../../src/payments/schemas/payment.schema';
import {
  PlatformTransactionSchema,
  type PlatformTransactionDocument,
} from '../../src/payments/schemas/platform-transaction.schema';
import { CommissionService } from '../../src/payments/services/commission.service';
import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const MONGO_URI = requireMongoTestUri();

const SUBTOTAL = 3;
const DELIVERY_FEE = 2;
const PICKUP_CODE = '482913';

const noopLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

type Mode = 'pickup' | 'delivery';

const codeOf = (error: unknown): unknown =>
  error instanceof HttpException
    ? (error.getResponse() as { code?: unknown } | undefined)?.code
    : undefined;

describe('confirmPickup refuses a delivery order - real MongoDB', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let ledgerModel: Model<CommissionLedgerDocument>;
  let platformTxModel: Model<PlatformTransactionDocument>;
  let orders: OrdersService;
  let eventBus: { emit: jest.Mock };

  /** An order and everything it points to; delivery orders are pay-on-delivery. */
  const seed = async (mode: Mode, status: OrderStatus) => {
    const orderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const merchantId = new Types.ObjectId();
    const establishmentId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const delivery = mode === 'delivery';
    const fee = delivery ? DELIVERY_FEE : 0;

    await connection.collection('users').insertMany([
      { _id: customerId, firstName: 'Amel', email: `c-${orderId.toString()}@test.tn` },
      { _id: merchantId, firstName: 'Karim', email: `m-${orderId.toString()}@test.tn` },
    ]);
    await establishmentModel.collection.insertOne({
      _id: establishmentId,
      name: 'Boulangerie Test',
      ownerId: merchantId,
      commissionDue: 0,
    } as never);
    await offerModel.collection.insertOne({
      _id: offerId,
      title: 'Panier surprise',
      reservedQuantity: 1,
      soldQuantity: 0,
    } as never);
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId,
      merchantId,
      establishmentId,
      status,
      deliveryMode: mode,
      paymentStatus: 'pending',
      paymentDetails: {
        method: delivery ? 'pay_on_delivery' : 'cash_on_pickup',
        amount: SUBTOTAL + fee,
        currency: 'TND',
      },
      paymentControl: delivery
        ? { controlledBy: 'TFTW', collector: 'DRIVER' }
        : { controlledBy: 'MERCHANT', collector: 'MERCHANT' },
      pricing: {
        subtotal: SUBTOTAL,
        discountAmount: 0,
        taxAmount: 0,
        deliveryFee: fee,
        total: SUBTOTAL + fee,
        currency: 'TND',
      },
      items: [
        {
          offerId,
          offerTitle: 'Panier surprise',
          quantity: 1,
          unitPrice: SUBTOTAL,
          originalPrice: SUBTOTAL * 2,
          discountAmount: SUBTOTAL,
          totalPrice: SUBTOTAL,
        },
      ],
      pickupDetails: {
        pickupCode: PICKUP_CODE,
        qrCode: `QR-${orderId.toString()}`,
        scheduledDate: new Date(),
        timeSlot: { startTime: '18:00', endTime: '19:00' },
      },
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    } as never);

    return { orderId, customerId, merchantId, establishmentId, offerId };
  };

  type Seeded = Awaited<ReturnType<typeof seed>>;

  /** Each role the route lets through, with the credential that role sends. */
  const ACTOR_OF = {
    consumer: (s: Seeded, code: string) => ({
      userId: s.customerId.toString(),
      role: UserRole.CONSUMER,
      dto: { pickupCode: code },
    }),
    merchant: (s: Seeded, code: string) => ({
      userId: s.merchantId.toString(),
      role: UserRole.MERCHANT,
      dto: {
        pickupCode: code,
        qrCode: code === PICKUP_CODE ? `QR-${s.orderId.toString()}` : 'QR-WRONG',
      },
    }),
    admin: (_s: Seeded, code: string) => ({
      userId: new Types.ObjectId().toString(),
      role: UserRole.ADMIN,
      dto: { pickupCode: code },
    }),
  } as const;
  type Actor = keyof typeof ACTOR_OF;

  const confirmAs = async (actor: Actor, s: Seeded, code: string) => {
    const { userId, role, dto } = ACTOR_OF[actor](s, code);
    const order = await orders.confirmPickup(s.orderId.toString(), dto as never, userId, role);
    return order;
  };

  /** Everything a confirmation writes, read back raw. */
  const snapshot = async (s: Seeded) => {
    const order = await orderModel.findById(s.orderId).lean();
    const establishment = await establishmentModel.findById(s.establishmentId).lean();
    const offer = await offerModel.findById(s.offerId).lean();
    return {
      status: order?.status,
      paymentStatus: order?.paymentStatus,
      pickedUpAt: order?.pickedUpAt,
      actualPickupTime: order?.pickupDetails?.actualPickupTime,
      commission: order?.commission,
      failedPickupAttempts: order?.failedPickupAttempts,
      pickupLocked: order?.pickupLocked,
      commissionDue: establishment?.commissionDue,
      reservedQuantity: offer?.reservedQuantity,
      soldQuantity: offer?.soldQuantity,
      ledgerRows: await ledgerModel.countDocuments({ orderId: s.orderId }),
    };
  };

  const UNTOUCHED = (status: OrderStatus) => ({
    status,
    paymentStatus: 'pending',
    pickedUpAt: undefined,
    actualPickupTime: undefined,
    commission: undefined,
    failedPickupAttempts: undefined,
    pickupLocked: undefined,
    commissionDue: 0,
    reservedQuantity: 1,
    soldQuantity: 0,
    ledgerRows: 0,
  });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `confirm_pickup_delivery_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const model = <T>(name: string, schema: mongoose.Schema) =>
      connection.model(name, schema) as unknown as Model<T>;
    orderModel = model<OrderDocument>('Order', OrderSchema);
    offerModel = model<OfferDocument>('Offer', OfferSchema);
    const paymentModel = model<PaymentDocument>('Payment', PaymentSchema);
    establishmentModel = model<EstablishmentDocument>('Establishment', EstablishmentSchema);
    ledgerModel = model<CommissionLedgerDocument>('CommissionLedger', CommissionLedgerSchema);
    platformTxModel = model<PlatformTransactionDocument>(
      'PlatformTransaction',
      PlatformTransactionSchema,
    );

    // Collections must exist before a transaction writes to them.
    await Promise.all(
      [orderModel, offerModel, paymentModel, establishmentModel, ledgerModel, platformTxModel].map(
        async m => {
          await m.createCollection();
          await m.syncIndexes();
        },
      ),
    );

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
      logger: noopLogger(),
    });

    eventBus = { emit: jest.fn().mockResolvedValue(undefined) };
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      paymentModel,
      commissionService: commission,
      payoutService: { findByOrderId: jest.fn(), createLedgerEntry: jest.fn() },
      konnectOrderService: { processPickupConfirmation: jest.fn() },
      eventBus,
      appLogger: noopLogger(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
      MAX_FAILED_PICKUP_ATTEMPTS: 5,
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  const STATUSES = [
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
  ] as const;
  const ROLES = Object.keys(ACTOR_OF) as Actor[];

  describe.each(STATUSES)('a delivery order in %s', status => {
    it.each(ROLES)('is refused for the %s with the right code, and nothing moves', async role => {
      const s = await seed('delivery', status);

      const error = await confirmAs(role, s, PICKUP_CODE).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(codeOf(error)).toBe('PICKUP_DELIVERY_ORDER');
      expect(await snapshot(s)).toEqual(UNTOUCHED(status));
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it.each(ROLES)(
      'is refused for the %s with a wrong code, and no failed attempt is counted',
      async role => {
        const s = await seed('delivery', status);

        const error = await confirmAs(role, s, '000000').catch((e: unknown) => e);

        expect(error).toBeInstanceOf(BadRequestException);
        expect(codeOf(error)).toBe('PICKUP_DELIVERY_ORDER');
        expect(await snapshot(s)).toEqual(UNTOUCHED(status));
      },
    );
  });

  it('never locks a delivery order, however many wrong codes it receives', async () => {
    const s = await seed('delivery', OrderStatus.CONFIRMED);

    for (let attempt = 0; attempt < 6; attempt++) {
      const error = await confirmAs('consumer', s, '000000').catch((e: unknown) => e);
      expect(codeOf(error)).toBe('PICKUP_DELIVERY_ORDER');
    }

    expect(await snapshot(s)).toEqual(UNTOUCHED(OrderStatus.CONFIRMED));
  });

  it('holds at the write: a read that saw a pickup order cannot close a delivery one', async () => {
    const s = await seed('delivery', OrderStatus.CONFIRMED);
    // The read happened before the order was a delivery one: the guard on the
    // read passes, so only the transaction's filter stands between this
    // request and a PICKED_UP delivery order.
    const realFindById = OrdersService.prototype.findById;
    jest.spyOn(orders, 'findById').mockImplementationOnce(async function (
      this: OrdersService,
      ...args: Parameters<OrdersService['findById']>
    ) {
      const order = await realFindById.apply(this, args);
      return { ...order, deliveryMode: 'pickup' } as never;
    });

    const error = await confirmAs('consumer', s, PICKUP_CODE).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(await snapshot(s)).toEqual(UNTOUCHED(OrderStatus.CONFIRMED));
  });

  it.each(ROLES)('still confirms a pickup order for the %s', async role => {
    const s = await seed('pickup', OrderStatus.READY_FOR_PICKUP);

    await confirmAs(role, s, PICKUP_CODE);

    const after = await snapshot(s);
    expect(after.status).toBe(OrderStatus.PICKED_UP);
    expect(after.paymentStatus).toBe('paid');
    expect(after.pickedUpAt).toBeInstanceOf(Date);
    expect(after.soldQuantity).toBe(1);
    expect(after.commission).toMatchObject({ kind: 'NORMAL', controlledBy: 'MERCHANT' });
    expect(eventBus.emit).toHaveBeenCalledWith('order.completed', expect.anything());
  });
});
