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
import { passThroughCache } from '../../../test/helpers/pass-through-cache';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { DonationsService } from '../../donations/donations.service';
import {
  DonationPoolSchema,
  DonationPoolStatus,
} from '../../donations/schemas/donation-pool.schema';
import { DonationPoolSnapshotSchema } from '../../donations/schemas/donation-pool-snapshot.schema';
import { PoolContributorSchema } from '../../donations/schemas/pool-contributor.schema';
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
  let fundLedger: FundLedgerService;
  let donationPoolModel: mongoose.Model<unknown>;
  let snapshotModel: mongoose.Model<unknown>;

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
  const c5 = new Types.ObjectId();
  // A second owner whose shop D holds the edge orders, so they move no figure above.
  const owner2 = new Types.ObjectId();
  const shopD = new Types.ObjectId();
  // A shop with no owner, run by a manager.
  const shopE = new Types.ObjectId();
  const c6 = new Types.ObjectId();
  const c7 = new Types.ObjectId();
  const merchantOf = (shop: Types.ObjectId) =>
    shop.equals(shopB) ? otherMerchant : shop.equals(shopD) ? owner2 : owner;

  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };
  const OWNER2: Caller = { userId: owner2.toHexString(), role: UserRole.MERCHANT };
  const MANAGER: Caller = {
    userId: new Types.ObjectId().toHexString(),
    role: UserRole.LOCATION_MANAGER,
    assignedEstablishmentId: shopC.toHexString(),
  };

  /** One second ago is this month (Tunis) unless the test runs in the month's first second. */
  const thisMonth = new Date(Date.now() - 1000);
  const monthStart = DateTime.now().setZone('Africa/Tunis').startOf('month');
  const lastMonth = monthStart.minus({ days: 3 }).toJSDate();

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
    donationPoolModel = connection.model('DonationPool', DonationPoolSchema) as never;
    snapshotModel = connection.model('DonationPoolSnapshot', DonationPoolSnapshotSchema) as never;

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
      userDonationModel,
      poolContributorModel: connection.model('PoolContributor', PoolContributorSchema),
      cache: passThroughCache(),
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    fundLedger = new FundLedgerService(
      userDonationModel as never,
      establishmentModel as never,
      snapshotModel as never,
    );
    const service = new MerchantWinsService(
      sales,
      sustainability,
      fundLedger,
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
      shop(shopD, owner2, 'Shop D', {}),
      { _id: shopE, name: 'Shop E', isDeleted: false },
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
        merchantId: merchantOf(establishmentId),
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
    const unverified = (o: Json): Json => {
      const { commission: _commission, ...rest } = o;
      return rest;
    };
    const noCustomer = (o: Json): Json => {
      const { customerId: _customerId, ...rest } = o;
      return rest;
    };
    await orderModel.collection.insertMany([
      // c1: a customer since last month, back this month -> returning.
      order(shopA, c1, lastMonth, 10, 1),
      order(shopA, c1, thisMonth, 8, 2),
      // c2: first order this month, twice -> first-time, counted once.
      order(shopA, c2, thisMonth, 5, 1),
      order(shopA, c2, thisMonth, 5, 1),
      // c3: first order this month at the other shop, two lines (1 + 2 bags).
      order(shopC, c3, thisMonth, 6, 3, {
        items: [
          { offerId: new Types.ObjectId(), offerTitle: 'Panier', quantity: 1 },
          { offerId: new Types.ObjectId(), offerTitle: 'Viennoiseries', quantity: 2 },
        ],
      }),
      // c4: refunded after pickup, and an order not picked up: neither counts.
      order(shopA, c4, thisMonth, 30, 9, { status: OrderStatus.REFUNDED }),
      order(shopA, c4, null, 30, 9, { status: OrderStatus.PENDING }),
      // c5: picked up after the commission cutoff with no commission decision:
      // being verified, so in no figure, only in `unverified`.
      unverified(order(shopA, c5, thisMonth, 20, 5)),
      // Another merchant's sale to c1: never part of the owner's figures.
      order(shopB, c1, thisMonth, 40, 4),
      // Shop D: a legacy order with no customer (2 bags), c6 exactly at the
      // start of the month (Tunis), c7 one millisecond before it and back this month.
      noCustomer(order(shopD, c6, thisMonth, 4, 2)),
      order(shopD, c6, monthStart.toJSDate(), 4, 1),
      order(shopD, c7, monthStart.minus({ milliseconds: 1 }).toJSDate(), 4, 1),
      order(shopD, c7, thisMonth, 4, 1),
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
      // 4 TND toward shoes: no item, and not toward trousers. Read from the
      // shop total (25 TND) instead of the trousers amount, the bar says 66%.
      donation(owner, shopA, 4, { goalCategoryAtContribution: DonationGoalCategory.SHOES }),
      // A whole t-shirt from shop B: would show if another merchant's ledger leaked.
      donation(otherMerchant, shopB, 10),
      // A reversed donation: its merchant is not one of the fund's businesses.
      donation(new Types.ObjectId(), new Types.ObjectId(), 2, { isDeleted: true }),
      // Still waiting for its customer's choice: under no goal, no item, no
      // progress toward one.
      donation(owner, shopA, 100, {
        allocation: 'PENDING',
        choiceDeadline: thisMonth,
        donationPoolId: undefined,
        goalCategoryAtContribution: undefined,
      }),
    ] as never[]);

    // Five goals open at once. PANTS and SHOES are in round 1, the others a
    // round ahead: an unchosen gift goes to PANTS, the first of the lowest
    // round.
    const openGoal = (category: DonationGoalCategory, season: number, currentAmount: number) => ({
      currentAmount,
      targetAmount: 3000,
      mealCount: 0,
      contributorCount: 3,
      totalDistributed: 0,
      status: DonationPoolStatus.ACTIVE,
      cause: 'Community Food Relief',
      activeGoalCategory: category,
      startDate: lastMonth,
      distributionHistory: [],
      isArchived: false,
      season,
      goalIndex: 0,
      completedGoals: [],
    });
    await donationPoolModel.collection.insertMany([
      // 200 TND: 20 t-shirts. Its snapshot below still says 380 (a stale
      // total): the card reads the goal's pool.
      openGoal(DonationGoalCategory.TSHIRTS, 2, 200),
      openGoal(DonationGoalCategory.PANTS, 1, 30),
      openGoal(DonationGoalCategory.SHOES, 1, 0),
      openGoal(DonationGoalCategory.CHILDREN_STUDIES, 2, 0),
      openGoal(DonationGoalCategory.MEDICINE, 2, 0),
    ] as never[]);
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
      // c5's order is being verified: in no figure above, counted here.
      unverified: 1,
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
    expect(data['unverified']).toBe(1);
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
      contributed: true,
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
    // Shop B funded a whole t-shirt: none of it reaches the owner's ledger.
    expect((data['fund'] as Json)['mine']).toEqual({
      totalItems: 0,
      items: [],
      nextItemProgress: 0,
      contributed: false,
    });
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
      // Fulfilled bags, as the ESG page counts them: c5's 5 bags being verified included.
      bagsSaved: 13,
      current: 'Apprenti',
      next: 'EcoActeur',
      bagsToNext: 37,
      progress: 26,
    });
    expect((data['milestones'] as Json)['tiers']).toEqual([
      { name: 'Apprenti', threshold: 0, reached: true },
      { name: 'EcoActeur', threshold: 50, reached: false },
      { name: 'Ambassadeur', threshold: 150, reached: false },
      { name: 'AmbassadeurElite', threshold: 300, reached: false },
      { name: 'Legende', threshold: 500, reached: false },
    ]);
  });

  it("the fund: what each goal's current round has bought in goal order, the goal an unchosen gift goes to, and how many businesses feed it", async () => {
    const { data } = await wins('', OWNER);

    expect((data['fund'] as Json)['season']).toEqual({
      activeCategory: DonationGoalCategory.PANTS,
      items: [
        { category: DonationGoalCategory.TSHIRTS, count: 20 },
        { category: DonationGoalCategory.PANTS, count: 2 },
      ],
      businesses: 2,
    });
  });

  it("the shop's part: items funded, and progress toward the next item in the category the fund buys now", async () => {
    const { data } = await wins('', OWNER);

    // 15 TND of t-shirts: one t-shirt. 6 of the 15 TND a pair of trousers costs: 40%
    // (the shoes money is not trousers money). Priced as the ledger prices items.
    expect((data['fund'] as Json)['mine']).toEqual({
      totalItems: 1,
      items: [{ category: DonationGoalCategory.TSHIRTS, count: 1 }],
      nextItemProgress: 40,
      contributed: true,
    });
  });

  it("the shop's part at the price the admin set: items and progress move with it", async () => {
    // Trousers made 10 TND (default 15), t-shirts 7.5 (default 10).
    await snapshotModel.updateOne(
      { category: DonationGoalCategory.PANTS },
      { $set: { itemPrice: 10 } },
    );
    await snapshotModel.updateOne(
      { category: DonationGoalCategory.TSHIRTS },
      { $set: { itemPrice: 7.5 } },
    );
    try {
      const { data } = await wins('', OWNER);

      // 15 TND of t-shirts at 7.5: two. 6 of the 10 TND a pair costs: 60%.
      expect((data['fund'] as Json)['mine']).toEqual({
        totalItems: 2,
        items: [{ category: DonationGoalCategory.TSHIRTS, count: 2 }],
        nextItemProgress: 60,
        contributed: true,
      });
    } finally {
      await snapshotModel.updateOne(
        { category: DonationGoalCategory.PANTS },
        { $set: { itemPrice: 15 } },
      );
      await snapshotModel.updateOne(
        { category: DonationGoalCategory.TSHIRTS },
        { $set: { itemPrice: 10 } },
      );
    }
  });

  it('the goal prices unreadable: no shop part, the rest of the page stands', async () => {
    // Both the ledger and the progress bar read the prices.
    const prices = jest
      .spyOn(fundLedger, 'itemPrices')
      .mockRejectedValue(new Error('snapshots lost'));
    try {
      const { status, data } = await wins('', OWNER);

      expect(status).toBe(200);
      expect(data['earned']).toBe(24);
      expect((data['fund'] as Json)['mine']).toBeNull();
      expect((data['fund'] as Json)['season']).not.toBeNull();
    } finally {
      prices.mockRestore();
    }
  });

  it('the fund unreadable: the season is null and the rest of the page stands', async () => {
    jest.spyOn(donations, 'findCurrentStats').mockRejectedValueOnce(new Error('pool lost'));

    const { status, data } = await wins('', OWNER);

    expect(status).toBe(200);
    expect(data['earned']).toBe(24);
    expect((data['fund'] as Json)['season']).toBeNull();
    expect(((data['fund'] as Json)['mine'] as Json)['totalItems']).toBe(1);
  });

  it('no goal with an active pool (a season waiting for approval): season null, and no pool is created', async () => {
    await donationPoolModel.updateMany(
      {},
      { $set: { status: DonationPoolStatus.SEASON_COMPLETE } },
    );
    try {
      const { status, data } = await wins('', OWNER);

      expect(status).toBe(200);
      expect((data['fund'] as Json)['season']).toBeNull();
      // Nothing to buy toward, so no bar; the items already funded still show.
      expect((data['fund'] as Json)['mine']).toMatchObject({ totalItems: 1, nextItemProgress: 0 });
      expect(await donationPoolModel.countDocuments({})).toBe(5);
    } finally {
      await donationPoolModel.updateMany({}, { $set: { status: DonationPoolStatus.ACTIVE } });
    }
  });

  it('the ledger unreadable: no line for the shop, the rest of the page stands', async () => {
    jest.spyOn(fundLedger, 'getFundLedger').mockRejectedValueOnce(new Error('ledger lost'));

    const { status, data } = await wins('', OWNER);

    expect(status).toBe(200);
    expect(data['earned']).toBe(24);
    expect((data['fund'] as Json)['mine']).toBeNull();
    expect((data['fund'] as Json)['season']).not.toBeNull();
  });

  it('the month starts at midnight Tunis: an order at that instant is this month, a millisecond before is not', async () => {
    const { data } = await wins('period=month', OWNER2);

    // c6 at the first instant: first-time. c7 a millisecond earlier, back this month: returning.
    expect(data['customers']).toEqual({ total: 2, firstTime: 1, returning: 1 });
  });

  it('an order with no customer adds its bags, never a customer', async () => {
    const { data } = await wins('period=month', OWNER2);

    // 2 bags without a customer + c6 + c7 this month.
    expect(data).toMatchObject({ orders: 3, bags: 4 });
    expect((data['customers'] as Json)['total']).toBe(2);
  });

  it('a manager with no assigned shop: zeros, no name, no ledger', async () => {
    const { status, data } = await wins('', {
      userId: new Types.ObjectId().toHexString(),
      role: UserRole.LOCATION_MANAGER,
    });

    expect(status).toBe(200);
    expect(data).toMatchObject({ shopName: null, earned: 0, orders: 0, bags: 0, rating: null });
    expect((data['fund'] as Json)['mine']).toBeNull();
  });

  it('a manager whose shop has no owner: no ledger line rather than an empty one', async () => {
    const { status, data } = await wins('', {
      userId: new Types.ObjectId().toHexString(),
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: shopE.toHexString(),
    });

    expect(status).toBe(200);
    expect(data['shopName']).toBe('Shop E');
    expect((data['fund'] as Json)['mine']).toBeNull();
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
