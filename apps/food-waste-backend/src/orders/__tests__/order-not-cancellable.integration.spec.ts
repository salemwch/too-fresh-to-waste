/**
 * OrdersService.cancel on an order that can no longer be cancelled, against a
 * real MongoDB replica set. The apps read the code `ORDER_NOT_CANCELLABLE`
 * (shared `ORDER_NOT_CANCELLABLE_CODES`) to show "can no longer be cancelled";
 * the one status past the driver's pickup that is not terminal answers its own
 * code, `ORDER_OUT_FOR_DELIVERY`.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <path>
 */

import { OrderStatus, UserRole } from '@foodwaste/shared';
import { BadRequestException, ConflictException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { OrdersService } from '../order.service';
import { OrderSchema, type OrderDocument } from '../schemas/order.schema';

const MONGO_URI = requireMongoTestUri();

type Mode = 'pickup' | 'delivery';

// Every status that ends the order for good, per chain.
const TERMINAL_PICKUP = [
  OrderStatus.PICKED_UP,
  OrderStatus.COMPLETED,
  OrderStatus.CANCELLED,
  OrderStatus.EXPIRED,
  OrderStatus.REFUNDED,
];
const TERMINAL_DELIVERY = [
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED,
  OrderStatus.EXPIRED,
  OrderStatus.REFUNDED,
];

const NOT_CANCELLABLE: [Mode, OrderStatus][] = [
  ...TERMINAL_PICKUP.map((s): [Mode, OrderStatus] => ['pickup', s]),
  ...TERMINAL_DELIVERY.map((s): [Mode, OrderStatus] => ['delivery', s]),
];

describe('OrdersService.cancel on an order that cannot be cancelled - real MongoDB', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<Record<string, unknown>>;
  let orders: OrdersService;

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  const place = async (status: OrderStatus, deliveryMode: Mode) => {
    const orderId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const merchantId = new Types.ObjectId();
    const establishmentId = new Types.ObjectId();
    await connection.collection('users').insertMany([
      { _id: customerId, firstName: 'Amel', lastName: 'Test', email: `c-${orderId}@test.local` },
      { _id: merchantId, firstName: 'Shop', lastName: 'Test', email: `m-${orderId}@test.local` },
    ]);
    await connection.collection('establishments').insertOne({
      _id: establishmentId,
      name: 'Patisserie Test',
      ownerId: merchantId,
    });
    await offerModel.collection.insertOne({
      _id: offerId,
      title: 'Surprise bag',
      totalQuantity: 10,
      reservedQuantity: 1,
      soldQuantity: 1,
      status: 'active',
    } as never);
    const pickupAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId,
      merchantId,
      establishmentId,
      status,
      deliveryMode,
      paymentStatus: 'pending',
      paymentDetails: { method: 'cash_on_pickup', amount: 12, currency: 'TND' },
      pricing: {
        subtotal: 12,
        discountAmount: 0,
        taxAmount: 0,
        deliveryFee: 0,
        total: 12,
        currency: 'TND',
      },
      items: [
        {
          offerId,
          offerTitle: 'Surprise bag',
          quantity: 1,
          unitPrice: 12,
          totalPrice: 12,
          originalPrice: 30,
          discountAmount: 18,
        },
      ],
      expiresAt: new Date(pickupAt.getTime() + 90 * 60 * 1000),
      pickupDetails: {
        timeSlot: { startTime: '12:00', endTime: '23:59' },
        scheduledDate: pickupAt,
        pickupCode: orderId.toString().slice(-6),
        qrCode: `QR-${orderId.toString()}`,
      },
      createdAt: new Date(),
    } as never);
    return { orderId, offerId, customerId, merchantId };
  };

  const snapshot = async (p: { orderId: Types.ObjectId; offerId: Types.ObjectId }) => ({
    order: await orderModel.collection.findOne({ _id: p.orderId }),
    offer: await offerModel.collection.findOne({ _id: p.offerId }),
  });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_not_cancellable_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<
      Record<string, unknown>
    >;
    connection.model('Establishment', EstablishmentSchema);
    connection.model('User', UserSchema);

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      appLogger: noop(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
    });
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const cancelAs = async (
    p: { orderId: Types.ObjectId; customerId: Types.ObjectId; merchantId: Types.ObjectId },
    role: UserRole,
  ): Promise<OrderDocument> => {
    const order = await orders.cancel(
      p.orderId.toString(),
      { reason: 'Changed my mind' } as never,
      (role === UserRole.CONSUMER
        ? p.customerId
        : role === UserRole.MERCHANT
          ? p.merchantId
          : new Types.ObjectId()
      ).toString(),
      role,
    );
    return order;
  };

  describe.each([UserRole.CONSUMER, UserRole.MERCHANT, UserRole.ADMIN])('as a %s', role => {
    it.each(NOT_CANCELLABLE)(
      'a %s order that is %s: ORDER_NOT_CANCELLABLE, and the order and its offer are unchanged',
      async (mode, status) => {
        const p = await place(status, mode);
        const before = await snapshot(p);

        const error = (await cancelAs(p, role).catch((e: unknown) => e)) as BadRequestException;

        expect(error).toBeInstanceOf(BadRequestException);
        expect(error.getResponse()).toMatchObject({ code: 'ORDER_NOT_CANCELLABLE' });
        expect(await snapshot(p)).toEqual(before);
        expect(before.order?.['status']).toBe(status);
        expect(before.offer?.['reservedQuantity']).toBe(1);
      },
    );

    it('a delivery order OUT_FOR_DELIVERY: ORDER_OUT_FOR_DELIVERY (its own code), nothing changes', async () => {
      const p = await place(OrderStatus.OUT_FOR_DELIVERY, 'delivery');
      const before = await snapshot(p);

      const error = (await cancelAs(p, role).catch((e: unknown) => e)) as ConflictException;

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toMatchObject({ code: 'ORDER_OUT_FOR_DELIVERY' });
      expect(await snapshot(p)).toEqual(before);
    });
  });
});
