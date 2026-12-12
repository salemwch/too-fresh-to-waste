/**
 * The customer chooses the goal of their gifts (owner, 2026-12-11), through
 * real HTTP (guards, validation, error filter) against a real MongoDB replica
 * set:
 *
 * - `GET /donations/me/pending`: the caller's gifts waiting, their total, the
 *   earliest deadline and the goal the sequence rule would choose;
 * - `POST /donations/me/choice`: every gift of the caller waiting goes to the
 *   goal named; the choice is final (a second one answers 409
 *   DONATION_NOTHING_PENDING) and safe against the sweep (exactly one
 *   allocation of a gift both reach);
 * - the sweep allocates AUTO what passed its 24 hours, in batches;
 * - a closed account's waiting gifts are allocated before they are hidden.
 *
 * The 2xx bodies are not yet held to `openapi.json` (assertFetchContract):
 * the routes are new and the spec is regenerated in the shared-types step.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/donations/__tests__/donation-choice
 */
import { DonationGoalCategory, UserRole, GOAL_SEQUENCE } from '@foodwaste/shared';
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Logger,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { passThroughCache } from '../../../test/helpers/pass-through-cache';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import type { CronLockService } from '../../common/services/cron-lock.service';
import {
  PlatformTransactionSchema,
  type PlatformTransactionDocument,
} from '../../payments/schemas/platform-transaction.schema';
import { DonationsController } from '../donations.controller';
import { CHOICE_SWEEP_BATCH, DonationsService } from '../donations.service';
import { AdminUserEventsListener } from '../listeners/admin-user-events.listener';
import {
  DonationPoolSchema,
  DonationPoolStatus,
  type DonationPoolDocument,
} from '../schemas/donation-pool.schema';
import {
  DonationPoolSnapshotSchema,
  type DonationPoolSnapshotDocument,
} from '../schemas/donation-pool-snapshot.schema';
import {
  PoolContributorSchema,
  type PoolContributorDocument,
} from '../schemas/pool-contributor.schema';
import {
  DonationAllocation,
  UserDonationSchema,
  type UserDonationDocument,
} from '../schemas/user-donation.schema';

const MONGO_URI = requireMongoTestUri();
const { TSHIRTS, PANTS, SHOES, MEDICINE } = DonationGoalCategory;
const HOUR = 60 * 60 * 1000;

type Json = Record<string, unknown>;

describe('The choice of a gift’s goal (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let donationModel: Model<UserDonationDocument>;
  let platformTxModel: Model<PlatformTransactionDocument>;
  let contributorModel: Model<PoolContributorDocument>;
  let service: DonationsService;
  let app: INestApplication | undefined;
  let base: string;

  const CUSTOMER = new Types.ObjectId();
  const OTHER = new Types.ObjectId();
  /** The signed-in user of the next request. */
  let caller: { userId: string; role: UserRole } = {
    userId: CUSTOMER.toString(),
    role: UserRole.CONSUMER,
  };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_choice_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    poolModel = connection.model(
      'DonationPool',
      DonationPoolSchema,
    ) as unknown as Model<DonationPoolDocument>;
    snapshotModel = connection.model(
      'DonationPoolSnapshot',
      DonationPoolSnapshotSchema,
    ) as unknown as Model<DonationPoolSnapshotDocument>;
    donationModel = connection.model(
      'UserDonation',
      UserDonationSchema,
    ) as unknown as Model<UserDonationDocument>;
    platformTxModel = connection.model(
      'PlatformTransaction',
      PlatformTransactionSchema,
    ) as unknown as Model<PlatformTransactionDocument>;
    contributorModel = connection.model(
      'PoolContributor',
      PoolContributorSchema,
    ) as unknown as Model<PoolContributorDocument>;
    await Promise.all([
      poolModel.syncIndexes(),
      snapshotModel.syncIndexes(),
      donationModel.syncIndexes(),
      platformTxModel.syncIndexes(),
      contributorModel.syncIndexes(),
    ]);

    service = new DonationsService(
      poolModel,
      snapshotModel,
      donationModel,
      platformTxModel,
      { add: jest.fn().mockResolvedValue(undefined) } as never,
      { runExclusive: jest.fn() } as unknown as CronLockService,
      contributorModel,
      passThroughCache(),
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [DonationsController],
      providers: [{ provide: DonationsService, useValue: service }],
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
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    caller = { userId: CUSTOMER.toString(), role: UserRole.CONSUMER };
    await Promise.all([
      poolModel.deleteMany({}),
      snapshotModel.deleteMany({}),
      donationModel.collection.deleteMany({}),
      platformTxModel.deleteMany({}),
      contributorModel.deleteMany({}),
    ]);
  });

  /** An order gift of `userId`, completed `hoursAgo` hours ago. */
  const record = async (amount: number, userId = CUSTOMER, hoursAgo = 1) => {
    const donation = await service.createDonation({
      userId,
      orderId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      amount,
      completedAt: new Date(Date.now() - hoursAgo * HOUR),
    });
    return donation._id as Types.ObjectId;
  };

  const gift = (id: Types.ObjectId) =>
    donationModel.findById(id).setOptions({ includeDeleted: true }).lean();
  const activeOf = (category: DonationGoalCategory) =>
    poolModel.findOne({ status: DonationPoolStatus.ACTIVE, activeGoalCategory: category }).lean();
  const poolsTotal = async () => {
    const pools = await poolModel.find().lean();
    return parseFloat(pools.reduce((sum, p) => sum + p.currentAmount, 0).toFixed(3));
  };

  const getPending = async (): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}/donations/me/pending`);
    return { status: res.status, body: (await res.json()) as Json };
  };
  const choose = async (body: unknown): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}/donations/me/choice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  describe('GET /donations/me/pending', () => {
    it('nothing waiting: zero, no deadline, the goal the rule would choose', async () => {
      const reply = await getPending();

      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({
        count: 0,
        amount: 0,
        currency: 'TND',
        earliestDeadline: null,
        autoGoalCategory: TSHIRTS,
      });
      // Read only: no pool, no snapshot opened by the read.
      expect(await poolModel.countDocuments()).toBe(0);
    });

    it("the caller's gifts only: their count, their total, the earliest deadline", async () => {
      await record(0.1, CUSTOMER, 3);
      await record(0.25, CUSTOMER, 1);
      await record(0.4, OTHER, 5);

      const reply = await getPending();

      const data = reply.body['data'] as Json;
      expect(data).toMatchObject({ count: 2, amount: 0.35, currency: 'TND' });
      const earliest = new Date(data['earliestDeadline'] as string).getTime();
      // Completed 3 h ago: 21 h left, give or take the test's own run time.
      expect(Math.abs(earliest - (Date.now() + 21 * HOUR))).toBeLessThan(60_000);
    });

    it('names the goal of the lowest round, as the sweep would', async () => {
      for (const category of GOAL_SEQUENCE) {
        await poolModel.create({
          activeGoalCategory: category,
          season: category === TSHIRTS || category === PANTS ? 2 : 1,
          status: DonationPoolStatus.ACTIVE,
          startDate: new Date(),
          targetAmount: 100,
          isArchived: false,
        });
      }

      expect(((await getPending()).body['data'] as Json)['autoGoalCategory']).toBe(SHOES);
    });

    it('a merchant is refused: 403', async () => {
      caller = { userId: CUSTOMER.toString(), role: UserRole.MERCHANT };

      expect((await getPending()).status).toBe(403);
    });
  });

  describe('POST /donations/me/choice', () => {
    it('every gift waiting goes to the goal named, and nothing waits any more', async () => {
      const first = await record(0.1);
      const second = await record(0.25);
      const others = await record(0.4, OTHER);

      const reply = await choose({ category: MEDICINE });

      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({
        count: 2,
        amount: 0.35,
        currency: 'TND',
        category: MEDICINE,
      });
      expect(await activeOf(MEDICINE)).toMatchObject({ currentAmount: 0.35, contributorCount: 1 });
      for (const id of [first, second]) {
        expect(await gift(id)).toMatchObject({
          allocation: DonationAllocation.CHOSEN,
          goalCategoryAtContribution: MEDICINE,
        });
      }
      // Another customer's gift is theirs to choose.
      expect(await gift(others)).toMatchObject({ allocation: DonationAllocation.PENDING });
      expect(((await getPending()).body['data'] as Json)['count']).toBe(0);
    });

    it('is final: a second choice answers 409 DONATION_NOTHING_PENDING and moves nothing', async () => {
      await record(0.1);
      await choose({ category: PANTS });

      const reply = await choose({ category: SHOES });

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('DONATION_NOTHING_PENDING');
      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 0.1 });
      expect(await activeOf(SHOES)).toBeNull();
    });

    it('nothing waiting at all: 409 DONATION_NOTHING_PENDING', async () => {
      const reply = await choose({ category: SHOES });

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('DONATION_NOTHING_PENDING');
      expect(await poolModel.countDocuments()).toBe(0);
    });

    it('a choice racing the sweep on a gift past its deadline: exactly one allocation', async () => {
      const id = await record(0.3, CUSTOMER, 30);

      const [reply, swept] = await Promise.all([
        choose({ category: SHOES }),
        service.runChoiceSweep(),
      ]);

      const stored = await gift(id);
      if (reply.status === 200) {
        expect(swept).toBe(0);
        expect(stored).toMatchObject({ allocation: DonationAllocation.CHOSEN });
      } else {
        expect(reply.status).toBe(409);
        expect(swept).toBe(1);
        expect(stored).toMatchObject({ allocation: DonationAllocation.AUTO });
      }
      expect(stored?.allocations).toHaveLength(1);
      expect(await poolsTotal()).toBe(0.3);
    });

    it.each([
      ['a category that is not a goal', { category: 'BICYCLES' }],
      ['no category', {}],
      ['an extra field', { category: SHOES, amount: 100 }],
    ])('%s: 400, nothing allocated', async (_, body) => {
      const id = await record(0.1);

      const reply = await choose(body);

      expect(reply.status).toBe(400);
      expect(await gift(id)).toMatchObject({ allocation: DonationAllocation.PENDING });
    });

    it('a driver is refused: 403, nothing allocated', async () => {
      const id = await record(0.1);
      caller = { userId: CUSTOMER.toString(), role: UserRole.DRIVER };

      expect((await choose({ category: SHOES })).status).toBe(403);
      expect(await gift(id)).toMatchObject({ allocation: DonationAllocation.PENDING });
    });
  });

  describe('the sweep', () => {
    it('allocates AUTO what passed its 24 hours and leaves the rest waiting', async () => {
      const due = await record(0.2, CUSTOMER, 25);
      const waiting = await record(0.3, CUSTOMER, 23);

      expect(await service.runChoiceSweep()).toBe(1);

      expect(await gift(due)).toMatchObject({
        allocation: DonationAllocation.AUTO,
        goalCategoryAtContribution: TSHIRTS,
      });
      expect(await gift(waiting)).toMatchObject({ allocation: DonationAllocation.PENDING });
      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 0.2 });
    });

    it(`works through more than one batch of ${CHOICE_SWEEP_BATCH}`, async () => {
      const count = CHOICE_SWEEP_BATCH + 3;
      await donationModel.collection.insertMany(
        Array.from({ length: count }, () => ({
          userId: CUSTOMER,
          orderId: new Types.ObjectId(),
          merchantId: new Types.ObjectId(),
          amount: 0.01,
          currency: 'TND',
          contributedAt: new Date(),
          allocation: DonationAllocation.PENDING,
          choiceDeadline: new Date(Date.now() - HOUR),
          reversedAt: null,
          isDeleted: false,
        })),
      );

      expect(await service.runChoiceSweep()).toBe(count);

      expect(await donationModel.countDocuments({ allocation: DonationAllocation.PENDING })).toBe(
        0,
      );
      expect(await poolsTotal()).toBe(parseFloat((count * 0.01).toFixed(3)));
    });

    it('a gift that fails is left for the next run, and the others go on', async () => {
      const failing = await record(0.2, CUSTOMER, 30);
      const fine = await record(0.3, OTHER, 30);
      const realFindOneAndUpdate = donationModel.findOneAndUpdate.bind(donationModel);
      jest.spyOn(donationModel, 'findOneAndUpdate').mockImplementation(((
        filter: { _id?: Types.ObjectId },
        ...rest: unknown[]
      ) => {
        if (filter._id?.equals(failing)) {
          throw new Error('write failed');
        }
        return (realFindOneAndUpdate as (...args: unknown[]) => unknown)(filter, ...rest);
      }) as never);

      expect(await service.runChoiceSweep()).toBe(1);
      jest.restoreAllMocks();

      expect(await gift(failing)).toMatchObject({ allocation: DonationAllocation.PENDING });
      expect(await gift(fine)).toMatchObject({ allocation: DonationAllocation.AUTO });
      expect(await service.runChoiceSweep()).toBe(1);
      expect(await gift(failing)).toMatchObject({ allocation: DonationAllocation.AUTO });
    });
  });

  describe('a refund and the contributors', () => {
    const orderOf = async (id: Types.ObjectId): Promise<Types.ObjectId> => {
      const stored = await gift(id);
      return stored?.orderId as Types.ObjectId;
    };
    const rowsOf = (poolId: unknown) => contributorModel.countDocuments({ poolId });

    it('the last gift of a customer in a pool refunded: no longer one of its contributors', async () => {
      const id = await record(0.4);
      await record(0.3, OTHER);
      // The other customer first: their row is the pool's first, and stays.
      caller = { userId: OTHER.toString(), role: UserRole.CONSUMER };
      await choose({ category: PANTS });
      caller = { userId: CUSTOMER.toString(), role: UserRole.CONSUMER };
      await choose({ category: PANTS });
      const pool = await activeOf(PANTS);
      expect(pool).toMatchObject({ contributorCount: 2 });

      expect(await service.reverseForOrder(await orderOf(id), 'refunded')).toBe('POOL_REDUCED');

      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 0.3, contributorCount: 1 });
      expect(await contributorModel.exists({ poolId: pool?._id, userId: CUSTOMER })).toBeNull();
      expect(await rowsOf(pool?._id)).toBe(1);
    });

    it('a customer with another gift in that pool stays counted', async () => {
      const id = await record(0.4);
      await record(0.2);
      await choose({ category: PANTS });
      const pool = await activeOf(PANTS);

      await service.reverseForOrder(await orderOf(id), 'refunded');

      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 0.2, contributorCount: 1 });
      expect(await contributorModel.exists({ poolId: pool?._id, userId: CUSTOMER })).not.toBeNull();
    });

    it('a gift of the customer in another goal does not keep them counted in this one', async () => {
      const pantsGift = await record(0.4);
      await choose({ category: PANTS });
      await record(0.2);
      await choose({ category: SHOES });

      await service.reverseForOrder(await orderOf(pantsGift), 'refunded');

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 0 });
      expect(await activeOf(SHOES)).toMatchObject({ contributorCount: 1 });
    });

    it('a gift that reached the pool only as its overflow counts as another gift there', async () => {
      await snapshotModel.create({
        category: PANTS,
        itemPrice: 1,
        targetCount: 1,
        targetAmount: 1,
        totalAmount: 0,
        totalItems: 0,
        percent: 0,
      });
      // 1.5: round 1 funded, 0.5 on round 2 (named in its parts, not its pool).
      await record(1.5);
      await choose({ category: PANTS });
      const later = await record(0.2);
      await choose({ category: PANTS });
      expect(await activeOf(PANTS)).toMatchObject({ season: 2, contributorCount: 1 });

      await service.reverseForOrder(await orderOf(later), 'refunded');

      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 0.5, contributorCount: 1 });
    });

    it('a closed account’s other gift in that pool keeps them counted', async () => {
      const id = await record(0.4);
      const other = await record(0.2);
      await choose({ category: PANTS });
      await donationModel.collection.updateOne({ _id: other }, { $set: { isDeleted: true } });

      await service.reverseForOrder(await orderOf(id), 'refunded');

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 1 });
    });

    it('a customer with no row there (counted before rows were kept) leaves the count as it is', async () => {
      await record(0.3, OTHER);
      caller = { userId: OTHER.toString(), role: UserRole.CONSUMER };
      await choose({ category: PANTS });
      const pool = await activeOf(PANTS);
      const orderId = new Types.ObjectId();
      await donationModel.collection.insertOne({
        userId: CUSTOMER,
        orderId,
        merchantId: new Types.ObjectId(),
        donationPoolId: pool?._id,
        goalCategoryAtContribution: PANTS,
        amount: 0.1,
        currency: 'TND',
        contributedAt: new Date(),
        reversedAt: null,
        isDeleted: false,
      });

      await service.reverseForOrder(orderId, 'refunded');

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 1 });
      expect(await rowsOf(pool?._id)).toBe(1);
    });

    it('a gift allocated before the choice existed (its pool named once) counts as another gift there', async () => {
      const id = await record(0.4);
      await choose({ category: PANTS });
      const pool = await activeOf(PANTS);
      await donationModel.collection.insertOne({
        userId: CUSTOMER,
        orderId: new Types.ObjectId(),
        merchantId: new Types.ObjectId(),
        donationPoolId: pool?._id,
        goalCategoryAtContribution: PANTS,
        amount: 0.1,
        currency: 'TND',
        contributedAt: new Date(),
        reversedAt: null,
        isDeleted: false,
      });

      await service.reverseForOrder(await orderOf(id), 'refunded');

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 1 });
    });

    it('a gift in a funded round refunded: the charity keeps the money, the customer is no longer counted there', async () => {
      await snapshotModel.create({
        category: PANTS,
        itemPrice: 1,
        targetCount: 1,
        targetAmount: 1,
        totalAmount: 0,
        totalItems: 0,
        percent: 0,
      });
      const id = await record(1.5);
      await choose({ category: PANTS });
      const funded = await poolModel.findOne({ activeGoalCategory: PANTS, season: 1 }).lean();
      const next = await activeOf(PANTS);
      expect(funded).toMatchObject({ status: DonationPoolStatus.FUNDED, contributorCount: 1 });
      expect(next).toMatchObject({ season: 2, currentAmount: 0.5, contributorCount: 1 });

      expect(await service.reverseForOrder(await orderOf(id), 'refunded')).toBe(
        'ABSORBED_BY_PLATFORM',
      );

      expect(await poolModel.findById(funded?._id).lean()).toMatchObject({
        currentAmount: 1,
        contributorCount: 0,
      });
      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 0, contributorCount: 0 });
      expect(await contributorModel.countDocuments()).toBe(0);
    });

    it('a gift still waiting touches no contributor', async () => {
      const chosen = await record(0.4);
      await choose({ category: PANTS });
      const waiting = await record(0.2);

      expect(await service.reverseForOrder(await orderOf(waiting), 'refunded')).toBe(
        'NOT_ALLOCATED',
      );

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 1 });
      expect(await gift(chosen)).toMatchObject({ reversedAt: null });
    });

    it('a refund replayed decrements once', async () => {
      const id = await record(0.4);
      await record(0.3, OTHER);
      await choose({ category: PANTS });
      caller = { userId: OTHER.toString(), role: UserRole.CONSUMER };
      await choose({ category: PANTS });
      const orderId = await orderOf(id);

      await service.reverseForOrder(orderId, 'refunded');
      expect(await service.reverseForOrder(orderId, 'refunded')).toBe('NONE');

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 1 });
    });
  });

  describe('a closed account', () => {
    const close = async (userId: Types.ObjectId) => {
      const listener = new AdminUserEventsListener(donationModel, service);
      await listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent(userId.toString(), 'admin-1', 'admin@test.tn', false, 'closed'),
      );
    };

    it('its waiting gifts are allocated AUTO before they are hidden', async () => {
      const id = await record(0.2, CUSTOMER, 1);

      await close(CUSTOMER);

      expect(await gift(id)).toMatchObject({
        allocation: DonationAllocation.AUTO,
        isDeleted: true,
        goalCategoryAtContribution: TSHIRTS,
      });
      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 0.2, contributorCount: 1 });
    });

    it('a waiting gift hidden without being allocated is allocated by the sweep at its deadline', async () => {
      const id = await record(0.2, CUSTOMER, 30);
      await donationModel.collection.updateOne({ _id: id }, { $set: { isDeleted: true } });

      expect(await service.runChoiceSweep()).toBe(1);

      expect(await gift(id)).toMatchObject({ allocation: DonationAllocation.AUTO });
      expect(await poolsTotal()).toBe(0.2);
    });
  });
});
