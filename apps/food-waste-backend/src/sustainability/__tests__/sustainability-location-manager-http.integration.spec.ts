/**
 * The sustainability routes over real HTTP and a real MongoDB, for each actor
 * that can call them: a location manager reads the orders of the one
 * establishment they are assigned to, a merchant reads their own.
 *
 * Orders carry `merchantId` = the establishment's owner, never the manager's
 * own id, so a manager read keyed on `req.user.userId` matched nothing and the
 * whole page (tier, goal, carbon, social, PDF) showed zeros for a shop with
 * real sales. The scope is the same one the earnings summary, chart and
 * payments use (`salesScopeForRequest`), so both halves of the dashboard count
 * the same orders.
 *
 * Only the guards (an `x-test-user` header stands in for the JWT), the fund
 * ledger, the streak and the PDF renderer (its input is captured) are stubbed.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb
 *   pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import { ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { ProSubscriptionGuard } from '../../common/guards/pro-subscription.guard';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { SustainabilityController } from '../controllers/sustainability.controller';
import { MerchantGoalSchema, type MerchantGoalDocument } from '../schemas/merchant-goal.schema';
import { FundLedgerService } from '../services/fund-ledger.service';
import { PdfReportService } from '../services/pdf-report.service';
import { StreakService } from '../services/streak.service';
import { SustainabilityService } from '../services/sustainability.service';

const MONGO_URI = requireMongoTestUri();

const ownerId = new Types.ObjectId();
const strangerId = new Types.ObjectId();
const managerId = new Types.ObjectId();
const shopA = new Types.ObjectId(); // the manager's assignment
const shopB = new Types.ObjectId(); // the same owner's other shop
const strangerShop = new Types.ObjectId();

/** Bags per shop, each from fulfilled orders this month. */
const BAGS = { shopA: 3, shopB: 5, strangerShop: 7 } as const;

/**
 * Shop A's line impact: 1.2 kg a bag, 10 kg CO2 and 1000 L a kg, so its 3 bags
 * are 3.6 kg, 36 kg CO2. Shop B's lines have none: 0.4 kg a bag
 * (`LINE_WITHOUT_IMPACT`), 2 kg for its 5 bags.
 */
const SHOP_A_IMPACT = {
  methodVersion: 1,
  kgPerUnit: 1.2,
  weightSource: 'weight_field',
  offerType: 'surprise_bag',
  category: 'Bakery',
  multiplier: 1,
  carbonPerKg: 10,
  waterPerKg: 1000,
  basis: 'order_time',
};

interface TestUser {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

const MANAGER: TestUser = {
  userId: managerId.toString(),
  role: UserRole.LOCATION_MANAGER,
  assignedEstablishmentId: shopA.toString(),
};
const UNASSIGNED_MANAGER: TestUser = {
  userId: new Types.ObjectId().toString(),
  role: UserRole.LOCATION_MANAGER,
};
const OWNER: TestUser = { userId: ownerId.toString(), role: UserRole.MERCHANT };

describe('Sustainability routes - location manager and merchant scope (HTTP, real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let goalModel: Model<MerchantGoalDocument>;
  let app: INestApplication;
  let base: string;
  /** The figures the PDF is rendered from: the renderer's only argument. */
  const generateCarbonBalanceReport = jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4'));
  const pdfInput = (): Record<string, { bagsSaved?: number; currentMonthBags?: number }> =>
    generateCarbonBalanceReport.mock.calls[0]?.[0] ?? {};

  const request = async (
    user: TestUser,
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; data: Record<string, unknown> }> => {
    const res = await fetch(`${base}/sustainability/${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': JSON.stringify(user),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (res.headers.get('content-type')?.includes('application/pdf')) {
      await res.arrayBuffer();
      return { status: res.status, data: {} };
    }
    const json = (await res.json()) as { data?: Record<string, unknown> };
    return { status: res.status, data: json.data ?? {} };
  };

  const bags = async (user: TestUser, query = ''): Promise<Record<string, unknown>> => {
    const [tier, goal, carbon, social] = await Promise.all(
      ['tier', 'monthly-goal', 'carbon-metrics', 'social-impact'].map(async p => {
        const response = await request(user, `${p}${query}`);
        return response;
      }),
    );
    for (const r of [tier, goal, carbon, social]) {
      expect(r?.status).toBe(200);
    }
    return {
      tier: tier?.data['bagsSaved'],
      goal: goal?.data['currentMonthBags'],
      carbon: carbon?.data['bagsSaved'],
      social: social?.data['bagsSaved'],
    };
  };

  const all = (n: number): Record<string, number> => ({ tier: n, goal: n, carbon: n, social: n });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `sustainability_location_manager_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    goalModel = connection.model(
      'MerchantGoal',
      MerchantGoalSchema,
    ) as unknown as Model<MerchantGoalDocument>;
    await goalModel.createIndexes();

    const order = (
      merchantId: Types.ObjectId,
      establishmentId: Types.ObjectId,
      qty: number,
      impact?: typeof SHOP_A_IMPACT,
    ) => ({
      merchantId,
      establishmentId,
      customerId: new Types.ObjectId(),
      status: OrderStatus.COMPLETED,
      deliveryMode: 'pickup',
      isDeleted: false,
      items: [
        {
          offerId: new Types.ObjectId(),
          quantity: qty,
          originalPrice: 10,
          ...(impact ? { impact } : {}),
        },
      ],
      pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, deliveryFee: 0, total: 10 },
      createdAt: new Date(),
    });
    await orderModel.collection.insertMany([
      order(ownerId, shopA, BAGS.shopA, SHOP_A_IMPACT),
      order(ownerId, shopB, BAGS.shopB),
      order(strangerId, strangerShop, BAGS.strangerShop),
      // Not fulfilled: never counted, whoever reads.
      { ...order(ownerId, shopA, 100, SHOP_A_IMPACT), status: OrderStatus.CANCELLED },
    ]);

    const moduleRef = await Test.createTestingModule({
      controllers: [SustainabilityController],
      providers: [
        SustainabilityService,
        { provide: getModelToken('Order'), useValue: orderModel },
        { provide: getModelToken('MerchantGoal'), useValue: goalModel },
        { provide: FundLedgerService, useValue: {} },
        { provide: StreakService, useValue: {} },
        {
          provide: PdfReportService,
          useValue: { generateCarbonBalanceReport },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          req.user = { email: 'u@example.com', ...JSON.parse(req.headers['x-test-user']) };
          return true;
        },
      })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ProSubscriptionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0);
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  describe('location manager', () => {
    it("reads the assigned shop's fulfilled orders on every figure", async () => {
      expect(await bags(MANAGER)).toEqual(all(BAGS.shopA));
    });

    it("weighs the assigned shop's order lines, not the owner's other shop", async () => {
      const { status, data } = await request(MANAGER, 'carbon-metrics');

      expect(status).toBe(200);
      expect(data).toMatchObject({
        bagsSaved: BAGS.shopA,
        foodWeightKg: 3.6,
        carbonKgAvoided: 36,
        waterLitersAvoided: 3600,
      });
    });

    it('stays on the assigned shop whatever establishmentId the query names', async () => {
      expect(await bags(MANAGER, `?establishmentId=${shopB.toString()}`)).toEqual(all(BAGS.shopA));
      expect(await bags(MANAGER, `?establishmentId=${strangerShop.toString()}`)).toEqual(
        all(BAGS.shopA),
      );
    });

    it('without an assignment reads nothing, never the whole platform', async () => {
      expect(await bags(UNASSIGNED_MANAGER)).toEqual(all(0));
    });

    it("the carbon-balance PDF is built from the assigned shop's figures", async () => {
      generateCarbonBalanceReport.mockClear();
      const { status } = await request(MANAGER, 'reports/carbon-balance');

      expect(status).toBe(200);
      const input = pdfInput();
      expect(input['tier']?.bagsSaved).toBe(BAGS.shopA);
      expect(input['goal']?.currentMonthBags).toBe(BAGS.shopA);
      expect(input['carbon']?.bagsSaved).toBe(BAGS.shopA);
      expect(input['social']?.bagsSaved).toBe(BAGS.shopA);
    });

    it("setting a goal writes the manager's own target and leaves the owner's", async () => {
      await request(OWNER, 'monthly-goal', {
        method: 'PATCH',
        body: JSON.stringify({ targetBagsPerMonth: 400 }),
      });

      const { status, data } = await request(MANAGER, 'monthly-goal', {
        method: 'PATCH',
        body: JSON.stringify({ targetBagsPerMonth: 50 }),
      });

      expect(status).toBe(200);
      expect(data['targetBagsPerMonth']).toBe(50);
      expect(data['currentMonthBags']).toBe(BAGS.shopA);
      const owner = await request(OWNER, 'monthly-goal');
      expect(owner.data['targetBagsPerMonth']).toBe(400);
    });
  });

  // A GET never creates a record (owner, 2026-11-14): the goal row is written
  // by the first PATCH, and until then the read answers the default target.
  describe('a merchant who never set a goal', () => {
    const fresh = (): TestUser => ({
      userId: new Types.ObjectId().toString(),
      role: UserRole.MERCHANT,
    });
    const goalRows = async (user: TestUser): Promise<number> => {
      const count = await goalModel.countDocuments({ merchantId: new Types.ObjectId(user.userId) });
      return count;
    };

    it('reads the default target of 300 and writes no goal row', async () => {
      const merchant = fresh();

      const first = await request(merchant, 'monthly-goal');
      const second = await request(merchant, 'monthly-goal');

      expect(first.status).toBe(200);
      expect(first.data).toMatchObject({ targetBagsPerMonth: 300, currentMonthBags: 0 });
      expect(second.data['targetBagsPerMonth']).toBe(300);
      expect(await goalRows(merchant)).toBe(0);
    });

    it('the carbon-balance PDF reads the default target and writes no goal row', async () => {
      const merchant = fresh();
      generateCarbonBalanceReport.mockClear();

      const { status } = await request(merchant, 'reports/carbon-balance');

      expect(status).toBe(200);
      expect(pdfInput()['goal']).toMatchObject({ targetBagsPerMonth: 300 });
      expect(await goalRows(merchant)).toBe(0);
    });

    it('the first PATCH creates the row, and the read then answers it', async () => {
      const merchant = fresh();

      await request(merchant, 'monthly-goal', {
        method: 'PATCH',
        body: JSON.stringify({ targetBagsPerMonth: 120 }),
      });

      expect(await goalRows(merchant)).toBe(1);
      expect((await request(merchant, 'monthly-goal')).data['targetBagsPerMonth']).toBe(120);
    });
  });

  describe('merchant', () => {
    it('reads every shop they own', async () => {
      expect(await bags(OWNER)).toEqual(all(BAGS.shopA + BAGS.shopB));
      // 3.6 kg from shop A's lines + 5 x 0.4 kg from shop B's.
      expect((await request(OWNER, 'carbon-metrics')).data['foodWeightKg']).toBe(5.6);
    });

    it('narrows to one of their shops when it is named', async () => {
      expect(await bags(OWNER, `?establishmentId=${shopB.toString()}`)).toEqual(all(BAGS.shopB));
    });

    it("naming another merchant's shop reads nothing of it", async () => {
      expect(await bags(OWNER, `?establishmentId=${strangerShop.toString()}`)).toEqual(all(0));
    });
  });
});
