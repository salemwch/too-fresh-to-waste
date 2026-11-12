/**
 * Every status move a driver makes clears the cached order figures of the
 * order's merchant, its point and its customer (`invalidateOrderStatsCaches`),
 * against a real MongoDB. The cache is an in-memory store with the real
 * prefix-delete semantics, read back after each move.
 *
 * What was wrong: only a delivery cleared them. Taking an order
 * (CONFIRMED -> DRIVER_ASSIGNED), collecting it (-> OUT_FOR_DELIVERY), a failed
 * delivery (-> CANCELLED) and putting it back in the pool (by the driver, the
 * delayed timeout job or the catch-up sweep, -> CONFIRMED) left the
 * merchant's and the point managers' dashboards on the old counts until the
 * cache expired.
 *
 * Real: DriversService on the database. Stand-ins: the delayed-job queue,
 * notifications, events, and DriverCashService (its own specs prove the cash
 * and stock; here it only moves the status, in the database, as it does).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/drivers/__tests__/driver-order-stats-cache
 */
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { DriversService } from '../drivers.service';
import { DriverProfileSchema, type DriverProfileDocument } from '../schemas/driver-profile.schema';

const MONGO_URI = requireMongoTestUri();
const MINUTE = 60_000;

describe('a driver moving an order clears its cached figures - real MongoDB', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let profileModel: Model<DriverProfileDocument>;
  let service: DriversService;
  const cache = createMemoryStatsCache();

  /** Moves the status in the database, as DriverCashService does in its transaction. */
  const setStatus = async (orderId: string, status: OrderStatus): Promise<void> => {
    await orderModel.collection.updateOne(
      { _id: new Types.ObjectId(orderId) },
      { $set: { status } },
    );
  };
  const driverCash = {
    // The claim as DriverCashService makes it, with a lock so the answer reads
    // no store (its own spec, driver-pay-lock, proves the lock).
    onAccept: jest.fn(async (orderId: string, driverId: string) => {
      const claimed = await orderModel.findOneAndUpdate(
        { _id: new Types.ObjectId(orderId), driverId: null, status: OrderStatus.CONFIRMED },
        {
          $set: {
            driverId: new Types.ObjectId(driverId),
            status: OrderStatus.DRIVER_ASSIGNED,
            storePayLock: { payStore: 10, settlement: 0, lockedAt: new Date() },
          },
        },
        { new: true },
      );
      return claimed;
    }),
    onMerchantPickup: jest.fn(async (orderId: string) => {
      await setStatus(orderId, OrderStatus.OUT_FOR_DELIVERY);
    }),
    onDelivered: jest.fn(async (orderId: string) => {
      await setStatus(orderId, OrderStatus.DELIVERED);
      return true;
    }),
    onFailed: jest.fn(async (orderId: string) => {
      await setStatus(orderId, OrderStatus.CANCELLED);
    }),
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `driver_order_stats_cache_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    profileModel = connection.model(
      'DriverProfile',
      DriverProfileSchema,
    ) as unknown as Model<DriverProfileDocument>;
    connection.model('User', UserSchema); // the driver reads populate customerId

    service = new DriversService(
      orderModel,
      profileModel,
      { add: jest.fn(), getJob: jest.fn().mockResolvedValue(null) } as never,
      { get: () => undefined } as unknown as ConfigService,
      {
        notifyCustomerDriverAssigned: jest.fn().mockResolvedValue(undefined),
        notifyCustomerOrderPickedUp: jest.fn().mockResolvedValue(undefined),
        notifyCustomerOrderDelivered: jest.fn().mockResolvedValue(undefined),
      } as never,
      driverCash as never,
      { emit: jest.fn().mockResolvedValue(undefined) } as never,
      cache as never,
      {} as never, // CommissionService: the pool's pay estimate, not read here
      {} as never, // DriverReportsService
      {} as never, // DriverTrailService
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    cache.store.clear();
    await orderModel.collection.deleteMany({});
    await profileModel.collection.deleteMany({});
  });

  interface Placed {
    orderId: string;
    driverId: Types.ObjectId;
    countedFor: Types.ObjectId[];
  }

  /** A delivery order in `status`, its figures cached, and another point's too. */
  const placed = async (status: OrderStatus, extra: Record<string, unknown> = {}) => {
    const _id = new Types.ObjectId();
    const driverId = new Types.ObjectId();
    const [merchantId, establishmentId, customerId] = [
      new Types.ObjectId(),
      new Types.ObjectId(),
      new Types.ObjectId(),
    ];
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      merchantId,
      establishmentId,
      customerId,
      deliveryMode: 'delivery',
      status,
      driverId: status === OrderStatus.CONFIRMED ? null : driverId,
      driverCancellationCount: 0,
      driverUnassignments: [],
      ...extra,
    });
    await profileModel.collection.insertOne({ userId: driverId, isOnline: true });
    await connection
      .collection('users')
      .insertOne({ _id: customerId, firstName: 'Amel', email: `${customerId.toString()}@test.tn` });
    const countedFor = [merchantId, establishmentId, customerId];
    cache.seedStats(...countedFor, otherPoint);
    return { orderId: _id.toString(), driverId, countedFor } satisfies Placed;
  };
  const otherPoint = new Types.ObjectId();

  const expectCleared = async (p: Placed, status: OrderStatus) => {
    expect(
      (await orderModel.collection.findOne({ _id: new Types.ObjectId(p.orderId) }))?.['status'],
    ).toBe(status);
    await cache.settled(p.countedFor);
    expect(p.countedFor.map(cache.hasStats)).toEqual([false, false, false]);
    expect(cache.hasStats(otherPoint)).toBe(true);
  };

  it('taking an order (CONFIRMED -> DRIVER_ASSIGNED)', async () => {
    const p = await placed(OrderStatus.CONFIRMED);

    await service.acceptOrder(p.orderId, p.driverId.toString());

    await expectCleared(p, OrderStatus.DRIVER_ASSIGNED);
  });

  it('collecting it (-> OUT_FOR_DELIVERY)', async () => {
    const p = await placed(OrderStatus.DRIVER_ASSIGNED);

    await service.markPickedUp(p.orderId, p.driverId.toString());

    await expectCleared(p, OrderStatus.OUT_FOR_DELIVERY);
  });

  it('delivering it (-> DELIVERED)', async () => {
    const p = await placed(OrderStatus.OUT_FOR_DELIVERY);

    await service.markDelivered(p.orderId, p.driverId.toString(), '123456');

    await expectCleared(p, OrderStatus.DELIVERED);
  });

  it('a failed delivery (-> CANCELLED)', async () => {
    const p = await placed(OrderStatus.OUT_FOR_DELIVERY);

    await service.failDelivery(p.orderId, p.driverId.toString(), {
      reason: 'CUSTOMER_UNREACHABLE',
      recovery: 'RETURNED_TO_MERCHANT',
    } as never);

    await expectCleared(p, OrderStatus.CANCELLED);
  });

  it('the driver putting it back in the pool (-> CONFIRMED)', async () => {
    const p = await placed(OrderStatus.DRIVER_ASSIGNED);

    await service.unassignOrder(p.orderId, p.driverId.toString(), 'Panne');

    await expectCleared(p, OrderStatus.CONFIRMED);
  });

  it('the delayed timeout job putting it back (-> CONFIRMED)', async () => {
    const p = await placed(OrderStatus.DRIVER_ASSIGNED);

    await expect(service.autoUnassignOnTimeout(p.orderId, p.driverId.toString())).resolves.toBe(
      true,
    );

    await expectCleared(p, OrderStatus.CONFIRMED);
  });

  it('the catch-up sweep putting an overdue one back (-> CONFIRMED)', async () => {
    const now = new Date();
    const p = await placed(OrderStatus.DRIVER_ASSIGNED, {
      driverAssignedAt: new Date(now.getTime() - 61 * MINUTE),
    });

    await expect(service.releaseOverdueAssignments(now)).resolves.toBe(1);

    await expectCleared(p, OrderStatus.CONFIRMED);
  });

  it('a release that finds nothing to move keeps the figures', async () => {
    const p = await placed(OrderStatus.OUT_FOR_DELIVERY);

    await expect(service.autoUnassignOnTimeout(p.orderId, p.driverId.toString())).resolves.toBe(
      false,
    );

    expect(p.countedFor.map(cache.hasStats)).toEqual([true, true, true]);
  });

  it('an order another driver took keeps the figures', async () => {
    const p = await placed(OrderStatus.DRIVER_ASSIGNED);
    const late = new Types.ObjectId();
    await profileModel.collection.insertOne({ userId: late, isOnline: true });

    await expect(service.acceptOrder(p.orderId, late.toString())).rejects.toMatchObject({
      status: 409,
    });

    expect(p.countedFor.map(cache.hasStats)).toEqual([true, true, true]);
  });
});
