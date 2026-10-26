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

import { PrizeClaim, PrizeType } from '../../loyalty/schemas/prize-claim.schema';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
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
 * Who won is SeasonStandingsService.winners, the one place every reader asks
 * (real-MongoDB specs cover it: the 18-bag rule, frozen and live). Here it
 * answers the first `recipientCount` of the fixture leaderboard, which is
 * what it returns when every player reaches the season's bag bar.
 */
const buildMocks = (over: { cycle?: unknown; rows?: typeof leaderboard } = {}) => {
  const rows = over.rows ?? leaderboard;
  const standings = {
    winners: jest.fn(async (season: { recipientCount: number }) => {
      const top = await Promise.resolve(rows.slice(0, Math.max(0, season.recipientCount)));
      return top.map((row, idx) => ({
        userId: row.userId.toString(),
        rank: idx + 1,
        pointsSnapshot: row.totalPoints,
      }));
    }),
    mayClaim: jest.fn().mockResolvedValue(true),
  };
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

  return { standings, cycleModel, prizeClaimModel, email, config };
};

const compile = async (mocks: ReturnType<typeof buildMocks>) => {
  const moduleRef = await Test.createTestingModule({
    providers: [
      VotingPrizeService,
      { provide: SeasonStandingsService, useValue: mocks.standings },
      { provide: getModelToken(VotingCycle.name), useValue: mocks.cycleModel },
      { provide: getModelToken(PrizeClaim.name), useValue: mocks.prizeClaimModel },
      { provide: EmailNotificationService, useValue: mocks.email },
      { provide: ConfigService, useValue: mocks.config },
    ],
  }).compile();
  return moduleRef;
};

const buildService = async (mocks: ReturnType<typeof buildMocks>) =>
  (await compile(mocks)).get(VotingPrizeService);

describe('VotingPrizeService', () => {
  let mocks: ReturnType<typeof buildMocks>;
  let service: VotingPrizeService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mocks = buildMocks();
    service = await buildService(mocks);
  });

  // ─── who wins ───────────────────────────────────────────────────────────────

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
