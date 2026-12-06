/**
 * A delivered order counts in the admin figures exactly as a picked-up one
 * does, against a real MongoDB (`.claude/work/order-handover-code.md`,
 * finding 7):
 *
 * - Establishment stats (completion rate, monthly revenue, popular offers,
 *   retention) listed PICKED_UP and COMPLETED, revenue and popular offers
 *   CONFIRMED as well. An order still being prepared or with a driver has
 *   sold nothing yet and may still be cancelled, and READY_FOR_PICKUP was
 *   never counted, so all four now read the fulfilled statuses only.
 * - Platform order analytics counted only `completed`, which leaves out
 *   PICKED_UP as well as DELIVERED.
 * - The admin top merchants listed PICKED_UP and COMPLETED.
 * - Order stats revenue and the waste-reduction impact already counted
 *   DELIVERED; they are held here too, since they now read the shared list.
 *
 * Each case starts from an empty collection holding one order of its kind,
 * so a platform-wide figure can only be seeing that order.
 *
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  FULFILMENT_KINDS,
  fulfilmentOrder,
  isFulfilledKind,
  type FulfilmentKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { AnalyticsPeriodType } from '../dto/admin-analytics.dto';
import type { AnalyticsPeriod } from '../interfaces/admin-analytics.interface';
import { AdminAnalyticsService } from '../services/admin-analytics.service';
import { EstablishmentManagementService } from '../services/establishment-management.service';
import { LeaderboardManagementService } from '../services/leaderboard-management.service';
import { OrderManagementService } from '../services/order-management.service';

const MONGO_URI = requireMongoTestUri();
const BAGS = 3;
const ORDERED_AT = new Date('2026-10-10T09:00:00Z');
const PERIOD: AnalyticsPeriod = {
  startDate: new Date('2026-10-01T00:00:00Z'),
  endDate: new Date('2026-10-31T00:00:00Z'),
  periodType: AnalyticsPeriodType.MONTH,
};

interface PrivateEstablishmentStats {
  getMonthlyRevenue: (
    id: Types.ObjectId,
    f: object,
  ) => Promise<Array<{ orders: number; revenue: number }>>;
  getPopularOffers: (id: Types.ObjectId, f: object) => Promise<Array<{ totalOrders: number }>>;
  getCustomerRetention: (id: Types.ObjectId, f: object) => Promise<{ totalCustomers: number }>;
}

interface PrivateAdminAnalytics {
  getOrderAnalytics: (
    p: AnalyticsPeriod,
  ) => Promise<{ completedOrders: number; orderCompletionRate: number; totalOrders: number }>;
  calculateWasteReductionImpact: (p: AnalyticsPeriod) => Promise<{ totalBagsSaved: number }>;
}

describe('Admin figures count a delivered order like a picked-up one (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let establishments: EstablishmentManagementService;
  let adminAnalytics: PrivateAdminAnalytics;
  let leaderboard: LeaderboardManagementService;
  let orderManagement: OrderManagementService;

  const merchantId = new Types.ObjectId();
  const establishmentId = new Types.ObjectId();
  const offerId = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_delivered_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    await orderModel.init();
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    await establishmentModel.collection.insertOne({ _id: establishmentId, name: 'Delivered Shop' });

    const unused = {} as never;
    establishments = new EstablishmentManagementService(
      establishmentModel,
      orderModel,
      offerModel,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused, // storeStop: no status change here
      unused, // storePages: no status change here
      unused, // defaultBag: no status change here
    );

    const analytics = Object.create(AdminAnalyticsService.prototype) as AdminAnalyticsService;
    Object.assign(analytics, { orderModel, logger: { error: jest.fn() } });
    adminAnalytics = analytics as unknown as PrivateAdminAnalytics;

    leaderboard = Object.create(
      LeaderboardManagementService.prototype,
    ) as LeaderboardManagementService;
    Object.assign(leaderboard, { orderModel });

    orderManagement = Object.create(OrderManagementService.prototype) as OrderManagementService;
    Object.assign(orderManagement, { orderModel });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const seed = async (kind: FulfilmentKind): Promise<void> => {
    await orderModel.collection.deleteMany({});
    await orderModel.collection.insertOne(
      fulfilmentOrder({
        kind,
        merchantId,
        establishmentId,
        customerId: new Types.ObjectId(),
        quantity: BAGS,
        createdAt: ORDERED_AT,
        offerId,
      }),
    );
  };

  describe('establishment stats', () => {
    const dateFilter = { $gte: PERIOD.startDate, $lte: PERIOD.endDate };
    const privateStats = (): PrivateEstablishmentStats =>
      establishments as unknown as PrivateEstablishmentStats;

    it.each(FULFILMENT_KINDS)('completion rate: a %s order', async kind => {
      await seed(kind);
      const stats = await establishments.getEstablishmentStats(establishmentId.toString(), {
        startDate: PERIOD.startDate.toISOString(),
        endDate: PERIOD.endDate.toISOString(),
      } as never);
      expect(stats.totalOrders).toBe(1);
      expect(stats.completionRate).toBe(isFulfilledKind(kind) ? 100 : 0);
    });

    it.each(FULFILMENT_KINDS)('monthly revenue: a %s order', async kind => {
      await seed(kind);
      const months = await privateStats().getMonthlyRevenue.call(
        establishments,
        establishmentId,
        dateFilter,
      );
      expect(months.map(m => m.orders)).toEqual(isFulfilledKind(kind) ? [1] : []);
    });

    // The delivery fee is the driver's and the platform's, not the shop's: only
    // the food counts, so a delivered order earns the shop what a pickup does.
    it.each(['picked_up', 'delivered'] as const)(
      'monthly revenue is the food of a %s order, never its delivery fee',
      async kind => {
        await seed(kind);
        const order = await orderModel.collection.findOne({});
        const pricing = order?.['pricing'] as { subtotal: number; total: number };
        const months = await privateStats().getMonthlyRevenue.call(
          establishments,
          establishmentId,
          dateFilter,
        );
        expect(months.map(m => m.revenue)).toEqual([pricing.subtotal]);
        if (kind === 'delivered') {
          expect(pricing.total).toBeGreaterThan(pricing.subtotal);
        }
      },
    );

    it.each(FULFILMENT_KINDS)('popular offers: a %s order', async kind => {
      await seed(kind);
      const offers = await privateStats().getPopularOffers.call(
        establishments,
        establishmentId,
        dateFilter,
      );
      expect(offers.map(o => o.totalOrders)).toEqual(isFulfilledKind(kind) ? [BAGS] : []);
    });

    it.each(FULFILMENT_KINDS)('customer retention: a %s order', async kind => {
      await seed(kind);
      const retention = await privateStats().getCustomerRetention.call(
        establishments,
        establishmentId,
        dateFilter,
      );
      expect(retention.totalCustomers).toBe(isFulfilledKind(kind) ? 1 : 0);
    });
  });

  it.each(FULFILMENT_KINDS)('platform order analytics: a %s order', async kind => {
    await seed(kind);
    const result = await adminAnalytics.getOrderAnalytics.call(adminAnalytics, PERIOD);
    expect(result.totalOrders).toBe(1);
    expect(result.completedOrders).toBe(isFulfilledKind(kind) ? 1 : 0);
    expect(result.orderCompletionRate).toBe(isFulfilledKind(kind) ? 100 : 0);
  });

  it.each(FULFILMENT_KINDS)('waste-reduction impact: a %s order', async kind => {
    await seed(kind);
    const result = await adminAnalytics.calculateWasteReductionImpact.call(adminAnalytics, PERIOD);
    expect(result.totalBagsSaved).toBe(isFulfilledKind(kind) ? BAGS : 0);
  });

  it.each(FULFILMENT_KINDS)('admin top merchants: a %s order', async kind => {
    await seed(kind);
    const top = await leaderboard.getTopMerchants(3);
    expect(top.map(t => [t.establishmentId, t.bagsSaved])).toEqual(
      isFulfilledKind(kind) ? [[establishmentId.toString(), BAGS]] : [],
    );
  });

  it.each(FULFILMENT_KINDS)('order stats revenue: a %s order', async kind => {
    await seed(kind);
    const order = await orderModel.collection.findOne({});
    const total = (order?.['pricing'] as { total: number }).total;
    const stats = await orderManagement.getOrderStats();
    expect(stats.totalRevenue).toBe(isFulfilledKind(kind) ? total : 0);
  });
});
