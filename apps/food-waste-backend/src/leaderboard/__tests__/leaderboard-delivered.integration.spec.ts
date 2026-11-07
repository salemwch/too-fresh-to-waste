/**
 * A delivered order saves bags on the merchant leaderboard exactly as a
 * picked-up one does, against a real MongoDB. Every reader here listed only
 * PICKED_UP and COMPLETED, so a merchant's deliveries never counted, and the
 * Redis scores dropped them again at each rewarm
 * (`.claude/work/order-handover-code.md`, finding 7).
 *
 * Each case starts from an empty collection holding one order of its kind,
 * so a reader that ranks everyone can only be seeing that order.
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
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { LeaderboardCacheService } from '../leaderboard-cache.service';
import { LeaderboardService } from '../leaderboard.service';

const MONGO_URI = requireMongoTestUri();
const BAGS = 3;

const expectedBags = (kind: FulfilmentKind): number => (isFulfilledKind(kind) ? BAGS : 0);

describe('Merchant leaderboard counts a delivered order like a picked-up one (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: LeaderboardService;
  let cache: LeaderboardCacheService;
  const zAdd = jest.fn();

  const merchantId = new Types.ObjectId();
  const establishmentId = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `leaderboard_delivered_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    await orderModel.init();

    service = Object.create(LeaderboardService.prototype) as LeaderboardService;
    Object.assign(service, { orderModel });

    // Redis stands in as a recorder: the warm-up's only input is the aggregation.
    const client = { set: jest.fn(), del: jest.fn(), zAdd };
    cache = Object.create(LeaderboardCacheService.prototype) as LeaderboardCacheService;
    Object.assign(cache, {
      orderModel,
      redisService: { getClient: jest.fn().mockResolvedValue(client) },
      logger: { log: jest.fn(), warn: jest.fn() },
    });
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
        createdAt: new Date('2026-10-01T09:00:00Z'),
      }),
    );
  };

  it.each(FULFILMENT_KINDS)('getMealsSaved: a %s order', async kind => {
    await seed(kind);
    expect(await service.getMealsSaved(merchantId.toString())).toBe(expectedBags(kind));
  });

  it.each(FULFILMENT_KINDS)('getMerchantRank: a %s order', async kind => {
    await seed(kind);
    const rank = await service.getMerchantRank(merchantId.toString(), establishmentId.toString());
    expect(rank.mealsSaved).toBe(expectedBags(kind));
    expect(rank.totalParticipants).toBe(expectedBags(kind) > 0 ? 1 : 0);
  });

  it.each(FULFILMENT_KINDS)('getLeaderboard: a %s order', async kind => {
    await seed(kind);
    const board = await service.getLeaderboard(10);
    expect(board.map(e => [e.establishmentId, e.mealsSaved])).toEqual(
      expectedBags(kind) > 0 ? [[establishmentId.toString(), BAGS]] : [],
    );
  });

  it.each(FULFILMENT_KINDS)('warmMerchantCache: a %s order', async kind => {
    await seed(kind);
    zAdd.mockClear();
    await cache.warmMerchantCache();
    if (expectedBags(kind) > 0) {
      expect(zAdd).toHaveBeenCalledWith(expect.any(String), [
        { score: BAGS, value: merchantId.toString() },
      ]);
    } else {
      expect(zAdd).not.toHaveBeenCalled();
    }
  });
});
