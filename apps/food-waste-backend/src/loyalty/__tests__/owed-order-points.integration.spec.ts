/**
 * An order whose points were never paid is found from the orders and paid -
 * against a real MongoDB replica set.
 *
 * `order.completed` runs in process, once. If paying the order's points fails
 * (the account write throws, the process stops), nothing redelivers it and the
 * order's row is never written, so the row-based retry cannot see it either.
 * The order itself is the record: a completed order (PICKED_UP, COMPLETED for
 * a Konnect pickup, DELIVERED) with no points row of its own is owed. A sweep
 * looks back over a bounded window, through an index, and pays each owed
 * order through the same idempotent path as the event, so exactly once.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { MonthlyBagGoalService } from '../../community-goal/community-goal.service';
import type { DonationsService } from '../../donations/donations.service';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import type { VotingService } from '../../voting/voting.service';
import { OrderEventsListener } from '../listeners/order-events.listener';
import { LoyaltyService } from '../loyalty.service';
import {
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import { GamificationService } from '../services/gamification.service';
import type { LeaderboardNotificationService } from '../services/leaderboard-notification.service';
import { OwedOrderPointsService } from '../services/owed-order-points.service';

const MONGO_URI = requireMongoTestUri();
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type Row = Record<string, unknown>;
type Ctor<T> = new (...args: unknown[]) => T;

const sideChannel = <T>(): T =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as unknown as T;

describe('Owed order points are paid from the orders - real MongoDB replica set', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let orders: Model<OrderDocument>;
  let cycles: Model<VotingCycleDocument>;
  let loyalty: LoyaltyService;
  let gamification: GamificationService;
  let listener: OrderEventsListener;
  let owed: OwedOrderPointsService;

  const accountWith = async (fields: Row = {}): Promise<string> => {
    const userId = new Types.ObjectId();
    await accounts.collection.insertOne({
      userId,
      totalPoints: 0,
      availablePoints: 0,
      lifetimePointsEarned: 0,
      totalOrdersCount: 0,
      totalBagsSaved: 0,
      currentTier: 'Bronze',
      badges: [],
      pointsHistory: [],
      isActive: true,
      joinedAt: new Date('2026-01-01T00:00:00.000Z'),
      ...fields,
    });
    return userId.toHexString();
  };

  const stored = async (userId: string): Promise<Row> => {
    const doc = await accounts.collection.findOne({ userId: new Types.ObjectId(userId) });
    return (doc ?? {}) as Row;
  };

  const rowsWithCode = async (userId: string, code: string): Promise<Row[]> => {
    const history = ((await stored(userId))['pointsHistory'] ?? []) as Row[];
    return history.filter(r => r['reasonCode'] === code);
  };

  /** A completed order as the order flows store it, `ago` before now. */
  const orderOf = async (
    customerId: string,
    opts: { status?: string; ago?: number; bags?: number; delivered?: boolean } = {},
  ): Promise<string> => {
    const at = new Date(Date.now() - (opts.ago ?? HOUR_MS));
    const delivered = opts.delivered === true;
    const _id = new Types.ObjectId();
    await orders.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(customerId),
      merchantId: new Types.ObjectId(),
      establishmentId: new Types.ObjectId(),
      items: [{ offerId: new Types.ObjectId(), quantity: opts.bags ?? 2 }],
      pricing: { subtotal: 20, total: 20 },
      deliveryMode: delivered ? 'delivery' : 'pickup',
      paymentDetails: { method: 'cash_on_pickup' },
      pickupDetails: { qrCode: `qr-${_id.toHexString()}` },
      status: opts.status ?? (delivered ? 'delivered' : 'picked_up'),
      ...(delivered ? { deliveredAt: at } : { pickedUpAt: at }),
      createdAt: new Date(at.getTime() - HOUR_MS),
    });
    return _id.toHexString();
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `owed_order_points_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    accounts = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    orders = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    cycles = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
    await accounts.init();
    await orders.init();
    await cycles.init();
  }, 120_000);

  beforeEach(async () => {
    await accounts.deleteMany({});
    await orders.collection.deleteMany({});
    await cycles.deleteMany({});

    loyalty = new LoyaltyService(
      accounts,
      orders,
      {} as unknown as DonationsService,
      sideChannel<LeaderboardCacheService>(),
      sideChannel<LeaderboardNotificationService>(),
    );
    gamification = new (GamificationService as unknown as Ctor<GamificationService>)(
      accounts,
      {},
      {},
      loyalty,
      {},
      cycles,
    );
    listener = new OrderEventsListener(
      loyalty,
      gamification,
      sideChannel<MonthlyBagGoalService>(),
      sideChannel<LeaderboardCacheService>(),
      sideChannel<VotingService>(),
    );
    owed = new (OwedOrderPointsService as unknown as Ctor<OwedOrderPointsService>)(
      orders,
      accounts,
      listener,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it.each([
    ['a picked-up order', { status: 'picked_up' }, 'ORDER_PICKUP'],
    ['a Konnect pickup (COMPLETED)', { status: 'completed' }, 'ORDER_PICKUP'],
    ['a delivered order', { delivered: true }, 'ORDER_DELIVERY'],
  ] as const)(
    '%s whose points failed to pay is paid by the sweep, once',
    async (_l, opts, code) => {
      const userId = await accountWith();
      const orderId = await orderOf(userId, { ...opts, bags: 3 });

      expect(await owed.payOwedOrders()).toBe(1);
      expect(await owed.payOwedOrders()).toBe(0);

      const rows = await rowsWithCode(userId, code);
      expect(rows).toHaveLength(1);
      expect(String(rows[0]?.['orderId'])).toBe(orderId);
      expect(rows[0]).not.toHaveProperty('completionPending');
      expect(await stored(userId)).toMatchObject({
        availablePoints: 30,
        totalOrdersCount: 1,
        totalBagsSaved: 3,
      });
    },
  );

  it('an order the event already paid is left alone', async () => {
    const userId = await accountWith();
    const orderId = await orderOf(userId);
    await loyalty.addPoints(
      userId,
      { amount: 20, reason: 'Order pickup completed - 2 bag(s)', orderId, bagCount: 2 },
      { code: 'ORDER_PICKUP' as never },
    );
    const pay = jest.spyOn(loyalty, 'addPoints');

    expect(await owed.payOwedOrders()).toBe(0);

    expect(pay).not.toHaveBeenCalled();
  });

  it('an order paid before reason codes (text only) is left alone, and a review row does not count as paid', async () => {
    const paidUser = await accountWith();
    const paidOrder = await orderOf(paidUser);
    await accounts.collection.updateOne({ userId: new Types.ObjectId(paidUser) }, {
      $push: {
        pointsHistory: {
          amount: 20,
          type: 'earned',
          reason: 'Order pickup completed - 2 bag(s)',
          orderId: new Types.ObjectId(paidOrder),
          createdAt: new Date(),
        },
      },
    } as never);
    const reviewedUser = await accountWith();
    const reviewedOrder = await orderOf(reviewedUser);
    await accounts.collection.updateOne({ userId: new Types.ObjectId(reviewedUser) }, {
      $push: {
        pointsHistory: {
          amount: 10,
          type: 'earned',
          reason: 'Review submitted for order',
          reasonCode: 'REVIEW_SUBMITTED',
          orderId: new Types.ObjectId(reviewedOrder),
          createdAt: new Date(),
        },
      },
    } as never);

    expect(await owed.payOwedOrders()).toBe(1);

    expect(await rowsWithCode(paidUser, 'ORDER_PICKUP')).toHaveLength(0);
    expect(await rowsWithCode(reviewedUser, 'ORDER_PICKUP')).toHaveLength(1);
  });

  it('a customer with no loyalty account yet gets one, and the points', async () => {
    const userId = new Types.ObjectId().toHexString();
    await orderOf(userId);

    expect(await owed.payOwedOrders()).toBe(1);

    expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
  });

  // Mutation: the window loses its lower or upper bound, or the status list grows.
  it.each([
    ['completed a minute ago (the event may still be running)', { ago: MINUTE_MS }],
    ['completed outside the look-back window', { ago: 3 * DAY_MS }],
    ['refunded after its pickup', { status: 'refunded' }],
    ['cancelled', { status: 'cancelled' }],
    ['still ready for pickup', { status: 'ready_for_pickup' }],
  ] as const)('an order %s is not paid', async (_l, opts) => {
    const userId = await accountWith();
    await orderOf(userId, opts);

    expect(await owed.payOwedOrders()).toBe(0);

    expect(((await stored(userId))['pointsHistory'] as Row[]).length).toBe(0);
  });

  it('an order whose payment fails again does not hold up the others, and is paid on the next run', async () => {
    const failing = await accountWith();
    const failingOrder = await orderOf(failing, { ago: 2 * HOUR_MS });
    const healthy = await accountWith();
    await orderOf(healthy, { ago: HOUR_MS });
    const real = loyalty.addPoints.bind(loyalty);
    let failed = false;
    jest.spyOn(loyalty, 'addPoints').mockImplementation(async (userId, dto, reason, work) => {
      if (!failed && dto.orderId === failingOrder) {
        failed = true;
        throw new Error('ledger unavailable');
      }
      const result = await real(userId, dto, reason, work);
      return result;
    });

    expect(await owed.payOwedOrders()).toBe(1);
    expect(await rowsWithCode(healthy, 'ORDER_PICKUP')).toHaveLength(1);
    expect(await rowsWithCode(failing, 'ORDER_PICKUP')).toHaveLength(0);

    expect(await owed.payOwedOrders()).toBe(1);
    expect(await rowsWithCode(failing, 'ORDER_PICKUP')).toHaveLength(1);
  });

  it('two runs at the same moment pay an order once', async () => {
    const userId = await accountWith();
    await orderOf(userId);

    await Promise.all([owed.payOwedOrders(), owed.payOwedOrders()]);

    expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
    expect(await stored(userId)).toMatchObject({ availablePoints: 20, totalOrdersCount: 1 });
  });

  // More owed orders than one page: every one is paid, none twice.
  it('pages through the window', async () => {
    const userIds = await Promise.all(
      Array.from({ length: 7 }, async () => {
        const userId = await accountWith();
        return userId;
      }),
    );
    for (const [i, userId] of userIds.entries()) {
      await orderOf(userId, { ago: HOUR_MS + i * MINUTE_MS });
    }

    expect(await owed.payOwedOrders(new Date(), 3)).toBe(7);

    for (const userId of userIds) {
      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
    }
  });

  /** Every IXSCAN stage of a plan, however deep (SORT_MERGE has one per status). */
  const indexScans = (stage: Row): Row[] => {
    const own = stage['stage'] === 'IXSCAN' ? [stage] : [];
    const children = [
      ...(stage['inputStage'] ? [stage['inputStage'] as Row] : []),
      ...((stage['inputStages'] ?? []) as Row[]),
    ];
    return [...own, ...children.flatMap(indexScans)];
  };

  it.each([
    ['pickups', 'pickedUpAt', ['picked_up', 'completed']],
    ['deliveries', 'deliveredAt', ['delivered']],
  ])(
    'reads completed %s through an index bounded on the completion time, not a scan',
    async (_label, field, statuses) => {
      const now = Date.now();
      // The sweep's own query shape: status, a time window, sorted, one page.
      const plan = await orders.collection
        .find({
          status: { $in: statuses },
          [field]: { $gt: new Date(now - 2 * DAY_MS), $lte: new Date(now - 15 * MINUTE_MS) },
        })
        .sort({ [field]: 1 })
        .limit(200)
        .explain('queryPlanner');

      const winning = plan['queryPlanner']['winningPlan'] as Row;
      expect(JSON.stringify(winning)).not.toContain('COLLSCAN');
      // An index on status alone would also be an IXSCAN, but would read every
      // completed order ever and sort them in memory: the window must bound the scan.
      const scans = indexScans(winning);
      expect(scans.length).toBeGreaterThan(0);
      for (const scan of scans) {
        expect(Object.keys(scan['keyPattern'] as Row)).toEqual(['status', field]);
      }
      expect(JSON.stringify(winning)).not.toContain('"stage":"SORT"');
    },
  );
});
