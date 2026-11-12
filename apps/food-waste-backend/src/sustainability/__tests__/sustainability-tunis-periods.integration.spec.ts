/**
 * The merchant's sustainability figures use Tunis days and months, against a
 * real MongoDB.
 *
 * - The monthly bag goal: "this month" started at the 1st, 00:00 in the
 *   server's zone. The server runs in UTC, so between 00:00 and 01:00 in Tunis
 *   on the 1st the goal still showed last month's bags under last month's
 *   label, and for the rest of the month a bag sold in that first hour counted
 *   towards the month before.
 * - The "Since <day>" label on carbon and social impact: a Tunis midnight is
 *   23:00 UTC the day before, so a label read in UTC named the previous day
 *   for every period the dashboard resolves (today, 7d, 30d, month).
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { resolveSalesPeriod } from '../../merchant-sales/merchant-sales.period';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { MerchantGoalSchema, type MerchantGoalDocument } from '../schemas/merchant-goal.schema';
import { SustainabilityService } from '../services/sustainability.service';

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

describe('SustainabilityService - Tunis days and months (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: SustainabilityService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `monthly_goal_tunis_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const goalModel = connection.model(
      'MerchantGoal',
      MerchantGoalSchema,
    ) as unknown as Model<MerchantGoalDocument>;

    service = new SustainabilityService(orderModel, goalModel);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A picked-up order of `bags` bags for `merchantId`, created at `createdAt`. */
  async function sold(merchantId: Types.ObjectId, createdAt: string, bags: number): Promise<void> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(),
      merchantId,
      establishmentId: new Types.ObjectId(),
      status: OrderStatus.PICKED_UP,
      items: [{ offerId: new Types.ObjectId(), quantity: bags }],
      pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
      createdAt: new Date(createdAt),
    });
  }

  it('starts the month at midnight in Tunis on the 1st, still the last day in UTC', async () => {
    const merchant = new Types.ObjectId();
    await sold(merchant, '2026-02-15T12:00:00.000Z', 5); // February: last month
    await sold(merchant, '2026-02-28T22:59:59.999Z', 3); // the last ms of February in Tunis
    await sold(merchant, '2026-02-28T23:00:00.000Z', 2); // 1 March, midnight in Tunis
    await sold(merchant, '2026-02-28T23:10:00.000Z', 1); // 1 March, 00:10 in Tunis

    freezeDate('2026-02-28T23:30:00.000Z'); // 1 March 00:30 in Tunis, still February in UTC
    const goal = await service.getMonthlyGoal(merchant.toString(), {
      kind: 'merchant',
      merchantId: merchant.toString(),
    });

    expect(goal.currentMonthBags).toBe(3);
    expect(goal.month).toBe('2026-03');
  });

  it("keeps a bag sold at 00:10 in Tunis on the 1st in that month's count all month", async () => {
    const merchant = new Types.ObjectId();
    await sold(merchant, '2026-01-31T22:50:00.000Z', 4); // 31 January 23:50 in Tunis
    await sold(merchant, '2026-01-31T23:10:00.000Z', 6); // 1 February 00:10 in Tunis

    freezeDate('2026-02-28T22:30:00.000Z'); // 28 February 23:30 in Tunis
    const goal = await service.getMonthlyGoal(merchant.toString(), {
      kind: 'merchant',
      merchantId: merchant.toString(),
    });

    expect(goal.currentMonthBags).toBe(6);
    expect(goal.month).toBe('2026-02');
  });

  it('labels the month as Tunis sees it on New Year, not the UTC year', async () => {
    const merchant = new Types.ObjectId();
    await sold(merchant, '2026-12-31T23:10:00.000Z', 2); // 1 January 2027, 00:10 in Tunis

    freezeDate('2026-12-31T23:30:00.000Z');
    const goal = await service.getMonthlyGoal(merchant.toString(), {
      kind: 'merchant',
      merchantId: merchant.toString(),
    });

    expect(goal.month).toBe('2027-01');
    expect(goal.currentMonthBags).toBe(2);
  });

  it("does not count another merchant's bags", async () => {
    const [merchant, other] = [new Types.ObjectId(), new Types.ObjectId()];
    await sold(other, '2026-02-28T23:10:00.000Z', 9);

    freezeDate('2026-02-28T23:30:00.000Z');
    const goal = await service.getMonthlyGoal(merchant.toString(), {
      kind: 'merchant',
      merchantId: merchant.toString(),
    });

    expect(goal.currentMonthBags).toBe(0);
    expect(goal.month).toBe('2026-03');
  });

  describe('the "Since" label on carbon and social impact', () => {
    // What the controller passes for period=month on 10 March: 1 March,
    // midnight in Tunis, which is 23:00 UTC on 28 February.
    const marchInTunis = resolveSalesPeriod('month', new Date('2026-03-10T12:00:00.000Z')).from;

    it('names the Tunis day the period starts on, not the UTC day before', async () => {
      const merchant = new Types.ObjectId().toString();
      expect(marchInTunis?.toISOString()).toBe('2026-02-28T23:00:00.000Z');

      const carbon = await service.getCarbonMetrics(
        { kind: 'merchant', merchantId: merchant },
        marchInTunis ?? undefined,
      );
      const social = await service.getSocialImpact(
        { kind: 'merchant', merchantId: merchant },
        marchInTunis ?? undefined,
      );

      expect(carbon.periodLabel).toBe('Since 2026-03-01');
      expect(social.periodLabel).toBe('Since 2026-03-01');
    });

    it('keeps the day of a caller-supplied date', async () => {
      const merchant = new Types.ObjectId().toString();
      const since = new Date('2025-01-01'); // `since=2025-01-01`, parsed as UTC midnight

      const carbon = await service.getCarbonMetrics(
        { kind: 'merchant', merchantId: merchant },
        since,
      );
      const social = await service.getSocialImpact(
        { kind: 'merchant', merchantId: merchant },
        since,
      );

      expect(carbon.periodLabel).toBe('Since 2025-01-01');
      expect(social.periodLabel).toBe('Since 2025-01-01');
    });

    it('says all time when there is no start', async () => {
      const merchant = new Types.ObjectId().toString();

      const carbon = await service.getCarbonMetrics({ kind: 'merchant', merchantId: merchant });
      const social = await service.getSocialImpact({ kind: 'merchant', merchantId: merchant });

      expect(carbon.periodLabel).toBe('All time');
      expect(social.periodLabel).toBe('All time');
    });
  });
});
