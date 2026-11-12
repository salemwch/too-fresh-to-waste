/**
 * The driver dashboard's earnings roll-up, against a real MongoDB.
 *
 * "Today", "this week" and "this month" are Tunis days: a driver who delivers
 * at 00:30 in Tunis has earned it today. The server runs in UTC, and the
 * buckets used to start at UTC midnight (`setHours(0, 0, 0, 0)`), so between
 * 00:00 and 01:00 in Tunis the dashboard still showed yesterday's figures,
 * and on a Monday or a 1st it still showed last week's or last month's.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { DriversService } from '../drivers.service';
import { DriverProfileSchema, type DriverProfileDocument } from '../schemas/driver-profile.schema';

const MONGO_URI = requireMongoTestUri();

function freezeDate(now: string): void {
  jest.useFakeTimers({
    now: new Date(now),
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
}

describe('DriversService.getEarningsSummary - Tunis days (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: DriversService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `driver_earnings_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const profileModel = connection.model(
      'DriverProfile',
      DriverProfileSchema,
    ) as unknown as Model<DriverProfileDocument>;

    service = new DriversService(
      orderModel,
      profileModel,
      {} as never,
      { get: () => undefined } as unknown as ConfigService,
      {} as never,
      {} as never,
      { emit: jest.fn() } as never,
      {} as never,
      {} as never, // CommissionService: the pool's pay estimate, not read here
      {} as never, // DriverReportsService
      {} as never, // DriverTrailService
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A delivered order for `driverId`, with what the driver earned on it. */
  async function delivered(
    driverId: Types.ObjectId,
    deliveredAt: string,
    driverEarnings: number,
  ): Promise<void> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(),
      deliveryMode: 'delivery',
      status: OrderStatus.DELIVERED,
      driverId,
      deliveredAt: new Date(deliveredAt),
      driverEarnings,
    });
  }

  it('counts a delivery at 00:30 in Tunis as today, though it is still yesterday in UTC', async () => {
    const driver = new Types.ObjectId();
    await delivered(driver, '2026-10-23T23:30:00.000Z', 3.2); // Sat 00:30 in Tunis

    freezeDate('2026-10-24T00:30:00.000Z'); // Sat 01:30 in Tunis, 00:30 UTC
    const summary = await service.getEarningsSummary(driver.toString());

    expect(summary.today).toBe(3.2);
    expect(summary.deliveriesToday).toBe(1);
  });

  it('starts today at midnight in Tunis, not at midnight UTC', async () => {
    const driver = new Types.ObjectId();
    await delivered(driver, '2026-10-23T22:30:00.000Z', 2); // Fri 23:30 in Tunis: yesterday
    await delivered(driver, '2026-10-23T22:59:59.999Z', 4); // the last ms of Friday in Tunis
    await delivered(driver, '2026-10-23T23:00:00.000Z', 8); // Sat midnight in Tunis: today
    await delivered(driver, '2026-10-23T23:10:00.000Z', 16); // Sat 00:10 in Tunis: today

    freezeDate('2026-10-23T23:30:00.000Z'); // Sat 00:30 in Tunis, still Friday in UTC
    const summary = await service.getEarningsSummary(driver.toString());

    expect(summary.today).toBe(24);
    expect(summary.deliveriesToday).toBe(2);
    expect(summary.allTime).toBe(30);
    expect(summary.deliveriesAllTime).toBe(4);
  });

  it('starts the week on Monday midnight in Tunis', async () => {
    const driver = new Types.ObjectId();
    await delivered(driver, '2026-10-25T12:00:00.000Z', 8); // Sunday: last week
    await delivered(driver, '2026-10-25T23:10:00.000Z', 4); // Mon 00:10 in Tunis: this week

    freezeDate('2026-10-25T23:30:00.000Z'); // Mon 00:30 in Tunis, still Sunday in UTC
    const summary = await service.getEarningsSummary(driver.toString());

    expect(summary.thisWeek).toBe(4);
    expect(summary.today).toBe(4);
  });

  it('keeps Sunday evening in Tunis in the week that started the Monday before', async () => {
    const driver = new Types.ObjectId();
    await delivered(driver, '2026-10-18T22:30:00.000Z', 1); // Sun 18 Oct 23:30 in Tunis: last week
    await delivered(driver, '2026-10-18T23:00:00.000Z', 2); // Mon 19 Oct midnight in Tunis
    await delivered(driver, '2026-10-25T22:00:00.000Z', 4); // Sun 25 Oct 23:00 in Tunis

    freezeDate('2026-10-25T22:30:00.000Z'); // Sun 23:30 in Tunis
    const summary = await service.getEarningsSummary(driver.toString());

    expect(summary.thisWeek).toBe(6);
  });

  it('starts the month on the 1st at midnight in Tunis', async () => {
    const driver = new Types.ObjectId();
    await delivered(driver, '2026-10-31T12:00:00.000Z', 32); // 31 Oct: last month
    await delivered(driver, '2026-10-31T23:10:00.000Z', 16); // 1 Nov 00:10 in Tunis

    freezeDate('2026-10-31T23:30:00.000Z'); // 1 Nov 00:30 in Tunis, still October in UTC
    const summary = await service.getEarningsSummary(driver.toString());

    expect(summary.thisMonth).toBe(16);
    expect(summary.allTime).toBe(48);
  });

  it("does not count another driver's deliveries", async () => {
    const [driver, other] = [new Types.ObjectId(), new Types.ObjectId()];
    await delivered(other, '2026-10-23T23:10:00.000Z', 5);

    freezeDate('2026-10-23T23:30:00.000Z');
    const summary = await service.getEarningsSummary(driver.toString());

    expect(summary).toMatchObject({ today: 0, thisWeek: 0, thisMonth: 0, allTime: 0 });
  });
});
