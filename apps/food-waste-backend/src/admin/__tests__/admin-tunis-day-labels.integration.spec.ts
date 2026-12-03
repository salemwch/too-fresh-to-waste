/**
 * The days the admin screens name are Tunis days, against a real MongoDB.
 *
 * - Audit statistics (`GET /admin/analytics/audit-stats`, the daily trend on
 *   the admin dashboard) bucketed by `$dateToString` with no timezone, so an
 *   action at 00:30 in Tunis was drawn on the day before.
 * - A user's "most active day" (`GET /admin/users/:id/activity`) grouped
 *   events with `Date.toDateString()`, the server's zone (UTC in production).
 * - An establishment's monthly revenue bucketed by `$year`/`$month` in UTC,
 *   so the first hour of a Tunis month went to the previous one. The field is
 *   dropped by `EstablishmentMapper.toStatsInterface` before the response, so
 *   it is proven here on the private method, the only place it is visible.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { AdminAction } from '../interfaces/admin-analytics.interface';
import { AdminAuditLogSchema } from '../schemas/admin-audit-log.schema';
import { AdminAuditService } from '../services/admin-audit.service';
import { EstablishmentManagementService } from '../services/establishment-management.service';
import { UserManagementService } from '../services/user-management.service';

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

describe('Admin screens name Tunis days (real MongoDB)', () => {
  let connection: Connection;
  let auditLogModel: Model<never>;
  let userModel: Model<never>;
  let orderModel: Model<never>;
  let auditService: AdminAuditService;
  let userManagement: UserManagementService;
  let establishmentManagement: EstablishmentManagementService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_tunis_day_labels_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    auditLogModel = connection.model(
      'AdminAuditLog',
      AdminAuditLogSchema,
    ) as unknown as Model<never>;
    userModel = connection.model('User', UserSchema) as unknown as Model<never>;
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<never>;

    auditService = new AdminAuditService(auditLogModel as never);
    userManagement = new UserManagementService(
      userModel as never,
      orderModel as never,
      auditService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    establishmentManagement = new EstablishmentManagementService(
      connection.model('Establishment', EstablishmentSchema) as never,
      orderModel as never,
      connection.model('Offer', OfferSchema) as never,
      auditService,
      {} as never,
      {} as never,
      {} as never,
      { del: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never, // storeStop: no status change here
      {} as never, // storePages: no status change here
      {} as never, // defaultBag: no status change here
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await auditLogModel.collection.deleteMany({});
    await userModel.collection.deleteMany({});
    await orderModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function auditAt(targetId: string, ...instants: string[]): Promise<void> {
    for (const timestamp of instants) {
      await auditLogModel.collection.insertOne({
        adminId: new Types.ObjectId(),
        adminEmail: 'admin@test.tn',
        action: AdminAction.USER_UPDATED,
        targetType: 'user',
        targetId,
        ipAddress: '127.0.0.1',
        userAgent: 'jest',
        timestamp: new Date(timestamp),
      } as never);
    }
  }

  describe('audit statistics', () => {
    it('draws an action at 00:30 in Tunis on its Tunis day', async () => {
      await auditAt(
        'u1',
        '2026-03-01T12:00:00.000Z', // 1 March 13:00 in Tunis
        '2026-03-01T23:30:00.000Z', // 2 March 00:30 in Tunis
      );

      freezeDate('2026-03-05T12:00:00.000Z');
      const stats = await auditService.getAuditStatistics(30);

      expect(stats.dailyActivity).toEqual([
        { _id: '2026-03-01', count: 1 },
        { _id: '2026-03-02', count: 1 },
      ]);
    });
  });

  describe("a user's most active day", () => {
    it('counts the events of the Tunis day, named as before', async () => {
      const userId = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id: userId,
        email: 'u@test.tn',
        firstName: 'Amel',
        lastName: 'B',
        role: 'consumer',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      } as never);
      await auditAt(
        userId.toHexString(),
        '2026-03-01T12:00:00.000Z', // Sunday 1 March in Tunis
        '2026-03-01T23:10:00.000Z', // Monday 2 March 00:10 in Tunis
        '2026-03-01T23:20:00.000Z', // Monday 2 March 00:20 in Tunis
      );

      freezeDate('2026-03-05T12:00:00.000Z');
      const activity = await userManagement.getUserActivity(userId.toHexString(), 30);

      expect(activity.metrics.mostActiveDay).toBe('Mon Mar 02 2026');
    });
  });

  describe("an establishment's monthly revenue", () => {
    it('puts an order at 00:30 on 1 March in Tunis in March', async () => {
      const establishmentId = new Types.ObjectId();
      for (const createdAt of ['2026-02-15T12:00:00.000Z', '2026-02-28T23:30:00.000Z']) {
        const _id = new Types.ObjectId();
        await orderModel.collection.insertOne({
          _id,
          orderNumber: `ORD-${_id.toHexString()}`,
          establishmentId,
          status: OrderStatus.PICKED_UP,
          pricing: { subtotal: 10, deliveryFee: 0, total: 10 },
          pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
          createdAt: new Date(createdAt),
        } as never);
      }

      const monthly = await (
        establishmentManagement as unknown as {
          getMonthlyRevenue: (
            id: Types.ObjectId,
            filter: { $gte: Date; $lte: Date },
          ) => Promise<Array<{ month: string; revenue: number; orders: number }>>;
        }
      ).getMonthlyRevenue(establishmentId, {
        $gte: new Date('2026-01-01T00:00:00.000Z'),
        $lte: new Date('2026-04-01T00:00:00.000Z'),
      });

      expect(monthly).toEqual([
        { month: '2026-02', revenue: 10, orders: 1 },
        { month: '2026-03', revenue: 10, orders: 1 },
      ]);
    });
  });
});
