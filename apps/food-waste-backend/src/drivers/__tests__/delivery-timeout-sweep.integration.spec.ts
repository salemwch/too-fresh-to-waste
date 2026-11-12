/**
 * The delivery-timeout catch-up, against a real MongoDB.
 *
 * The delayed Bull job that releases a silent driver's order lives only in
 * Redis. If Redis loses its data the job is gone, and without this sweep the
 * order would stay with that driver forever. These cases start from exactly
 * that state: an overdue assignment and no job.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { DriversService } from '../drivers.service';
import { DriverProfileSchema, type DriverProfileDocument } from '../schemas/driver-profile.schema';

const MONGO_URI = requireMongoTestUri();
const MINUTE = 60_000;
const NOW = new Date('2026-10-14T12:00:00.000Z');

describe('DriversService.releaseOverdueAssignments (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: DriversService;
  let timeoutMinutes: number | string | undefined;
  const staleJob = { remove: jest.fn() };
  const getJob = jest.fn();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `delivery_timeout_sweep_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const profileModel = connection.model(
      'DriverProfile',
      DriverProfileSchema,
    ) as unknown as Model<DriverProfileDocument>;
    connection.model('User', UserSchema); // releaseOrder populates customerId

    const config = {
      get: (key: string) =>
        key === 'DRIVER_DELIVERY_TIMEOUT_MINUTES' ? timeoutMinutes : undefined,
    };
    service = new DriversService(
      orderModel,
      profileModel,
      { add: jest.fn(), getJob } as never, // the queue that "lost" its jobs
      config as unknown as ConfigService,
      {} as never,
      {} as never,
      { emit: jest.fn() } as never,
      { delByPrefix: jest.fn().mockResolvedValue(0) } as never, // the stats cache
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
    timeoutMinutes = undefined; // default 60
    getJob.mockReset();
    staleJob.remove.mockReset();
    await orderModel.collection.deleteMany({});
  });

  async function order(fields: Record<string, unknown>): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(),
      deliveryMode: 'delivery',
      driverCancellationCount: 0,
      driverUnassignments: [],
      ...fields,
    });
    return _id;
  }

  const read = async (id: Types.ObjectId): Promise<Record<string, unknown> | null> => {
    const doc = await orderModel.collection.findOne({ _id: id });
    return doc;
  };

  it('releases an overdue assignment whose job was lost, and records it as automatic', async () => {
    const driverId = new Types.ObjectId();
    const id = await order({
      status: OrderStatus.DRIVER_ASSIGNED,
      driverId,
      driverAssignedAt: new Date(NOW.getTime() - 61 * MINUTE),
    });

    expect(await service.releaseOverdueAssignments(NOW)).toBe(1);

    const doc = await read(id);
    expect(doc?.['status']).toBe(OrderStatus.CONFIRMED);
    expect(doc?.['driverId']).toBeNull();
    expect(doc).not.toHaveProperty('driverAssignedAt');
    expect(doc?.['driverCancellationCount']).toBe(1);
    expect(doc?.['driverUnassignments']).toEqual([
      expect.objectContaining({ driverId, auto: true }),
    ]);
  });

  it('leaves an assignment that is not yet overdue', async () => {
    const id = await order({
      status: OrderStatus.DRIVER_ASSIGNED,
      driverId: new Types.ObjectId(),
      driverAssignedAt: new Date(NOW.getTime() - 59 * MINUTE),
    });

    expect(await service.releaseOverdueAssignments(NOW)).toBe(0);
    expect((await read(id))?.['status']).toBe(OrderStatus.DRIVER_ASSIGNED);
  });

  it('never releases an order the driver has collected (OUT_FOR_DELIVERY)', async () => {
    const id = await order({
      status: OrderStatus.OUT_FOR_DELIVERY,
      driverId: new Types.ObjectId(),
      driverAssignedAt: new Date(NOW.getTime() - 5 * 60 * MINUTE),
    });

    expect(await service.releaseOverdueAssignments(NOW)).toBe(0);
    expect((await read(id))?.['status']).toBe(OrderStatus.OUT_FOR_DELIVERY);
  });

  it.each([
    ['empty', ''],
    ['not a number', 'abc'],
    ['zero', 0],
  ])('treats a timeout that is %s as the default 60, never as "release now"', async (_l, value) => {
    timeoutMinutes = value;
    const id = await order({
      status: OrderStatus.DRIVER_ASSIGNED,
      driverId: new Types.ObjectId(),
      driverAssignedAt: new Date(NOW.getTime() - 30 * MINUTE),
    });

    expect(await service.releaseOverdueAssignments(NOW)).toBe(0);
    expect((await read(id))?.['status']).toBe(OrderStatus.DRIVER_ASSIGNED);
  });

  it('removes the superseded delayed job, so a re-accept gets a fresh one', async () => {
    getJob.mockResolvedValue(staleJob);
    const id = await order({
      status: OrderStatus.DRIVER_ASSIGNED,
      driverId: new Types.ObjectId(),
      driverAssignedAt: new Date(NOW.getTime() - 61 * MINUTE),
    });

    expect(await service.releaseOverdueAssignments(NOW)).toBe(1);
    expect(getJob).toHaveBeenCalledWith(id.toString());
    expect(staleJob.remove).toHaveBeenCalledTimes(1);
  });

  it('honours DRIVER_DELIVERY_TIMEOUT_MINUTES', async () => {
    timeoutMinutes = 30;
    await order({
      status: OrderStatus.DRIVER_ASSIGNED,
      driverId: new Types.ObjectId(),
      driverAssignedAt: new Date(NOW.getTime() - 31 * MINUTE),
    });

    expect(await service.releaseOverdueAssignments(NOW)).toBe(1);
  });

  it('acts once when the job and the sweep both reach the same order', async () => {
    const driverId = new Types.ObjectId();
    const id = await order({
      status: OrderStatus.DRIVER_ASSIGNED,
      driverId,
      driverAssignedAt: new Date(NOW.getTime() - 61 * MINUTE),
    });

    const [byJob, bySweep] = await Promise.all([
      service.autoUnassignOnTimeout(id.toString(), driverId.toString()),
      service.releaseOverdueAssignments(NOW),
    ]);

    expect(Number(byJob) + bySweep).toBe(1);
    expect((await read(id))?.['driverUnassignments']).toHaveLength(1);
    expect(await service.releaseOverdueAssignments(NOW)).toBe(0);
  });
});
