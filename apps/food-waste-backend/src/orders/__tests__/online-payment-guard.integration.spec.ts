/**
 * Owner ruling R4 (2026-10-31): an online order never becomes CONFIRMED (or
 * any later status) without a verified payment. `PATCH /orders/:id/status`
 * (`OrdersService.updateStatus`, merchant or admin) was the one path that
 * could move an order out of PENDING_PAYMENT by hand: the transition map
 * allows PENDING_PAYMENT to CONFIRMED for the payment confirmation, and the
 * endpoint wrote it for anyone who asked. Now it refuses unless
 * `paymentStatus` is PAID, which only the verified confirmation writes
 * (`KonnectOrderService.handleOrderWebhook`), with ORDER_PAYMENT_NOT_VERIFIED
 * (en / fr / ar), and changes nothing. Payment status and order status stay
 * two fields: the guard reads one and writes neither. Cash orders, never
 * PENDING_PAYMENT, are unaffected.
 *
 * Real: OrdersService.updateStatus and findById on a replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/online-payment-guard
 */
import { OrderStatus, PaymentStatus, UserRole } from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { OrdersService } from '../order.service';
import { OrderSchema, type OrderDocument } from '../schemas/order.schema';

type Way = 'online' | 'cash';

describe('an online order is confirmed only once its payment is verified (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let orders: OrdersService;
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `online_payment_guard_${process.pid}`,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    connection.model('Offer', OfferSchema);
    connection.model('Establishment', EstablishmentSchema);
    connection.model('User', UserSchema);
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      appLogger: noop(),
      logger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** An order of `way` in `status` / `paymentStatus`, with its customer, merchant and shop. */
  const order = async (
    way: Way,
    status: OrderStatus,
    paymentStatus: PaymentStatus,
    deliveryMode: 'pickup' | 'delivery' = 'pickup',
  ) => {
    const orderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const merchantId = new Types.ObjectId();
    const establishmentId = new Types.ObjectId();
    await connection.collection('users').insertMany([
      { _id: customerId, firstName: 'Amel', email: `c-${orderId.toHexString()}@test.tn` },
      { _id: merchantId, firstName: 'Karim', email: `m-${orderId.toHexString()}@test.tn` },
    ]);
    await connection
      .collection('establishments')
      .insertOne({ _id: establishmentId, name: 'Boulangerie Test', ownerId: merchantId });
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toHexString().slice(-8)}`,
      customerId,
      merchantId,
      establishmentId,
      status,
      paymentStatus,
      deliveryMode,
      ...(way === 'online' ? { paymentProvider: 'konnect' } : {}),
      paymentDetails: {
        method: way === 'online' ? 'online' : 'cash_on_pickup',
        amount: 12,
        currency: 'TND',
      },
      pricing: { subtotal: 12, discountAmount: 0, deliveryFee: 0, total: 12, currency: 'TND' },
      items: [],
      pickupDetails: {
        timeSlot: { startTime: '17:00', endTime: '18:00' },
        scheduledDate: new Date(),
        pickupCode: '482913',
        qrCode: `QR-${orderId.toHexString()}`,
      },
    } as never);
    return { orderId: orderId.toHexString(), merchantId: merchantId.toHexString() };
  };
  const stateOf = async (orderId: string) => {
    const state = await orderModel.collection.findOne(
      { _id: new Types.ObjectId(orderId) },
      { projection: { _id: 0, status: 1, paymentStatus: 1 } },
    );
    return state;
  };
  /** The merchant of the order, or an admin (any id). */
  const as = (role: UserRole, merchantId: string) =>
    role === UserRole.MERCHANT ? merchantId : new Types.ObjectId().toHexString();
  const refusal = (error: unknown) =>
    error instanceof BadRequestException
      ? (error.getResponse() as { code?: string }).code
      : String(error);

  describe.each([UserRole.MERCHANT, UserRole.ADMIN])('as %s', role => {
    it.each([PaymentStatus.PENDING, PaymentStatus.FAILED, PaymentStatus.HELD])(
      'an online order waiting for its payment (%s) cannot be confirmed: refused, nothing written',
      async paymentStatus => {
        const o = await order('online', OrderStatus.PENDING_PAYMENT, paymentStatus);

        const error = await orders
          .updateStatus(o.orderId, { status: OrderStatus.CONFIRMED }, as(role, o.merchantId), role)
          .catch((e: unknown) => e);

        expect(refusal(error)).toBe('ORDER_PAYMENT_NOT_VERIFIED');
        expect(await stateOf(o.orderId)).toEqual({
          status: OrderStatus.PENDING_PAYMENT,
          paymentStatus,
        });
      },
    );

    it('a delivery waiting for its online payment cannot be confirmed either', async () => {
      const o = await order(
        'online',
        OrderStatus.PENDING_PAYMENT,
        PaymentStatus.PENDING,
        'delivery',
      );

      const error = await orders
        .updateStatus(o.orderId, { status: OrderStatus.CONFIRMED }, as(role, o.merchantId), role)
        .catch((e: unknown) => e);

      expect(refusal(error)).toBe('ORDER_PAYMENT_NOT_VERIFIED');
      expect((await stateOf(o.orderId))?.['status']).toBe(OrderStatus.PENDING_PAYMENT);
    });

    it('its payment verified (PAID): the confirmation goes through, the payment untouched', async () => {
      const o = await order('online', OrderStatus.PENDING_PAYMENT, PaymentStatus.PAID);

      await orders.updateStatus(
        o.orderId,
        { status: OrderStatus.CONFIRMED },
        as(role, o.merchantId),
        role,
      );

      expect(await stateOf(o.orderId)).toEqual({
        status: OrderStatus.CONFIRMED,
        paymentStatus: PaymentStatus.PAID,
      });
    });

    it('a paid online order already confirmed still moves on (READY_FOR_PICKUP)', async () => {
      const o = await order('online', OrderStatus.CONFIRMED, PaymentStatus.PAID);

      await orders.updateStatus(
        o.orderId,
        { status: OrderStatus.READY_FOR_PICKUP },
        as(role, o.merchantId),
        role,
      );

      expect((await stateOf(o.orderId))?.['status']).toBe(OrderStatus.READY_FOR_PICKUP);
    });

    it.each([
      [OrderStatus.PENDING, OrderStatus.CONFIRMED],
      [OrderStatus.CONFIRMED, OrderStatus.READY_FOR_PICKUP],
    ] as const)(
      'a cash order, unpaid until the hand-over, is unaffected: %s to %s',
      async (from, to) => {
        const o = await order('cash', from, PaymentStatus.PENDING);

        await orders.updateStatus(o.orderId, { status: to }, as(role, o.merchantId), role);

        expect(await stateOf(o.orderId)).toEqual({
          status: to,
          paymentStatus: PaymentStatus.PENDING,
        });
      },
    );
  });

  it('a payment that stops being PAID between the read and the write is refused by the write', async () => {
    const o = await order('online', OrderStatus.PENDING_PAYMENT, PaymentStatus.PAID);
    const read = orders.findById.bind(orders);
    jest.spyOn(orders, 'findById').mockImplementationOnce(async (...args) => {
      const seen = await read(...args);
      await orderModel.collection.updateOne(
        { _id: new Types.ObjectId(o.orderId) },
        { $set: { paymentStatus: PaymentStatus.REFUND_PENDING } },
      );
      return seen;
    });

    const error = await orders
      .updateStatus(o.orderId, { status: OrderStatus.CONFIRMED }, o.merchantId, UserRole.MERCHANT)
      .catch((e: unknown) => e);

    expect(refusal(error)).toBe('ORDER_PAYMENT_NOT_VERIFIED');
    expect((await stateOf(o.orderId))?.['status']).toBe(OrderStatus.PENDING_PAYMENT);
  });
});
