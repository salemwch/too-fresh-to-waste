/**
 * `GET /merchant-wins` over real HTTP against a real MongoDB replica set.
 *
 * The "My wins" page must show the money of the earnings card, never more:
 * the same orders, bags counted from exactly those orders, customers split
 * into first-time and returning without counting anyone twice, a location
 * manager pinned to the assigned shop, another merchant's shop never read,
 * and the community fund as it really stands
 * (`.claude/work/merchant-wins-page.md`).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/merchant-wins
 */
import { DonationGoalCategory, UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import mongoose, { Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { DonationsService } from '../../donations/donations.service';
import { DonationPoolSchema } from '../../donations/schemas/donation-pool.schema';
import { DonationPoolSnapshotSchema } from '../../donations/schemas/donation-pool-snapshot.schema';
import { UserDonationSchema } from '../../donations/schemas/user-donation.schema';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { PLATFORM_FOOD_SHARE } from '../../orders/utils/order-pricing.util';
import { FundLedgerService } from '../../sustainability/services/fund-ledger.service';
import { SustainabilityService } from '../../sustainability/services/sustainability.service';
import { MerchantWinsController } from '../merchant-wins.controller';
import { MerchantWinsService } from '../merchant-wins.service';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

describe('GET /merchant-wins (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let donations: DonationsService;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const shopA = new Types.ObjectId();
  const shopC = new Types.ObjectId();
  const shopB = new Types.ObjectId();
  const c1 = new Types.ObjectId();
  const c2 = new Types.ObjectId();
  const c3 = new Types.ObjectId();
  const c4 = new Types.ObjectId();

  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };
  const MANAGER: Caller = {
    userId: new Types.ObjectId().toHexString(),
    role: UserRole.LOCATION_MANAGER,
    assignedEstablishmentId: shopC.toHexString(),
  };

  /** One second ago is this month (Tunis) unless the test runs in the month's first second. */
  const thisMonth = new Date(Date.now() - 1000);
  const lastMonth = DateTime.now()
    .setZone('Africa/Tunis')
    .startOf('month')
    .minus({ days: 3 })
    .toJSDate();

  async function wins(query: string, who: Caller): Promise<{ status: number; data: Json }> {
    caller = who;
    const path = `/merchant-wins${query ? `?${query}` : ''}`;
    const res = await fetch(`${base}${path}`);
    if (res.status === 200) {
      await assertFetchContract('GET', path, res);
    }
    const json = (await res.json()) as Json;
    return { status: res.status, data: json['data'] as Json };
  }

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `merchant_wins_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const orderModel = connection.model('Order', OrderSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    const userDonationModel = connection.model('UserDonation', UserDonationSchema);
    const donationPoolModel = connection.model('DonationPool', DonationPoolSchema);
    const snapshotModel = connection.model('DonationPoolSnapshot', DonationPoolSnapshotSchema);

    const sales = Object.create(MerchantSalesService.prototype) as MerchantSalesService;
    Object.assign(sales, {
      orderModel,
      configService: {
        get: (k: string) =>
          k === 'COMMISSION_MODEL_EFFECTIVE_AT' ? '2026-01-01T00:00:00+01:00' : undefined,
      },
      sentry: { captureMessage: jest.fn() },
      logger: { error: jest.fn() },
      cache: { acquireOnce: jest.fn().mockResolvedValue(true) },
    });
    const sustainability = Object.create(SustainabilityService.prototype) as SustainabilityService;
    Object.assign(sustainability, { orderModel });
    donations = Object.create(DonationsService.prototype) as DonationsService;
    Object.assign(donations, {
      donationPoolModel,
      snapshotModel,
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    const service = new MerchantWinsService(
      sales,
      sustainability,
      new FundLedgerService(userDonationModel as never, establishmentModel as never),
      donations,
      {
        getOrSet: async (_key: string, load: () => Promise<unknown>) => {
          const value = await load();
          return value;
        },
      } as never,
      userDonationModel as never,
      establishmentModel as never,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [MerchantWinsController],
      providers: [{ provide: MerchantWinsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    const shop = (_id: Types.ObjectId, ownerId: Types.ObjectId, name: string, rating: Json) => ({
      _id,
      ownerId,
      name,
      isDeleted: false,
      ...rating,
    });
    await establishmentModel.collection.insertMany([
      shop(shopA, owner, 'Shop A', { averageRating: 4.5, totalReviews: 2 }),
      shop(shopC, owner, 'Shop C', { averageRating: 5, totalReviews: 1 }),
      shop(shopB, otherMerchant, 'Shop B', { averageRating: 3, totalReviews: 9 }),
    ] as never[]);

    const order = (
      establishmentId: Types.ObjectId,
      customerId: Types.ObjectId,
      moment: Date | null,
      subtotal: number,
      quantity: number,
      extra: Json = {},
    ) => {
      const _id = new Types.ObjectId();
      return {
        _id,
        orderNumber: `ORD-${_id.toHexString().slice(-8)}`,
        merchantId: establishmentId.equals(shopB) ? otherMerchant : owner,
        establishmentId,
        customerId,
        status: OrderStatus.PICKED_UP,
        deliveryMode: 'pickup',
        isDeleted: false,
        items: [{ offerId: new Types.ObjectId(), offerTitle: 'Panier', quantity }],
        // The price before the discount is subtotal + discountAmount: half off.
        pricing: { subtotal, discountAmount: subtotal, deliveryFee: 0, total: subtotal },
        pickupDetails: {
          pickupCode: _id.toHexString().slice(-6),
          qrCode: `QR-${_id.toHexString()}`,
        },
        ...(moment
          ? {
              pickedUpAt: moment,
              commission: {
                model: 'V2',
                kind: 'NORMAL',
                accrued: round3(subtotal * PLATFORM_FOOD_SHARE),
                settled: 0,
                merchantAmount: subtotal,
                dueBefore: 0,
                dueAfter: 0,
                appliedAt: moment,
              },
            }
          : {}),
        createdAt: moment ?? thisMonth,
        ...extra,
      };
    };
    await orderModel.collection.insertMany([
      // c1: a customer since last month, back this month -> returning.
      order(shopA, c1, lastMonth, 10, 1),
      order(shopA, c1, thisMonth, 8, 2),
      // c2: first order this month, twice -> first-time, counted once.
      order(shopA, c2, thisMonth, 5, 1),
      order(shopA, c2, thisMonth, 5, 1),
      // c3: first order this month at the other shop.
      order(shopC, c3, thisMonth, 6, 3),
      // c4: refunded after pickup, and an order not picked up: neither counts.
      order(shopA, c4, thisMonth, 30, 9, { status: OrderStatus.REFUNDED }),
      order(shopA, c4, null, 30, 9, { status: OrderStatus.PENDING }),
      // Another merchant's sale to c1: never part of the owner's figures.
      order(shopB, c1, thisMonth, 40, 4),
    ] as never[]);

    const donation = (
      merchantId: Types.ObjectId,
      establishmentId: Types.ObjectId,
      amount: number,
      extra: Json = {},
    ) => ({
      userId: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      donationPoolId: new Types.ObjectId(),
      merchantId,
      establishmentId,
      goalCategoryAtContribution: DonationGoalCategory.TSHIRTS,
      amount,
      currency: 'TND',
      contributedAt: thisMonth,
      isDeleted: false,
      ...extra,
    });
    await userDonationModel.collection.insertMany([
      donation(owner, shopA, 12),
      donation(owner, shopC, 3),
      // 6 TND toward trousers, the category the fund buys now: 40% of one pair.
      donation(owner, shopA, 6, { goalCategoryAtContribution: DonationGoalCategory.PANTS }),
      donation(otherMerchant, shopB, 1),
      // A reversed donation: its merchant is not one of the fund's businesses.
      donation(new Types.ObjectId(), new Types.ObjectId(), 2, { isDeleted: true }),
    ] as never[]);

    await donationPoolModel.collection.insertOne({
      currentAmount: 400,
      targetAmount: 3000,
      mealCount: 0,
      contributorCount: 3,
      totalDistributed: 0,
      status: 'ACTIVE',
      cause: 'Community Food Relief',
      activeGoalCategory: DonationGoalCategory.PANTS,
      startDate: lastMonth,
      distributionHistory: [],
      isArchived: false,
      season: 1,
      goalIndex: 1,
      completedGoals: [DonationGoalCategory.TSHIRTS],
    } as never);
    await snapshotModel.collection.insertMany([
      {
        category: DonationGoalCategory.TSHIRTS,
        totalAmount: 380,
        totalItems: 0,
        percent: 0,
        targetCount: 300,
        itemPrice: 10,
        targetAmount: 3000,
      },
      {
        category: DonationGoalCategory.PANTS,
        totalAmount: 30,
        totalItems: 0,
        percent: 0,
        targetCount: 300,
        itemPrice: 15,
        targetAmount: 4500,
      },
      {
        category: DonationGoalCategory.SHOES,
        totalAmount: 0,
        totalItems: 0,
        percent: 0,
        targetCount: 200,
        itemPrice: 20,
        targetAmount: 4000,
      },
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  it('this month: the earnings card money, the shop value, and bags from the same orders', async () => {
    const { status, data } = await wins('', OWNER);

    expect(status).toBe(200);
    expect(data).toMatchObject({
      period: 'month',
      currency: 'TND',
      earned: 24,
      shopValue: 48,
      orders: 4,
      bags: 7,
    });
  });

  it('splits customers: back from last month is returning, first order this month is first-time, each once', async () => {
    const { data } = await wins('period=month', OWNER);

    expect(data['customers']).toEqual({ total: 3, firstTime: 2, returning: 1 });
  });

  it('since joining: returning means more than one order, bags count every order', async () => {
    const { data } = await wins('period=all', OWNER);

    expect(data).toMatchObject({ earned: 34, shopValue: 68, orders: 5, bags: 8 });
    expect(data['customers']).toEqual({ total: 3, firstTime: 1, returning: 2 });
  });

  it("an owner's one shop: its figures, its name, its rating", async () => {
    const { data } = await wins(`establishmentId=${shopA.toHexString()}`, OWNER);

    expect(data).toMatchObject({ shopName: 'Shop A', earned: 18, bags: 4 });
    expect(data['customers']).toEqual({ total: 2, firstTime: 1, returning: 1 });
    expect(data['rating']).toEqual({ average: 4.5, count: 2 });
  });

  it('all shops: no single name, a rating weighted by reviews', async () => {
    const { data } = await wins('', OWNER);

    expect(data['shopName']).toBeNull();
    expect(data['rating']).toEqual({ average: 4.7, count: 3 });
  });

  it('a location manager is pinned to the assigned shop whatever they ask for', async () => {
    const { data } = await wins(`establishmentId=${shopA.toHexString()}`, MANAGER);

    expect(data).toMatchObject({ shopName: 'Shop C', earned: 6, bags: 3 });
    expect(data['customers']).toEqual({ total: 1, firstTime: 1, returning: 0 });
    // Read as the owner, scoped to shop C: 3 TND of t-shirts, no item, nothing toward trousers.
    expect((data['fund'] as Json)['mine']).toEqual({
      totalItems: 0,
      items: [],
      nextItemProgress: 0,
    });
  });

  it("another merchant's shop: zeros and no rating, never their figures", async () => {
    const { status, data } = await wins(`establishmentId=${shopB.toHexString()}`, OWNER);

    expect(status).toBe(200);
    expect(data).toMatchObject({
      shopName: null,
      earned: 0,
      shopValue: 0,
      orders: 0,
      bags: 0,
      rating: null,
    });
    expect(data['customers']).toEqual({ total: 0, firstTime: 0, returning: 0 });
  });

  it('a merchant with no sale gets zeros and the first tier, not an error', async () => {
    const { status, data } = await wins('', {
      userId: new Types.ObjectId().toHexString(),
      role: UserRole.MERCHANT,
    });

    expect(status).toBe(200);
    expect(data).toMatchObject({ earned: 0, bags: 0, rating: null, shopName: null });
    expect(data['milestones']).toMatchObject({
      bagsSaved: 0,
      current: 'Apprenti',
      next: 'EcoActeur',
      bagsToNext: 50,
      progress: 0,
    });
  });

  it('milestones are the ESG tiers on all-time bags', async () => {
    const { data } = await wins('', OWNER);

    expect(data['milestones']).toMatchObject({
      bagsSaved: 8,
      current: 'Apprenti',
      next: 'EcoActeur',
      bagsToNext: 42,
      progress: 16,
    });
    expect(((data['milestones'] as Json)['tiers'] as Json[]).map(t => t['threshold'])).toEqual([
      0, 50, 150, 300, 500,
    ]);
  });

  it('the fund: what every shop funded this season in goal order, and how many businesses feed it', async () => {
    const { data } = await wins('', OWNER);

    expect((data['fund'] as Json)['season']).toEqual({
      activeCategory: DonationGoalCategory.PANTS,
      items: [
        { category: DonationGoalCategory.TSHIRTS, count: 38 },
        { category: DonationGoalCategory.PANTS, count: 2 },
      ],
      businesses: 2,
    });
  });

  it("the shop's part: items funded, and progress toward the next item in the category the fund buys now", async () => {
    const { data } = await wins('', OWNER);

    // 15 TND of t-shirts: one t-shirt. 6 of the 15 TND a pair of trousers costs: 40%.
    expect((data['fund'] as Json)['mine']).toEqual({
      totalItems: 1,
      items: [{ category: DonationGoalCategory.TSHIRTS, count: 1 }],
      nextItemProgress: 40,
    });
  });

  it('the fund unreadable: the season is null and the rest of the page stands', async () => {
    jest.spyOn(donations, 'getCurrentStats').mockRejectedValueOnce(new Error('pool lost'));

    const { status, data } = await wins('', OWNER);

    expect(status).toBe(200);
    expect(data['earned']).toBe(24);
    expect((data['fund'] as Json)['season']).toBeNull();
    expect(((data['fund'] as Json)['mine'] as Json)['totalItems']).toBe(1);
  });

  it.each([UserRole.CONSUMER, UserRole.DRIVER, UserRole.ADMIN])('refuses a %s', async role => {
    const { status } = await wins('', { userId: new Types.ObjectId().toHexString(), role });

    expect(status).toBe(403);
  });

  it('refuses an unknown period and a malformed shop id', async () => {
    expect((await wins('period=year', OWNER)).status).toBe(400);
    expect((await wins('establishmentId=not-an-id', OWNER)).status).toBe(400);
  });
});
