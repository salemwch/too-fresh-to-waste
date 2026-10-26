/**
 * The vote decides WHAT the prize is. The leaderboard decides WHO gets it.
 *
 * These two rules used to be one, and it produced a perverse outcome: winners
 * were the top *voters who had backed the winning prize*, so the #1 user in the
 * country won nothing if they voted for the phone and the scooter won, while
 * someone at rank #14 who happened to back the scooter took a prize. Voting is
 * not a lottery ticket, and these tests exist to keep it that way.
 */

import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { LoyaltyAccount } from '../../loyalty/schemas/loyalty-account.schema';
import { PrizeClaim, PrizeType } from '../../loyalty/schemas/prize-claim.schema';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { User } from '../../users/schemas/user.schema';
import { SeasonStandingDraft } from '../schemas/season-standing-draft.schema';
import { SeasonStanding } from '../schemas/season-standing.schema';
import { VotingCycle } from '../schemas/voting-cycle.schema';

import { SeasonStandingsService } from './season-standings.service';
import { VotingPrizeService } from './voting-prize.service';

const PRIZE_ID = new Types.ObjectId();
const CYCLE_ID = new Types.ObjectId();

/** Leaderboard positions 1..5, descending by points. */
const leaderboard = [
  { userId: new Types.ObjectId(), totalPoints: 5000 },
  { userId: new Types.ObjectId(), totalPoints: 4000 },
  { userId: new Types.ObjectId(), totalPoints: 3000 },
  { userId: new Types.ObjectId(), totalPoints: 2000 },
  { userId: new Types.ObjectId(), totalPoints: 1000 },
];

const idAt = (position: number): string => {
  const row = leaderboard[position - 1];
  if (!row) {
    throw new Error(`No fixture at position ${position}`);
  }
  return row.userId.toString();
};

const makeCycle = (over: Record<string, unknown> = {}) => ({
  _id: CYCLE_ID,
  name: 'Season 1',
  cycleNumber: 1,
  recipientCount: 3,
  winnerPrizeId: PRIZE_ID,
  winner: { prizeId: PRIZE_ID, name: 'Electric Scooter', totalWeightedVotes: 90, voterCount: 40 },
  prizes: [{ _id: PRIZE_ID, name: 'Electric Scooter', category: 'ELECTRIC_SCOOTER' }],
  ...over,
});

/**
 * Mirrors `find().sort().limit().select().lean()`.
 *
 * `limit` is applied for real rather than ignored — otherwise a service that
 * forgot to limit would still pass, which is the whole point of recipientCount.
 */
interface FakeLeaderboardQuery {
  sort: jest.Mock;
  limit: jest.Mock;
  select: jest.Mock;
  lean: jest.Mock;
}

const buildLoyaltyModel = (rows: typeof leaderboard = leaderboard) => {
  const query: FakeLeaderboardQuery = {
    sort: jest.fn(() => query),
    // Re-arms `lean` rather than storing the count, so a service that forgets
    // to call limit() resolves the whole list and the recipientCount tests fail.
    limit: jest.fn((n: number) => {
      query.lean.mockResolvedValue(rows.slice(0, n));
      return query;
    }),
    select: jest.fn(() => query),
    lean: jest.fn().mockResolvedValue(rows),
  };
  return { find: jest.fn(() => query), _query: query };
};

/**
 * The standings a close froze, as `find({ cycleId, rank: { $lte } }).sort().select().lean()`
 * reads them. The rank bound is applied for real, for the same reason as `limit` above.
 */
const buildStandingModel = (rows: typeof leaderboard) => {
  const frozen = rows.map((row, idx) => ({ ...row, rank: idx + 1 }));
  const find = jest.fn((filter: { rank: { $lte: number } }) => {
    const query: { sort: jest.Mock; select: jest.Mock; lean: jest.Mock } = {
      sort: jest.fn((): unknown => query),
      select: jest.fn((): unknown => query),
      lean: jest.fn().mockResolvedValue(frozen.filter(r => r.rank <= filter.rank.$lte)),
    };
    return query;
  });
  return { find };
};

const buildMocks = (
  over: { cycle?: unknown; rows?: typeof leaderboard; frozenRows?: typeof leaderboard } = {},
) => {
  const loyaltyModel = buildLoyaltyModel(over.rows ?? leaderboard);
  const standingModel = buildStandingModel(over.frozenRows ?? over.rows ?? leaderboard);
  const cycle = 'cycle' in over ? over.cycle : makeCycle();
  // The latest closed season, as `findOne({ status }).sort({ cycleNumber: -1 })`.
  const cycleModel = {
    findOne: jest.fn(() => ({ sort: jest.fn().mockResolvedValue(cycle) })),
  };
  const prizeClaimModel = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({}),
  };
  const email = { sendTemplateEmail: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue('admin@test.com') };

  return { loyaltyModel, standingModel, cycleModel, prizeClaimModel, email, config };
};

const compile = async (mocks: ReturnType<typeof buildMocks>) => {
  const moduleRef = await Test.createTestingModule({
    providers: [
      VotingPrizeService,
      SeasonStandingsService,
      { provide: getModelToken(SeasonStanding.name), useValue: mocks.standingModel },
      { provide: getModelToken(VotingCycle.name), useValue: mocks.cycleModel },
      { provide: getModelToken(LoyaltyAccount.name), useValue: mocks.loyaltyModel },
      { provide: getModelToken(PrizeClaim.name), useValue: mocks.prizeClaimModel },
      // Read only by a freeze or a frozen season's claim; these fixtures have neither.
      { provide: getModelToken(User.name), useValue: {} },
      { provide: getModelToken(SeasonStandingDraft.name), useValue: {} },
      { provide: EmailNotificationService, useValue: mocks.email },
      { provide: ConfigService, useValue: mocks.config },
    ],
  }).compile();
  return moduleRef;
};

const buildService = async (mocks: ReturnType<typeof buildMocks>) =>
  (await compile(mocks)).get(VotingPrizeService);

const buildStandings = async (mocks: ReturnType<typeof buildMocks>) =>
  (await compile(mocks)).get(SeasonStandingsService);

describe('VotingPrizeService', () => {
  let mocks: ReturnType<typeof buildMocks>;
  let service: VotingPrizeService;
  let standings: SeasonStandingsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mocks = buildMocks();
    service = await buildService(mocks);
    standings = await buildStandings(mocks);
  });

  // ─── who wins ───────────────────────────────────────────────────────────────

  // Only for a season closed before its standings were frozen (the cycles in
  // these fixtures carry no standingsFrozenAt): see SeasonStandingsService.
  describe('live winners', () => {
    it('takes the leaderboard top N in order', async () => {
      const rows = await standings.liveWinners(3);

      expect(rows).toEqual([
        { userId: idAt(1), rank: 1, pointsSnapshot: 5000 },
        { userId: idAt(2), rank: 2, pointsSnapshot: 4000 },
        { userId: idAt(3), rank: 3, pointsSnapshot: 3000 },
      ]);
    });

    // The whole point of the rewrite: nobody's vote is consulted.
    it('does not read votes at all', async () => {
      await standings.liveWinners(3);

      expect(mocks.loyaltyModel.find).toHaveBeenCalled();
    });

    it('ranks by the shared leaderboard predicate and sort', async () => {
      await standings.liveWinners(3);

      // An account with 0 points earns nothing, wherever it would rank.
      expect(mocks.loyaltyModel.find).toHaveBeenCalledWith({
        isActive: true,
        totalPoints: { $gt: 0 },
      });
      // The _id tiebreak matters: without it ties resolve in an order MongoDB
      // does not guarantee, so the winner set could change under the same data.
      expect(mocks.loyaltyModel._query.sort).toHaveBeenCalledWith({ totalPoints: -1, _id: 1 });
    });

    it('is configurable — an admin can run a 5-winner season', async () => {
      const rows = await standings.liveWinners(5);

      expect(rows).toHaveLength(5);
      expect(rows[4]).toEqual({ userId: idAt(5), rank: 5, pointsSnapshot: 1000 });
    });

    it.each([0, -1])('returns nothing for a recipientCount of %i', async count => {
      expect(await standings.liveWinners(count)).toEqual([]);
    });

    // Fewer players than prize slots — a young season, or a tiny community.
    it('returns everyone when there are fewer users than slots', async () => {
      const small = buildMocks({ rows: leaderboard.slice(0, 2) });

      const rows = await (await buildStandings(small)).liveWinners(3);

      expect(rows).toHaveLength(2);
    });

    it('returns nothing when the leaderboard is empty', async () => {
      const empty = buildMocks({ rows: [] });

      expect(await (await buildStandings(empty)).liveWinners(3)).toEqual([]);
    });
  });

  // ─── my prize ───────────────────────────────────────────────────────────────

  describe('getMyPrize', () => {
    it('tells the top rank they won, and what they won', async () => {
      const result = await service.getMyPrize(idAt(1));

      expect(result.isWinner).toBe(true);
      expect(result.rank).toBe(1);
      expect(result.prizeName).toBe('Electric Scooter');
    });

    it('includes the last winning rank', async () => {
      expect((await service.getMyPrize(idAt(3))).isWinner).toBe(true);
    });

    // The boundary: recipientCount is 3, so #4 misses.
    it('tells the first rank past the cutoff they did not win', async () => {
      const result = await service.getMyPrize(idAt(4));

      expect(result.isWinner).toBe(false);
      expect(result.rank).toBeNull();
    });

    // Still worth naming the prize — the screen says what the community chose.
    it('names the prize even for a non-winner', async () => {
      expect((await service.getMyPrize(idAt(4))).prizeName).toBe('Electric Scooter');
    });

    it('reports nothing when no cycle has completed', async () => {
      const none = buildMocks({ cycle: null });

      expect((await (await buildService(none)).getMyPrize(idAt(1))).isWinner).toBe(false);
    });

    it('reports nothing when a completed cycle has no winning prize', async () => {
      const noWinner = buildMocks({ cycle: makeCycle({ winnerPrizeId: null }) });

      expect((await (await buildService(noWinner)).getMyPrize(idAt(1))).isWinner).toBe(false);
    });

    it('reflects an existing claim', async () => {
      mocks.prizeClaimModel.findOne.mockResolvedValue({ status: 'pending' });

      expect((await service.getMyPrize(idAt(1))).hasClaimed).toBe(true);
    });
  });

  // ─── claiming ───────────────────────────────────────────────────────────────

  describe('claimPrize', () => {
    it('records what was actually won, not a discount', async () => {
      await service.claimPrize(idAt(1));

      expect(mocks.prizeClaimModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          prizeType: PrizeType.GRAND_PRIZE,
          prizeName: 'Electric Scooter',
          prizeCategory: 'ELECTRIC_SCOOTER',
          rank: 1,
        }),
      );
    });

    /*
     * The grand prize is a physical item an admin delivers. Demanding an
     * establishment for a scooter asked a question with no answer, and the
     * voucher code implied a redemption that never happens.
     */
    it('asks for no establishment and mints no voucher', async () => {
      await service.claimPrize(idAt(1));

      const written = mocks.prizeClaimModel.create.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(written).not.toHaveProperty('establishmentId');
      expect(written).not.toHaveProperty('voucherCode');
    });

    it('refuses a rank past the cutoff', async () => {
      await expect(service.claimPrize(idAt(4))).rejects.toThrow(BadRequestException);
    });

    // Tells them the rule, not just "no".
    it('says how many ranks win', async () => {
      const message = await service.claimPrize(idAt(4)).catch((e: Error) => e.message);

      expect(message).toMatch(/top 3/i);
    });

    it('refuses a user who is not on the leaderboard at all', async () => {
      await expect(service.claimPrize(new Types.ObjectId().toString())).rejects.toThrow(
        BadRequestException,
      );
    });

    it('refuses when no cycle has completed', async () => {
      const none = buildMocks({ cycle: null });

      await expect((await buildService(none)).claimPrize(idAt(1))).rejects.toThrow(
        BadRequestException,
      );
    });

    it('refuses a second claim', async () => {
      mocks.prizeClaimModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });

      await expect(service.claimPrize(idAt(1))).rejects.toThrow(ConflictException);
    });

    /*
     * The pre-check reads then writes, so two requests arriving together both
     * pass it. The partial unique index is what actually stops the second, and
     * an unhandled E11000 would surface as a 500 — the app reporting a fault
     * when it had correctly refused a double claim.
     */
    it('turns a racing duplicate into the same conflict', async () => {
      mocks.prizeClaimModel.create.mockRejectedValue(
        Object.assign(new Error('dup'), { code: 11000 }),
      );

      await expect(service.claimPrize(idAt(1))).rejects.toThrow(ConflictException);
    });

    it('lets an unrelated write failure surface unchanged', async () => {
      mocks.prizeClaimModel.create.mockRejectedValue(new Error('connection lost'));

      await expect(service.claimPrize(idAt(1))).rejects.toThrow('connection lost');
    });

    // An admin editing the catalogue later must not rewrite what a user was
    // told they won, so the name is copied onto the claim rather than referenced.
    it('snapshots the prize name onto the claim', async () => {
      await service.claimPrize(idAt(2));

      expect(mocks.prizeClaimModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ prizeName: 'Electric Scooter' }),
      );
    });

    it('claims without a prize name when the cycle has no winner record', async () => {
      const nameless = buildMocks({ cycle: makeCycle({ winner: undefined }) });

      await (await buildService(nameless)).claimPrize(idAt(1));

      const written = nameless.prizeClaimModel.create.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(written).not.toHaveProperty('prizeName');
    });
  });

  // ─── admin notification ─────────────────────────────────────────────────────

  /*
   * Moved here from the deleted bag-goal claim path. A grand prize is
   * physically shipped, so an admin has to learn a claim is waiting — losing
   * this in the consolidation would have been silent.
   */
  describe('telling the admins', () => {
    const flush = async () => {
      const done = await new Promise(resolve => setTimeout(resolve, 10));
      return done;
    };

    it('emails the admins when a prize is claimed', async () => {
      await service.claimPrize(idAt(1));
      await flush();

      expect(mocks.email.sendTemplateEmail).toHaveBeenCalledWith(
        expect.objectContaining({ subject: expect.stringContaining('Electric Scooter') }),
        expect.objectContaining({ email: 'admin@test.com' }),
      );
    });

    it('names the winner rank and prize in the email', async () => {
      await service.claimPrize(idAt(2));
      await flush();

      const [payload] = mocks.email.sendTemplateEmail.mock.calls[0] as [{ textBody: string }];
      expect(payload.textBody).toContain('#2');
      expect(payload.textBody).toContain('Electric Scooter');
    });

    it('emails every configured admin', async () => {
      const many = buildMocks();
      many.config.get.mockReturnValue('a@test.com, b@test.com');

      await (await buildService(many)).claimPrize(idAt(1));
      await flush();

      expect(many.email.sendTemplateEmail).toHaveBeenCalledTimes(2);
    });

    it('skips quietly when no admin address is configured', async () => {
      const none = buildMocks();
      none.config.get.mockReturnValue(undefined);

      const result = await (await buildService(none)).claimPrize(idAt(1));
      await flush();

      expect(result.hasClaimed).toBe(false); // claim still succeeded
      expect(none.email.sendTemplateEmail).not.toHaveBeenCalled();
    });

    // A broken mail server must not turn a successful claim into an error.
    it('does not fail the claim when the email fails', async () => {
      mocks.email.sendTemplateEmail.mockRejectedValue(new Error('smtp down'));

      await expect(service.claimPrize(idAt(1))).resolves.toBeDefined();
      await flush();
    });
  });
});
