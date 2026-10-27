/**
 * Who qualifies for which prize on the claim status, against a real MongoDB
 * replica set.
 *
 * A season closed before standings were frozen is ranked live, from the
 * loyalty accounts. Pinned here, each where a mutation survived:
 * - an account with points but no bag saved is not ranked, and so qualifies
 *   for no prize, even in a season that elected a grand prize;
 * - a grand-prize claim carries no discount percent (only a discount does);
 * - only an ACTIVE account wins, as at the close (a suspended one wins nothing).
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import { CycleStatus, PointReasonCode, UserStatus } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { VotingCycle, VotingCycleSchema } from '../../voting/schemas/voting-cycle.schema';
import { SeasonStandingsService } from '../../voting/services/season-standings.service';
import { LoyaltyAccount, LoyaltyAccountSchema } from '../schemas/loyalty-account.schema';
import { PrizeClaim, PrizeClaimSchema, PrizeType } from '../schemas/prize-claim.schema';
import { PrizeClaimService } from '../services/prize-claim.service';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;

type Json = Record<string, unknown>;
type Ctor<T> = new (...args: unknown[]) => T;

describe('Prize claim status: who qualifies (real MongoDB)', () => {
  let connection: Connection;
  let cycles: Model<Json>;
  let accounts: Model<Json>;
  let claims: Model<Json>;
  let users: Model<Json>;
  let service: PrizeClaimService;
  let cycleNumber = 0;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `prize_claim_place_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    cycles = connection.model(VotingCycle.name, VotingCycleSchema) as unknown as Model<Json>;
    accounts = connection.model(
      LoyaltyAccount.name,
      LoyaltyAccountSchema,
    ) as unknown as Model<Json>;
    claims = connection.model(PrizeClaim.name, PrizeClaimSchema) as unknown as Model<Json>;
    users = connection.model(User.name, UserSchema) as unknown as Model<Json>;
    const establishments = connection.model(Establishment.name, EstablishmentSchema);
    // A season ranked live never reads frozen standings: any read of them
    // fails the test. Its grand prize winners come from the live leaderboard
    // (SeasonStandingsService.winners), over the real accounts, users (only an
    // ACTIVE one wins) and seasons.
    const noFrozenRead = (what: string): never =>
      new Proxy(
        {},
        {
          get: (_t, prop) => {
            throw new Error(`${what} read (${String(prop)}) for a live season`);
          },
        },
      ) as never;
    const standingsService = new (
      SeasonStandingsService as unknown as Ctor<SeasonStandingsService>
    )(noFrozenRead('frozen standings'), accounts, cycles, users, noFrozenRead('freeze drafts'));
    service = new (PrizeClaimService as unknown as Ctor<PrizeClaimService>)(
      claims,
      accounts,
      cycles,
      establishments,
      standingsService,
    );
  }, 60_000);

  beforeEach(async () => {
    for (const m of Object.values(connection.models)) {
      await m.deleteMany({});
    }
  });

  afterAll(async () => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
    await connection.dropDatabase();
    await connection.close();
  });

  /** A closed season with no frozen standings, so it is ranked live. */
  async function liveRankedSeason(over: Json = {}): Promise<number> {
    cycleNumber += 1;
    const now = Date.now();
    await cycles.collection.insertOne({
      name: `Season ${cycleNumber}`,
      cycleNumber,
      status: CycleStatus.COMPLETED,
      cycleStartDate: new Date(now - 90 * DAY_MS),
      cycleEndDate: new Date(now - DAY_MS),
      seasonBagTarget: 100,
      seasonBagProgress: 120,
      minimumBags: 1,
      recipientCount: 3,
      prizes: [],
      ...over,
    });
    return cycleNumber;
  }

  async function account(
    points: number,
    bags: number,
    status: UserStatus = UserStatus.ACTIVE,
  ): Promise<string> {
    const userId = new Types.ObjectId();
    await users.collection.insertOne({
      _id: userId,
      email: `${userId.toHexString()}@test.tn`,
      status,
    });
    await accounts.collection.insertOne({
      userId,
      totalPoints: points,
      availablePoints: points,
      lifetimePointsEarned: points,
      totalBagsSaved: bags,
      totalOrdersCount: bags,
      // The bags, saved in the season: they count toward its grand prize bar.
      pointsHistory:
        bags > 0
          ? [
              {
                orderId: new Types.ObjectId(),
                reasonCode: PointReasonCode.ORDER_PICKUP,
                points: 10,
                bagCount: bags,
                createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
              },
            ]
          : [],
      isActive: true,
    });
    return userId.toHexString();
  }

  // Mutations: the live path drops the bag check, and ranks the account; or
  // the prize type stops checking for a rank (`null <= 3` is true in JS) and
  // offers the grand prize to an unranked user.
  it('an account with points but no bag saved is not ranked and qualifies for no prize, grand prize season included', async () => {
    await liveRankedSeason({ winnerPrizeId: new Types.ObjectId() });
    const userId = await account(500, 0);

    const status = await service.getClaimStatus(userId);

    expect(status).toMatchObject({ rank: null, eligiblePrizeType: null, hasClaimed: false });
  });

  it('the same account with a bag saved ranks first and qualifies for the grand prize (guard against over-refusing)', async () => {
    await liveRankedSeason({ winnerPrizeId: new Types.ObjectId() });
    const userId = await account(500, 1);

    const status = await service.getClaimStatus(userId);

    expect(status).toMatchObject({ rank: 1, eligiblePrizeType: PrizeType.GRAND_PRIZE });
  });

  // Mutation: the live winners drop the ACTIVE lookup, and a suspended
  // account with the most points takes the grand prize the close would refuse.
  it('a suspended account with the most points and the bags is not a grand prize winner', async () => {
    // One slot, so the suspended account would take it from the active one.
    await liveRankedSeason({ winnerPrizeId: new Types.ObjectId(), recipientCount: 1 });
    const suspended = await account(900, 1, UserStatus.SUSPENDED);
    const active = await account(500, 1);

    const [lost, won] = await Promise.all([
      service.getClaimStatus(suspended),
      service.getClaimStatus(active),
    ]);

    expect(lost.eligiblePrizeType).not.toBe(PrizeType.GRAND_PRIZE);
    expect(won.eligiblePrizeType).toBe(PrizeType.GRAND_PRIZE);
  });

  // Mutation: every claim gets a `discountPercent`, so a grand prize reads
  // as a 10% voucher.
  it('a grand-prize claim carries no discount percent; a discount claim does', async () => {
    const season = await liveRankedSeason({ winnerPrizeId: new Types.ObjectId() });
    const winner = await account(500, 1);
    const other = await account(100, 1);
    const claim = (userId: string, prizeType: PrizeType, rank: number): Json => ({
      userId: new Types.ObjectId(userId),
      prizeType,
      status: 'pending',
      rank,
      totalPoints: 100,
      cycleNumber: season,
      createdAt: new Date(),
    });
    await claims.collection.insertMany([
      claim(winner, PrizeType.GRAND_PRIZE, 1),
      claim(other, PrizeType.DISCOUNT, 2),
    ]);

    const grand = (await service.getClaimStatus(winner)).claim as Json | null;
    const discount = (await service.getClaimStatus(other)).claim as Json | null;

    expect(grand).toMatchObject({ prizeType: PrizeType.GRAND_PRIZE });
    expect(grand).not.toHaveProperty('discountPercent');
    // Stored before the percent was: read as the default 10.
    expect(discount).toMatchObject({ prizeType: PrizeType.DISCOUNT, discountPercent: 10 });
  });
});
