/**
 * The merchant's fund ledger (`GET /sustainability/fund-ledger`) with five
 * goals open at once (owner, 2026-12-11), over real HTTP and a real MongoDB:
 *
 * - a gift still waiting for its customer's choice is money the shop's sales
 *   generated, counted as waiting (`waitingTnd`), under no goal;
 * - an allocated gift counts under every goal it reached, each part at its
 *   own amount (`allocations`), not all under the first goal;
 * - a gift allocated before the choice existed counts under its one goal;
 * - a refunded or deleted gift counts nowhere;
 * - items are counted at the price the admin set for each goal (its category
 *   snapshot), the default only for a goal with none.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/sustainability/__tests__/fund-ledger-goals
 */
import { DonationGoalCategory, UserRole } from '@foodwaste/shared';
import { type ExecutionContext, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { ProSubscriptionGuard } from '../../common/guards/pro-subscription.guard';
import {
  DonationPoolSnapshotSchema,
  type DonationPoolSnapshotDocument,
} from '../../donations/schemas/donation-pool-snapshot.schema';
import {
  DonationAllocation,
  UserDonationSchema,
  type UserDonationDocument,
} from '../../donations/schemas/user-donation.schema';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { SustainabilityController } from '../controllers/sustainability.controller';
import { FundLedgerService } from '../services/fund-ledger.service';
import { PdfReportService } from '../services/pdf-report.service';
import { StreakService } from '../services/streak.service';
import { SustainabilityService } from '../services/sustainability.service';

const MONGO_URI = requireMongoTestUri();
const { TSHIRTS, PANTS, SHOES, MEDICINE } = DonationGoalCategory;

const OWNER = new Types.ObjectId();
const SHOP = new Types.ObjectId();
const JAN = new Date('2026-01-10T09:00:00.000Z');
const FEB = new Date('2026-02-10T09:00:00.000Z');

type Json = Record<string, unknown>;

describe('GET /sustainability/fund-ledger: gifts in several goals and gifts waiting (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let donationModel: Model<UserDonationDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `fund_ledger_goals_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    donationModel = connection.model(
      'UserDonation',
      UserDonationSchema,
    ) as unknown as Model<UserDonationDocument>;
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    snapshotModel = connection.model(
      'DonationPoolSnapshot',
      DonationPoolSnapshotSchema,
    ) as unknown as Model<DonationPoolSnapshotDocument>;

    const moduleRef = await Test.createTestingModule({
      controllers: [SustainabilityController],
      providers: [
        {
          provide: FundLedgerService,
          useValue: new FundLedgerService(
            donationModel as never,
            establishmentModel as never,
            snapshotModel as never,
          ),
        },
        { provide: SustainabilityService, useValue: {} },
        { provide: StreakService, useValue: {} },
        { provide: PdfReportService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest<{ user?: unknown }>();
          req.user = { userId: OWNER.toString(), role: UserRole.MERCHANT, email: 'm@test.tn' };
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
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await Promise.all([donationModel.collection.deleteMany({}), snapshotModel.deleteMany({})]);
  });

  /** A stored gift of this shop (written raw: the reader must not care how). */
  const gift = (amount: number, over: Json = {}) => ({
    _id: new Types.ObjectId(),
    userId: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    merchantId: OWNER,
    establishmentId: SHOP,
    amount,
    currency: 'TND',
    contributedAt: FEB,
    isAnonymous: false,
    badgesEarned: [],
    moneySaved: 0,
    isDeleted: false,
    reversedAt: null,
    ...over,
  });
  const part = (category: DonationGoalCategory, amount: number) => ({
    poolId: new Types.ObjectId(),
    category,
    amount,
  });

  const ledger = async (): Promise<Json> => {
    const res = await fetch(`${base}/sustainability/fund-ledger`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Json };
    return body.data;
  };

  it('waiting gifts are counted as waiting, under no goal; each allocated part under its own goal', async () => {
    await donationModel.collection.insertMany([
      // Chosen PANTS, overflowing into PANTS' next round: 30 TND of trousers.
      gift(30, {
        allocation: DonationAllocation.CHOSEN,
        donationPoolId: new Types.ObjectId(),
        goalCategoryAtContribution: PANTS,
        allocations: [part(PANTS, 12), part(PANTS, 18)],
      }),
      // AUTO across two goals: 5 TND of t-shirts, then 15 TND of shoes.
      gift(20, {
        allocation: DonationAllocation.AUTO,
        donationPoolId: new Types.ObjectId(),
        goalCategoryAtContribution: TSHIRTS,
        allocations: [part(TSHIRTS, 5), part(SHOES, 15)],
      }),
      // Allocated before the choice existed: its one goal.
      gift(10, {
        donationPoolId: new Types.ObjectId(),
        goalCategoryAtContribution: MEDICINE,
        contributedAt: JAN,
      }),
      // Waiting for the customer's choice.
      gift(0.4, { allocation: DonationAllocation.PENDING, choiceDeadline: FEB }),
      gift(0.35, { allocation: DonationAllocation.PENDING, choiceDeadline: FEB }),
      // Refunded while waiting, and a deleted allocated one: nowhere.
      gift(9, {
        allocation: DonationAllocation.PENDING,
        choiceDeadline: FEB,
        reversedAt: new Date(),
      }),
      gift(50, {
        allocation: DonationAllocation.CHOSEN,
        goalCategoryAtContribution: TSHIRTS,
        allocations: [part(TSHIRTS, 50)],
        isDeleted: true,
      }),
      // Another merchant's: nowhere.
      gift(40, {
        merchantId: new Types.ObjectId(),
        allocation: DonationAllocation.CHOSEN,
        goalCategoryAtContribution: TSHIRTS,
        allocations: [part(TSHIRTS, 40)],
      }),
    ]);

    const data = await ledger();

    expect(data).toEqual({
      totalTnd: 60.75,
      waitingTnd: 0.75,
      currency: 'TND',
      // Five gifts: one counted once whatever the goals it reached.
      contributionCount: 5,
      items: [
        // 5 TND at 10 TND a t-shirt: none; never rounded up.
        { category: TSHIRTS, count: 0, amountTnd: 5 },
        { category: PANTS, count: 2, amountTnd: 30 },
        { category: SHOES, count: 0, amountTnd: 15 },
        { category: MEDICINE, count: 2, amountTnd: 10 },
      ],
      totalItems: 4,
      firstContributionAt: JAN.toISOString(),
    });
  });

  it('only gifts waiting: all of it waiting, no item, and still a contribution', async () => {
    await donationModel.collection.insertMany([
      gift(0.2, { allocation: DonationAllocation.PENDING, choiceDeadline: FEB }),
    ]);

    expect(await ledger()).toEqual({
      totalTnd: 0.2,
      waitingTnd: 0.2,
      currency: 'TND',
      contributionCount: 1,
      items: [],
      totalItems: 0,
      firstContributionAt: FEB.toISOString(),
    });
  });

  it('no gift: zeros', async () => {
    expect(await ledger()).toEqual({
      totalTnd: 0,
      waitingTnd: 0,
      currency: 'TND',
      contributionCount: 0,
      items: [],
      totalItems: 0,
      firstContributionAt: null,
    });
  });

  it('counts items at the price the admin set for each goal, the default only for a goal with none', async () => {
    const snapshot = (category: DonationGoalCategory, itemPrice: number) => ({
      category,
      itemPrice,
      targetCount: 10,
      targetAmount: itemPrice * 10,
      totalAmount: 0,
      totalItems: 0,
      percent: 0,
    });
    await snapshotModel.collection.insertMany([
      // PANTS by default 15 TND: the admin made it 6.
      snapshot(PANTS, 6),
      // 0.3 TND at 0.1 is 3 items, not the 2 a float division gives.
      snapshot(TSHIRTS, 0.1),
    ]);
    await donationModel.collection.insertMany([
      gift(30, {
        allocation: DonationAllocation.CHOSEN,
        goalCategoryAtContribution: PANTS,
        allocations: [part(PANTS, 30)],
      }),
      gift(0.3, {
        allocation: DonationAllocation.AUTO,
        goalCategoryAtContribution: TSHIRTS,
        allocations: [part(TSHIRTS, 0.3)],
      }),
      // No snapshot for SHOES: its default price, 20 TND.
      gift(40, {
        allocation: DonationAllocation.CHOSEN,
        goalCategoryAtContribution: SHOES,
        allocations: [part(SHOES, 40)],
      }),
    ]);

    const data = await ledger();

    expect(data['items']).toEqual([
      { category: TSHIRTS, count: 3, amountTnd: 0.3 },
      { category: PANTS, count: 5, amountTnd: 30 },
      { category: SHOES, count: 2, amountTnd: 40 },
    ]);
    expect(data['totalItems']).toBe(10);
  });
});
