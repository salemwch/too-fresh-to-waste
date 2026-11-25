/**
 * voting.service.extended.spec.ts
 *
 * Covers all methods and edge cases NOT already tested in voting.service.spec.ts:
 *   deleteCycle, listCycles, openBallot, closeBallotAndTally, expireCycle,
 *   archiveCycle, manualTally, createEligibilitySnapshots, retrySnapshot,
 *   getHistory, getCycleStats, castVote (11000 duplicate key), getActiveCycle
 *   (ACTIVE status path), and tally deterministic ordering.
 */

import { CycleStatus } from '@foodwaste/shared';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { prizeImageCleanupStub } from '../../../test/helpers/prize-image-cleanup-stub';
import { LoyaltyAccount } from '../../loyalty/schemas/loyalty-account.schema';
import { PrizeClaim } from '../../loyalty/schemas/prize-claim.schema';
import { Counter } from '../schemas/counter.schema';
import { Vote } from '../schemas/vote.schema';
import { VotingAuditLog } from '../schemas/voting-audit-log.schema';
import { DEFAULT_SEASON_BAG_TARGET, VotingCycle } from '../schemas/voting-cycle.schema';
import { VotingEligibility } from '../schemas/voting-eligibility.schema';
import { VOTING_AUDIT_ACTIONS, VOTING_ERROR_CODES } from '../voting.constants';
import { type SeasonClose, SeasonStandingsService } from '../services/season-standings.service';
import { SeasonWinnerNotifier } from '../services/season-winner-notifier.service';
import { VotingService } from '../voting.service';

// ── Shared IDs ────────────────────────────────────────────────────────────────

const mockCycleId = new Types.ObjectId();
const mockUserId = new Types.ObjectId();
const mockAdminId = new Types.ObjectId();
const mockPrizeId1 = new Types.ObjectId();
const mockPrizeId2 = new Types.ObjectId();
const mockPrizeId3 = new Types.ObjectId();

// ── Mock model factory (mirrors voting.service.spec.ts) ───────────────────────

const createMockModel = () => ({
  create: jest.fn(),
  find: jest.fn().mockReturnValue({
    sort: jest.fn().mockReturnValue({
      skip: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue([]),
      }),
      select: jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
    }),
  }),
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  findOne: jest.fn(),
  exists: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
  deleteOne: jest.fn(),
  countDocuments: jest.fn().mockResolvedValue(0),
  aggregate: jest.fn().mockResolvedValue([]),
  bulkWrite: jest.fn().mockResolvedValue({}),
});

// ─────────────────────────────────────────────────────────────────────────────

describe('VotingService (extended)', () => {
  let service: VotingService;
  let cycleModel: ReturnType<typeof createMockModel>;
  let voteModel: ReturnType<typeof createMockModel>;
  let eligibilityModel: ReturnType<typeof createMockModel>;
  let auditLogModel: ReturnType<typeof createMockModel>;
  let counterModel: ReturnType<typeof createMockModel>;
  let loyaltyModel: ReturnType<typeof createMockModel>;
  let prizeClaimModel: ReturnType<typeof createMockModel>;
  let winnerNotifierMock: { enqueue: jest.Mock };
  /**
   * Stands in for the freeze with its last step only: the guarded status
   * write. The freeze itself is proven against MongoDB in
   * season-standings.integration.spec.ts.
   */
  const seasonStandingsMock = {
    /** The caller's bags in the season up to a date (proven in season-standings.integration.spec.ts). */
    bagsOf: jest.fn(),
    closeSeason: jest.fn(async (close: SeasonClose) => {
      const closed: unknown = await cycleModel.findOneAndUpdate(
        { _id: new Types.ObjectId(close.cycleId), status: close.from, ...close.still },
        { $set: { ...close.set, standingsFrozenAt: new Date() } },
        { new: true },
      );
      return closed;
    }),
  };

  beforeEach(async () => {
    cycleModel = createMockModel();
    voteModel = createMockModel();
    eligibilityModel = createMockModel();
    auditLogModel = createMockModel();
    counterModel = createMockModel();
    loyaltyModel = createMockModel();
    prizeClaimModel = createMockModel();
    winnerNotifierMock = { enqueue: jest.fn().mockResolvedValue(true) };
    seasonStandingsMock.bagsOf.mockReset().mockResolvedValue(0);
    seasonStandingsMock.closeSeason.mockClear();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VotingService,
        prizeImageCleanupStub(),
        { provide: getModelToken(VotingCycle.name), useValue: cycleModel },
        { provide: getModelToken(Vote.name), useValue: voteModel },
        { provide: getModelToken(VotingEligibility.name), useValue: eligibilityModel },
        { provide: getModelToken(VotingAuditLog.name), useValue: auditLogModel },
        { provide: getModelToken(Counter.name), useValue: counterModel },
        { provide: getModelToken(LoyaltyAccount.name), useValue: loyaltyModel },
        { provide: getModelToken(PrizeClaim.name), useValue: prizeClaimModel },
        { provide: SeasonWinnerNotifier, useValue: winnerNotifierMock },
        { provide: SeasonStandingsService, useValue: seasonStandingsMock },
      ],
    }).compile();

    service = module.get<VotingService>(VotingService);
  });

  // ── deleteCycle ─────────────────────────────────────────────────────────────

  describe('deleteCycle', () => {
    it('should delete a DRAFT cycle successfully', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.DRAFT,
      });
      cycleModel.deleteOne.mockResolvedValue({ deletedCount: 1 });

      await expect(service.deleteCycle(mockCycleId.toString())).resolves.toBeUndefined();

      expect(cycleModel.deleteOne).toHaveBeenCalledWith({ _id: mockCycleId });
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.deleteCycle(mockCycleId.toString())).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when cycle is ACTIVE (not DRAFT)', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });

      await expect(service.deleteCycle(mockCycleId.toString())).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException when cycle is COMPLETED (not DRAFT)', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.COMPLETED,
      });

      await expect(service.deleteCycle(mockCycleId.toString())).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException when cycle is BALLOT_OPEN (not DRAFT)', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
      });

      await expect(service.deleteCycle(mockCycleId.toString())).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // ── listCycles ──────────────────────────────────────────────────────────────

  describe('listCycles', () => {
    it('should return cycles array and total count', async () => {
      const fakeCycles = [
        { _id: new Types.ObjectId(), name: 'Cycle A', status: CycleStatus.ACTIVE },
        { _id: new Types.ObjectId(), name: 'Cycle B', status: CycleStatus.DRAFT },
      ];
      // Wire the find().sort().skip().limit() chain
      cycleModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          skip: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue(fakeCycles),
          }),
        }),
      });
      cycleModel.countDocuments.mockResolvedValue(2);

      const result = await service.listCycles(1, 10);

      expect(result.cycles).toEqual(fakeCycles);
      expect(result.total).toBe(2);
    });

    it('should pass correct skip offset based on page and limit', async () => {
      const mockSkip = jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue([]) });
      const mockSort = jest.fn().mockReturnValue({ skip: mockSkip });
      cycleModel.find.mockReturnValue({ sort: mockSort });
      cycleModel.countDocuments.mockResolvedValue(50);

      await service.listCycles(3, 10); // page=3, limit=10 → skip=20

      expect(mockSkip).toHaveBeenCalledWith(20);
    });

    it('should return zero total and empty array when no cycles exist', async () => {
      cycleModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          skip: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([]),
          }),
        }),
      });
      cycleModel.countDocuments.mockResolvedValue(0);

      const result = await service.listCycles(1, 10);

      expect(result.cycles).toEqual([]);
      expect(result.total).toBe(0);
    });
  });

  // ── openBallot ──────────────────────────────────────────────────────────────

  describe('openBallot', () => {
    it('should transition ACTIVE → BALLOT_OPEN with correct ballot timing', async () => {
      const now = Date.now();
      const updatedCycle = {
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
        snapshotReady: false,
        ballotOpensAt: new Date(now),
        ballotClosesAt: new Date('2027-06-30T23:00:00.000Z'),
      };
      cycleModel.findOneAndUpdate.mockResolvedValue(updatedCycle);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.openBallot(mockCycleId.toString());

      expect(result).toBe(updatedCycle);
    });

    it('should open the vote until the season end date, read in the same write', async () => {
      const before = new Date();
      const updatedCycle = { _id: mockCycleId, status: CycleStatus.BALLOT_OPEN };
      cycleModel.findOneAndUpdate.mockResolvedValue(updatedCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.openBallot(mockCycleId.toString());

      const [filter, pipeline, options] = cycleModel.findOneAndUpdate.mock.calls[0] as [
        unknown,
        Array<{ $set: Record<string, unknown> }>,
        unknown,
      ];
      expect(filter).toEqual({
        _id: new Types.ObjectId(mockCycleId.toString()),
        status: CycleStatus.ACTIVE,
      });
      expect(options).toEqual({ new: true });
      const set = pipeline[0]?.$set ?? {};
      expect(set).toEqual(
        expect.objectContaining({
          status: CycleStatus.BALLOT_OPEN,
          snapshotReady: false,
          // No more 48 h ballot: it closes when the season ends.
          ballotClosesAt: '$cycleEndDate',
        }),
      );
      expect((set['ballotOpensAt'] as Date).getTime()).toBeGreaterThanOrEqual(
        before.getTime() - 100,
      );
    });

    it('should return null if cycle is not ACTIVE (findOneAndUpdate returns null)', async () => {
      cycleModel.findOneAndUpdate.mockResolvedValue(null);

      const result = await service.openBallot(mockCycleId.toString());

      expect(result).toBeNull();
      // Audit log must NOT be written when the transition is a no-op
      expect(auditLogModel.create).not.toHaveBeenCalled();
    });

    it('should write audit log with OPEN_BALLOT action on success', async () => {
      const updatedCycle = { _id: mockCycleId, status: CycleStatus.BALLOT_OPEN };
      cycleModel.findOneAndUpdate.mockResolvedValue(updatedCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.openBallot(mockCycleId.toString());

      expect(auditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: VOTING_AUDIT_ACTIONS.OPEN_BALLOT,
          fromStatus: CycleStatus.ACTIVE,
          toStatus: CycleStatus.BALLOT_OPEN,
        }),
      );
    });
  });

  // ── closeBallotAndTally ─────────────────────────────────────────────────────

  describe('closeBallotAndTally', () => {
    /**
     * closeBallotAndTally calls findOneAndUpdate twice:
     *   1st: BALLOT_OPEN → TALLYING
     *   2nd (inside runTally): TALLYING → COMPLETED
     *
     * We also need cycleModel.findById (inside runTally) to return a cycle doc.
     */

    const buildTallyingCycle = () => ({
      _id: mockCycleId,
      status: CycleStatus.TALLYING,
      prizes: [
        { _id: mockPrizeId1, name: 'Phone' },
        { _id: mockPrizeId2, name: 'Scooter' },
      ],
    });

    const buildCompletedCycle = (winner?: object) => ({
      _id: mockCycleId,
      status: CycleStatus.COMPLETED,
      isLive: null,
      ...(winner ? { winner } : {}),
    });

    it('should return null if cycle is not BALLOT_OPEN', async () => {
      cycleModel.findOneAndUpdate.mockResolvedValue(null);

      const result = await service.closeBallotAndTally(mockCycleId.toString());

      expect(result).toBeNull();
      expect(auditLogModel.create).not.toHaveBeenCalled();
    });

    it('should transition BALLOT_OPEN → TALLYING → COMPLETED with winner set', async () => {
      const tallyingCycle = buildTallyingCycle();
      const completedCycle = buildCompletedCycle({ prizeId: mockPrizeId1, name: 'Phone' });

      // 1st call: BALLOT_OPEN → TALLYING
      cycleModel.findOneAndUpdate
        .mockResolvedValueOnce(tallyingCycle)
        // 2nd call (runTally): TALLYING → COMPLETED
        .mockResolvedValueOnce(completedCycle);

      cycleModel.findById.mockResolvedValue(tallyingCycle);

      voteModel.aggregate.mockResolvedValue([
        { _id: mockPrizeId1, votes: 8 },
        { _id: mockPrizeId2, votes: 2 },
      ]);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.closeBallotAndTally(mockCycleId.toString());

      expect(result).toBe(completedCycle);
      expect(result?.status).toBe(CycleStatus.COMPLETED);
    });

    it('should set isLive = null after completion', async () => {
      const tallyingCycle = buildTallyingCycle();
      const completedCycle = buildCompletedCycle();
      (completedCycle as Record<string, unknown>)['isLive'] = null;

      cycleModel.findOneAndUpdate
        .mockResolvedValueOnce(tallyingCycle)
        .mockResolvedValueOnce(completedCycle);
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.closeBallotAndTally(mockCycleId.toString());

      // The 2nd findOneAndUpdate call (runTally) must set isLive: null
      const secondCall = cycleModel.findOneAndUpdate.mock.calls[1] as [
        unknown,
        { $set: Record<string, unknown> },
        unknown,
      ];
      expect(secondCall[1].$set['isLive']).toBeNull();
      expect(result?.status).toBe(CycleStatus.COMPLETED);
    });

    it('should elect the first listed prize when nobody voted, and still COMPLETE', async () => {
      const tallyingCycle = buildTallyingCycle();
      const completed = buildCompletedCycle();

      cycleModel.findOneAndUpdate
        .mockResolvedValueOnce(tallyingCycle)
        .mockResolvedValueOnce(completed);
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]); // no votes
      auditLogModel.create.mockResolvedValue({});

      const result = await service.closeBallotAndTally(mockCycleId.toString());

      expect(result?.status).toBe(CycleStatus.COMPLETED);
      // The target was met, so the winners get a prize either way: the first one.
      const secondCall = cycleModel.findOneAndUpdate.mock.calls[1] as [
        unknown,
        { $set: Record<string, unknown> },
        unknown,
      ];
      expect(secondCall[1].$set['winner']).toMatchObject({
        prizeId: mockPrizeId1,
        name: 'Phone',
        voterCount: 0,
        totalWeightedVotes: 0,
      });
      expect(secondCall[1].$set['winnerPrizeId']).toEqual(mockPrizeId1);
      expect(seasonStandingsMock.closeSeason).toHaveBeenCalledWith(
        expect.objectContaining({ prizeElected: true }),
      );
    });

    it('should elect no prize, and still COMPLETE, when the season lists none', async () => {
      const noPrizes = { ...buildTallyingCycle(), prizes: [] };
      const completed = buildCompletedCycle();

      cycleModel.findOneAndUpdate.mockResolvedValueOnce(noPrizes).mockResolvedValueOnce(completed);
      cycleModel.findById.mockResolvedValue(noPrizes);
      voteModel.aggregate.mockResolvedValue([]);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.closeBallotAndTally(mockCycleId.toString());

      expect(result?.status).toBe(CycleStatus.COMPLETED);
      const secondCall = cycleModel.findOneAndUpdate.mock.calls[1] as [
        unknown,
        { $set: Record<string, unknown> },
        unknown,
      ];
      expect(secondCall[1].$set).not.toHaveProperty('winner');
      expect(secondCall[1].$set).not.toHaveProperty('winnerPrizeId');
      expect(seasonStandingsMock.closeSeason).toHaveBeenCalledWith(
        expect.objectContaining({ prizeElected: false }),
      );
    });

    it('should write audit log for CLOSE_BALLOT action', async () => {
      const tallyingCycle = buildTallyingCycle();
      const completedCycle = buildCompletedCycle();

      cycleModel.findOneAndUpdate
        .mockResolvedValueOnce(tallyingCycle)
        .mockResolvedValueOnce(completedCycle);
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      auditLogModel.create.mockResolvedValue({});

      await service.closeBallotAndTally(mockCycleId.toString());

      // First audit log call is CLOSE_BALLOT
      const firstAuditCall = auditLogModel.create.mock.calls[0] as [Record<string, unknown>];
      expect(firstAuditCall[0]).toMatchObject({
        action: VOTING_AUDIT_ACTIONS.CLOSE_BALLOT,
        fromStatus: CycleStatus.BALLOT_OPEN,
        toStatus: CycleStatus.TALLYING,
      });
    });

    it('queues the winner pushes when the completed cycle has a winnerPrizeId', async () => {
      const tallyingCycle = buildTallyingCycle();
      const winnerPrizeId = mockPrizeId1;
      const completedCycleWithWinner = {
        ...buildCompletedCycle({ prizeId: winnerPrizeId, name: 'Phone' }),
        winnerPrizeId,
        recipientCount: 3,
        winner: { name: 'Phone', prizeId: winnerPrizeId },
      };

      cycleModel.findOneAndUpdate
        .mockResolvedValueOnce(tallyingCycle)
        .mockResolvedValueOnce(completedCycleWithWinner);
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([{ _id: winnerPrizeId, votes: 3 }]);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.closeBallotAndTally(mockCycleId.toString());

      expect(result?.status).toBe(CycleStatus.COMPLETED);
      // Fire-and-forget: the close already marked the winners owed the push;
      // the job reads them from the frozen standings.
      expect(winnerNotifierMock.enqueue).toHaveBeenCalledWith(mockCycleId.toString());
    });

    it('queues no winner push when the completed cycle has no winnerPrizeId', async () => {
      const tallyingCycle = buildTallyingCycle();
      const completedNoWinner = buildCompletedCycle(); // no winnerPrizeId

      cycleModel.findOneAndUpdate
        .mockResolvedValueOnce(tallyingCycle)
        .mockResolvedValueOnce(completedNoWinner);
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      auditLogModel.create.mockResolvedValue({});

      await service.closeBallotAndTally(mockCycleId.toString());

      expect(winnerNotifierMock.enqueue).not.toHaveBeenCalled();
    });
  });

  // ── expireCycle ─────────────────────────────────────────────────────────────

  describe('expireCycle', () => {
    it('should transition ACTIVE → EXPIRED and set isLive = null', async () => {
      const expiredCycle = {
        _id: mockCycleId,
        status: CycleStatus.EXPIRED,
        isLive: null,
      };
      cycleModel.findOneAndUpdate.mockResolvedValue(expiredCycle);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.expireCycle(mockCycleId.toString());

      expect(result).toBe(expiredCycle);
      expect(result?.status).toBe(CycleStatus.EXPIRED);
      expect(result?.isLive).toBeNull();
    });

    it('should call findOneAndUpdate with ACTIVE filter and set status=EXPIRED, isLive=null', async () => {
      const expiredCycle = { _id: mockCycleId, status: CycleStatus.EXPIRED, isLive: null };
      cycleModel.findOneAndUpdate.mockResolvedValue(expiredCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.expireCycle(mockCycleId.toString());

      expect(cycleModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(mockCycleId.toString()),
          status: CycleStatus.ACTIVE,
          $expr: {
            $and: [
              {
                $lt: [
                  { $ifNull: ['$seasonBagProgress', 0] },
                  { $ifNull: ['$seasonBagTarget', DEFAULT_SEASON_BAG_TARGET] },
                ],
              },
              // The app's clock (a JS Date), the one the cron read the end date with.
              { $lte: ['$cycleEndDate', expect.any(Date)] },
            ],
          },
        },
        {
          $set: { status: CycleStatus.EXPIRED, isLive: null, standingsFrozenAt: expect.any(Date) },
        },
        { new: true },
      );
    });

    it('should return null if cycle is not ACTIVE', async () => {
      cycleModel.findOneAndUpdate.mockResolvedValue(null);

      const result = await service.expireCycle(mockCycleId.toString());

      expect(result).toBeNull();
      expect(auditLogModel.create).not.toHaveBeenCalled();
    });

    it('should write audit log with EXPIRE action on success', async () => {
      const expiredCycle = { _id: mockCycleId, status: CycleStatus.EXPIRED, isLive: null };
      cycleModel.findOneAndUpdate.mockResolvedValue(expiredCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.expireCycle(mockCycleId.toString());

      expect(auditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: VOTING_AUDIT_ACTIONS.EXPIRE,
          fromStatus: CycleStatus.ACTIVE,
          toStatus: CycleStatus.EXPIRED,
        }),
      );
    });
  });

  // ── archiveCycle ────────────────────────────────────────────────────────────

  describe('archiveCycle', () => {
    const adminId = mockAdminId.toString();

    it('should archive a COMPLETED cycle → ARCHIVED', async () => {
      const beforeCycle = { _id: mockCycleId, status: CycleStatus.COMPLETED };
      const archivedCycle = { _id: mockCycleId, status: CycleStatus.ARCHIVED };

      cycleModel.findOne.mockResolvedValue(beforeCycle);
      cycleModel.findOneAndUpdate.mockResolvedValue(archivedCycle);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.archiveCycle(mockCycleId.toString(), adminId);

      expect(result.status).toBe(CycleStatus.ARCHIVED);
    });

    it('should archive an EXPIRED cycle → ARCHIVED', async () => {
      const beforeCycle = { _id: mockCycleId, status: CycleStatus.EXPIRED };
      const archivedCycle = { _id: mockCycleId, status: CycleStatus.ARCHIVED };

      cycleModel.findOne.mockResolvedValue(beforeCycle);
      cycleModel.findOneAndUpdate.mockResolvedValue(archivedCycle);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.archiveCycle(mockCycleId.toString(), adminId);

      expect(result.status).toBe(CycleStatus.ARCHIVED);
    });

    it('should throw BadRequestException when cycle is ACTIVE (cannot archive)', async () => {
      // findOne with $in filter returns null (ACTIVE not in the allowed set)
      cycleModel.findOne.mockResolvedValue(null);
      // findById returns the ACTIVE cycle so the error message is accurate
      cycleModel.findById.mockResolvedValue({ _id: mockCycleId, status: CycleStatus.ACTIVE });

      await expect(service.archiveCycle(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException when cycle is DRAFT (cannot archive)', async () => {
      cycleModel.findOne.mockResolvedValue(null);
      cycleModel.findById.mockResolvedValue({ _id: mockCycleId, status: CycleStatus.DRAFT });

      await expect(service.archiveCycle(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException when cycle is BALLOT_OPEN (cannot archive)', async () => {
      cycleModel.findOne.mockResolvedValue(null);
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
      });

      await expect(service.archiveCycle(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findOne.mockResolvedValue(null);
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.archiveCycle(mockCycleId.toString(), adminId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should write audit log with correct fromStatus (COMPLETED)', async () => {
      const beforeCycle = { _id: mockCycleId, status: CycleStatus.COMPLETED };
      const archivedCycle = { _id: mockCycleId, status: CycleStatus.ARCHIVED };

      cycleModel.findOne.mockResolvedValue(beforeCycle);
      cycleModel.findOneAndUpdate.mockResolvedValue(archivedCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.archiveCycle(mockCycleId.toString(), adminId);

      expect(auditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: VOTING_AUDIT_ACTIONS.ARCHIVE,
          fromStatus: CycleStatus.COMPLETED,
          toStatus: CycleStatus.ARCHIVED,
        }),
      );
    });

    it('should write audit log with correct fromStatus (EXPIRED)', async () => {
      const beforeCycle = { _id: mockCycleId, status: CycleStatus.EXPIRED };
      const archivedCycle = { _id: mockCycleId, status: CycleStatus.ARCHIVED };

      cycleModel.findOne.mockResolvedValue(beforeCycle);
      cycleModel.findOneAndUpdate.mockResolvedValue(archivedCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.archiveCycle(mockCycleId.toString(), adminId);

      expect(auditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: VOTING_AUDIT_ACTIONS.ARCHIVE,
          fromStatus: CycleStatus.EXPIRED,
          toStatus: CycleStatus.ARCHIVED,
        }),
      );
    });
  });

  // ── resumeTally ─────────────────────────────────────────────────────────────

  describe('resumeTally', () => {
    const tallyingCycle = {
      _id: mockCycleId,
      status: CycleStatus.TALLYING,
      prizes: [{ _id: mockPrizeId1, name: 'Phone' }],
    };

    it('closes a cycle left in TALLYING', async () => {
      const completedCycle = { _id: mockCycleId, status: CycleStatus.COMPLETED, isLive: null };
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      cycleModel.findOneAndUpdate.mockResolvedValue(completedCycle);
      auditLogModel.create.mockResolvedValue({});

      await expect(service.resumeTally(mockCycleId.toString())).resolves.toBe(completedCycle);
    });

    // Another worker, or an admin, closed it first: the losing side of a race.
    it('returns null when the cycle was closed by someone else meanwhile', async () => {
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      cycleModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(service.resumeTally(mockCycleId.toString())).resolves.toBeNull();
      expect(auditLogModel.create).not.toHaveBeenCalled();
    });

    it('lets any other failure surface, for the cron to log and retry', async () => {
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      cycleModel.findOneAndUpdate.mockRejectedValue(new Error('Transaction aborted'));

      await expect(service.resumeTally(mockCycleId.toString())).rejects.toThrow(
        'Transaction aborted',
      );
    });

    it('lets an unknown cycle surface as not found', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.resumeTally(mockCycleId.toString())).rejects.toThrow(NotFoundException);
    });
  });

  // ── manualTally ─────────────────────────────────────────────────────────────

  describe('manualTally', () => {
    const adminId = mockAdminId.toString();

    const tallyingCycle = {
      _id: mockCycleId,
      status: CycleStatus.TALLYING,
      prizes: [{ _id: mockPrizeId1, name: 'Phone' }],
    };

    it('should run tally on a TALLYING cycle and return completed doc', async () => {
      const completedCycle = { _id: mockCycleId, status: CycleStatus.COMPLETED, isLive: null };

      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([
        { _id: mockPrizeId1, totalWeightedVotes: 500, voterCount: 5 },
      ]);
      cycleModel.findOneAndUpdate.mockResolvedValue(completedCycle);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.manualTally(mockCycleId.toString(), adminId);

      expect(result.status).toBe(CycleStatus.COMPLETED);
    });

    it('should be a no-op and return existing doc for already COMPLETED cycle', async () => {
      const completedCycle = { _id: mockCycleId, status: CycleStatus.COMPLETED };
      cycleModel.findById.mockResolvedValue(completedCycle);

      const result = await service.manualTally(mockCycleId.toString(), adminId);

      expect(result).toBe(completedCycle);
      // No tally aggregation or update should run
      expect(voteModel.aggregate).not.toHaveBeenCalled();
      expect(cycleModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException for non-TALLYING, non-COMPLETED cycle', async () => {
      cycleModel.findById.mockResolvedValue({ _id: mockCycleId, status: CycleStatus.BALLOT_OPEN });

      await expect(service.manualTally(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException for ACTIVE cycle', async () => {
      cycleModel.findById.mockResolvedValue({ _id: mockCycleId, status: CycleStatus.ACTIVE });

      await expect(service.manualTally(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.manualTally(mockCycleId.toString(), adminId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should write MANUAL_TALLY audit log after successful tally', async () => {
      const completedCycle = { _id: mockCycleId, status: CycleStatus.COMPLETED };

      cycleModel.findById.mockResolvedValue(tallyingCycle);
      voteModel.aggregate.mockResolvedValue([]);
      cycleModel.findOneAndUpdate.mockResolvedValue(completedCycle);
      auditLogModel.create.mockResolvedValue({});

      await service.manualTally(mockCycleId.toString(), adminId);

      // manualTally writes its own MANUAL_TALLY audit log AFTER runTally writes TALLY
      const auditCalls = auditLogModel.create.mock.calls as [Record<string, unknown>][];
      const manualTallyLog = auditCalls.find(
        ([args]) => args['action'] === VOTING_AUDIT_ACTIONS.MANUAL_TALLY,
      );
      expect(manualTallyLog).toBeDefined();
      expect(manualTallyLog?.[0]).toMatchObject({
        action: VOTING_AUDIT_ACTIONS.MANUAL_TALLY,
        fromStatus: CycleStatus.TALLYING,
        toStatus: CycleStatus.COMPLETED,
      });
    });
  });

  // ── createEligibilitySnapshots ──────────────────────────────────────────────

  describe('createEligibilitySnapshots', () => {
    const cycle = {
      _id: mockCycleId,
      status: CycleStatus.BALLOT_OPEN,
      cycleStartDate: new Date('2026-01-01'),
      cycleEndDate: new Date('2099-01-01'),
      ballotOpensAt: new Date('2026-06-01'),
      minimumBags: 50,
    };

    const countedWindow = () => {
      const pipeline = (loyaltyModel.aggregate.mock.calls[0] as unknown[][])[0] as Array<
        Record<string, unknown>
      >;
      const match = pipeline.find(
        stage => '$match' in stage && JSON.stringify(stage).includes('pointsHistory.createdAt'),
      ) as { $match: Record<string, unknown> };
      return match.$match['pointsHistory.createdAt'] as { $gte: Date; $lt: Date };
    };

    it('should create snapshots for eligible users using $setOnInsert and return count', async () => {
      const eligibleUsers = [
        { _id: new Types.ObjectId(), bagsSavedInCycle: 60 },
        { _id: new Types.ObjectId(), bagsSavedInCycle: 80 },
      ];

      cycleModel.findById.mockResolvedValue(cycle);

      // First aggregate call: getEligibleUsersForCycle
      loyaltyModel.aggregate.mockResolvedValue(eligibleUsers);

      // loyaltyModel.find for points lookup
      loyaltyModel.find.mockResolvedValue([
        { userId: eligibleUsers[0]!._id, availablePoints: 100 },
        { userId: eligibleUsers[1]!._id, availablePoints: 200 },
      ]);

      eligibilityModel.bulkWrite.mockResolvedValue({});
      cycleModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const count = await service.createEligibilitySnapshots(mockCycleId.toString());

      expect(count).toBe(2);
      expect(eligibilityModel.bulkWrite).toHaveBeenCalled();

      // Verify $setOnInsert is used (not $set) for idempotent upserts
      const bulkOps = eligibilityModel.bulkWrite.mock.calls[0]![0] as Array<{
        updateOne: { update: Record<string, unknown> };
      }>;
      expect(bulkOps[0]!.updateOne.update).toHaveProperty('$setOnInsert');
      expect(bulkOps[0]!.updateOne.update).not.toHaveProperty('$set');
    });

    it('should mark the list ready and stamp its refresh time after completion', async () => {
      const eligibleUsers = [{ _id: new Types.ObjectId(), bagsSavedInCycle: 60 }];

      cycleModel.findById.mockResolvedValue(cycle);
      loyaltyModel.aggregate.mockResolvedValue(eligibleUsers);
      eligibilityModel.bulkWrite.mockResolvedValue({});
      cycleModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

      await service.createEligibilitySnapshots(mockCycleId.toString());

      expect(cycleModel.updateOne).toHaveBeenCalledWith(
        { _id: mockCycleId, status: CycleStatus.BALLOT_OPEN },
        { $set: { snapshotReady: true, eligibilityRefreshedAt: expect.any(Date) } },
      );
    });

    it('should handle zero eligible users and still mark the list ready and refreshed', async () => {
      cycleModel.findById.mockResolvedValue(cycle);
      loyaltyModel.aggregate.mockResolvedValue([]); // no eligible users
      cycleModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

      const count = await service.createEligibilitySnapshots(mockCycleId.toString());

      expect(count).toBe(0);
      expect(eligibilityModel.bulkWrite).not.toHaveBeenCalled();
      expect(cycleModel.updateOne).toHaveBeenCalledWith(
        { _id: mockCycleId, status: CycleStatus.BALLOT_OPEN },
        { $set: { snapshotReady: true, eligibilityRefreshedAt: expect.any(Date) } },
      );
    });

    it('should count a row without bagCount as one bag, per user, against the season minimum', async () => {
      cycleModel.findById.mockResolvedValue(cycle);
      loyaltyModel.aggregate.mockResolvedValue([]);
      cycleModel.updateOne.mockResolvedValue({});

      await service.createEligibilitySnapshots(mockCycleId.toString());

      const pipeline = (loyaltyModel.aggregate.mock.calls[0] as unknown[][])[0] as Array<
        Record<string, unknown>
      >;
      const group = pipeline.find(stage => '$group' in stage) as {
        $group: { _id: string; bagsSavedInCycle: { $sum: { $ifNull: [string, number] } } };
      };
      expect(group.$group._id).toBe('$userId');
      expect(group.$group.bagsSavedInCycle.$sum).toEqual({
        $ifNull: ['$pointsHistory.bagCount', 1],
      });
      expect(pipeline).toContainEqual({ $match: { bagsSavedInCycle: { $gte: 50 } } });
    });

    it('should count bags from the season start up to now, not up to when voting opened', async () => {
      cycleModel.findById.mockResolvedValue(cycle);
      loyaltyModel.aggregate.mockResolvedValue([]);
      cycleModel.updateOne.mockResolvedValue({});
      const before = Date.now();

      await service.createEligibilitySnapshots(mockCycleId.toString());

      const window = countedWindow();
      expect(window.$gte).toEqual(cycle.cycleStartDate);
      expect(window.$lt.getTime()).toBeGreaterThanOrEqual(before);
      expect(window.$lt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('should stop counting at the season end once it is over', async () => {
      const ended = { ...cycle, cycleEndDate: new Date('2026-07-01') };
      cycleModel.findById.mockResolvedValue(ended);
      loyaltyModel.aggregate.mockResolvedValue([]);
      cycleModel.updateOne.mockResolvedValue({});

      await service.createEligibilitySnapshots(mockCycleId.toString());

      expect(countedWindow().$lt).toEqual(ended.cycleEndDate);
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.createEligibilitySnapshots(mockCycleId.toString())).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── retrySnapshot ───────────────────────────────────────────────────────────

  describe('retrySnapshot', () => {
    const adminId = mockAdminId.toString();

    it('should call createEligibilitySnapshots and write audit log', async () => {
      const ballotCycle = {
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
        snapshotReady: false,
        cycleStartDate: new Date('2026-01-01'),
        ballotOpensAt: new Date('2026-06-01'),
        minimumBags: 50,
      };

      // First findById: retrySnapshot's own guard
      // Second findById: createEligibilitySnapshots's guard
      cycleModel.findById.mockResolvedValueOnce(ballotCycle).mockResolvedValueOnce(ballotCycle);

      loyaltyModel.aggregate.mockResolvedValue([]);
      cycleModel.updateOne.mockResolvedValue({});
      auditLogModel.create.mockResolvedValue({});

      const count = await service.retrySnapshot(mockCycleId.toString(), adminId);

      expect(count).toBe(0);
      expect(auditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          action: VOTING_AUDIT_ACTIONS.RETRY_SNAPSHOT,
          fromStatus: CycleStatus.BALLOT_OPEN,
          toStatus: CycleStatus.BALLOT_OPEN,
        }),
      );
    });

    it('should throw BadRequestException if cycle is not BALLOT_OPEN', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
        snapshotReady: false,
      });

      await expect(service.retrySnapshot(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if snapshotReady is already true', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
        snapshotReady: true, // already done
      });

      await expect(service.retrySnapshot(mockCycleId.toString(), adminId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.retrySnapshot(mockCycleId.toString(), adminId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── getHistory ──────────────────────────────────────────────────────────────

  describe('getHistory', () => {
    it('should return completed and archived cycles sorted by createdAt desc', async () => {
      const historyCycles = [
        { _id: new Types.ObjectId(), name: 'Cycle B', status: CycleStatus.ARCHIVED },
        { _id: new Types.ObjectId(), name: 'Cycle A', status: CycleStatus.COMPLETED },
      ];

      const mockExec = jest.fn().mockResolvedValue(historyCycles);
      const mockLimit = jest.fn().mockReturnValue({ exec: mockExec });
      const mockSelect = jest.fn().mockReturnValue({ limit: mockLimit });
      const mockSort = jest.fn().mockReturnValue({ select: mockSelect });
      cycleModel.find.mockReturnValue({ sort: mockSort });

      const result = await service.getHistory();

      expect(result).toEqual(historyCycles);
    });

    it('should query only COMPLETED and ARCHIVED statuses', async () => {
      const mockExec = jest.fn().mockResolvedValue([]);
      const mockLimit = jest.fn().mockReturnValue({ exec: mockExec });
      const mockSelect = jest.fn().mockReturnValue({ limit: mockLimit });
      const mockSort = jest.fn().mockReturnValue({ select: mockSelect });
      cycleModel.find.mockReturnValue({ sort: mockSort });

      await service.getHistory();

      expect(cycleModel.find).toHaveBeenCalledWith({
        status: { $in: [CycleStatus.COMPLETED, CycleStatus.ARCHIVED] },
      });
    });

    it('should sort by createdAt descending', async () => {
      const mockExec = jest.fn().mockResolvedValue([]);
      const mockLimit = jest.fn().mockReturnValue({ exec: mockExec });
      const mockSelect = jest.fn().mockReturnValue({ limit: mockLimit });
      const mockSort = jest.fn().mockReturnValue({ select: mockSelect });
      cycleModel.find.mockReturnValue({ sort: mockSort });

      await service.getHistory();

      expect(mockSort).toHaveBeenCalledWith({ createdAt: -1 });
    });

    it('should select only specific fields (name, cycleStartDate, cycleEndDate, winner, status, cycleNumber)', async () => {
      const mockExec = jest.fn().mockResolvedValue([]);
      const mockLimit = jest.fn().mockReturnValue({ exec: mockExec });
      const mockSelect = jest.fn().mockReturnValue({ limit: mockLimit });
      const mockSort = jest.fn().mockReturnValue({ select: mockSelect });
      cycleModel.find.mockReturnValue({ sort: mockSort });

      await service.getHistory();

      expect(mockSelect).toHaveBeenCalledWith(
        'name cycleStartDate cycleEndDate winner status cycleNumber',
      );
    });
  });

  // ── getCycleStats ───────────────────────────────────────────────────────────

  describe('getCycleStats', () => {
    it('should return results with participationRate', async () => {
      const cycle = {
        _id: mockCycleId,
        prizes: [
          { _id: mockPrizeId1, name: 'Phone' },
          { _id: mockPrizeId2, name: 'Scooter' },
        ],
      };
      cycleModel.findById.mockResolvedValue(cycle);
      voteModel.aggregate.mockResolvedValue([
        { _id: mockPrizeId1, votes: 6 },
        { _id: mockPrizeId2, votes: 4 },
      ]);
      eligibilityModel.countDocuments.mockResolvedValue(20);

      const result = await service.getCycleStats(mockCycleId.toString());

      expect(result.results).toHaveLength(2);
      // One person, one vote: each prize's weighted count is its voter count.
      expect(result.results.map(r => [r.voterCount, r.totalWeightedVotes])).toEqual([
        [6, 6],
        [4, 4],
      ]);
      expect(result.totalVoters).toBe(10); // 6 + 4
      expect(result.totalEligible).toBe(20);
      // participationRate = 10 / 20 = 0.5
      expect(result.participationRate).toBeCloseTo(0.5);
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.getCycleStats(mockCycleId.toString())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should return participationRate = 0 when there are zero eligible users', async () => {
      const cycle = { _id: mockCycleId, prizes: [] };
      cycleModel.findById.mockResolvedValue(cycle);
      voteModel.aggregate.mockResolvedValue([]);
      eligibilityModel.countDocuments.mockResolvedValue(0);

      const result = await service.getCycleStats(mockCycleId.toString());

      expect(result.totalVoters).toBe(0);
      expect(result.totalEligible).toBe(0);
      expect(result.participationRate).toBe(0);
    });

    it('should handle zero votes with non-zero eligible (participationRate = 0)', async () => {
      const cycle = { _id: mockCycleId, prizes: [{ _id: mockPrizeId1, name: 'Phone' }] };
      cycleModel.findById.mockResolvedValue(cycle);
      voteModel.aggregate.mockResolvedValue([]); // no votes
      eligibilityModel.countDocuments.mockResolvedValue(50);

      const result = await service.getCycleStats(mockCycleId.toString());

      expect(result.totalVoters).toBe(0);
      expect(result.totalEligible).toBe(50);
      expect(result.participationRate).toBe(0);
    });
  });

  // ── castVote — MongoDB 11000 duplicate key error ────────────────────────────

  describe('castVote — duplicate key error (11000)', () => {
    const now = new Date();
    const openCycle = {
      _id: mockCycleId,
      status: CycleStatus.BALLOT_OPEN,
      isLive: true,
      minimumBags: 50,
      ballotOpensAt: new Date(now.getTime() - 3_600_000),
      ballotClosesAt: new Date(now.getTime() + 3_600_000),
      prizes: [{ _id: mockPrizeId1, name: 'Phone' }],
    };

    beforeEach(() => {
      cycleModel.findOne.mockResolvedValue(openCycle);
      seasonStandingsMock.bagsOf.mockResolvedValue(60);
      voteModel.exists.mockResolvedValue(null); // no existing vote at query time
    });

    it('should catch MongoDB 11000 error from voteModel.create and throw ConflictException(ALREADY_VOTED)', async () => {
      // Simulate race condition: MongoDB unique index violation
      const mongoError = Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
      voteModel.create.mockRejectedValue(mongoError);

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId1.toString() }),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId1.toString() }),
      ).rejects.toThrow(VOTING_ERROR_CODES.ALREADY_VOTED);
    });

    it('should re-throw non-11000 errors from voteModel.create', async () => {
      const dbError = Object.assign(new Error('Network timeout'), { code: 99999 });
      voteModel.create.mockRejectedValue(dbError);

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId1.toString() }),
      ).rejects.toThrow('Network timeout');
    });
  });

  // ── getActiveCycle — ACTIVE status path ────────────────────────────────────

  describe('getActiveCycle — ACTIVE status path', () => {
    const activeCycle = () => ({
      _id: mockCycleId,
      status: CycleStatus.ACTIVE,
      isLive: true,
      minimumBags: 50,
      cycleStartDate: new Date('2026-01-01'),
      cycleEndDate: new Date('2099-01-01'),
      prizes: [],
    });
    const leanAccount = (value: unknown) => ({ lean: jest.fn().mockResolvedValue(value) });

    beforeEach(() => {
      cycleModel.findOne.mockResolvedValue(activeCycle());
      voteModel.findOne.mockResolvedValue(null);
    });

    it('should read the live bag count from the season standings when cycle is ACTIVE', async () => {
      seasonStandingsMock.bagsOf.mockResolvedValue(35);
      loyaltyModel.findOne.mockReturnValue(leanAccount({ availablePoints: 500 }));

      const result = await service.getActiveCycle(mockUserId.toString());

      expect(seasonStandingsMock.bagsOf).toHaveBeenCalledWith(
        mockUserId.toString(),
        expect.objectContaining({ _id: mockCycleId }),
        expect.any(Date),
      );
      expect(result.eligibility?.userBagsInCycle).toBe(35);
      expect(result.eligibility?.requiredBags).toBe(50);
      expect(result.eligibility?.reason).toBe('BALLOT_NOT_OPEN');
    });

    it('should return pointsSnapshot from loyalty account availablePoints when ACTIVE', async () => {
      seasonStandingsMock.bagsOf.mockResolvedValue(10);
      loyaltyModel.findOne.mockReturnValue(leanAccount({ availablePoints: 750 }));

      const result = await service.getActiveCycle(mockUserId.toString());

      expect(loyaltyModel.findOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(mockUserId.toString()) },
        { availablePoints: 1 },
      );
      expect(result.eligibility?.pointsSnapshot).toBe(750);
    });

    it('should return userBagsInCycle=0 and pointsSnapshot=0 when no loyalty data exists', async () => {
      seasonStandingsMock.bagsOf.mockResolvedValue(0);
      loyaltyModel.findOne.mockReturnValue(leanAccount(null)); // no loyalty account

      const result = await service.getActiveCycle(mockUserId.toString());

      expect(result.eligibility?.userBagsInCycle).toBe(0);
      expect(result.eligibility?.pointsSnapshot).toBe(0);
    });

    it('should always set canVote=false and reason=BALLOT_NOT_OPEN when cycle is ACTIVE', async () => {
      seasonStandingsMock.bagsOf.mockResolvedValue(999);
      loyaltyModel.findOne.mockReturnValue(leanAccount({ availablePoints: 9999 }));

      const result = await service.getActiveCycle(mockUserId.toString());

      // Even with plenty of bags, cannot vote during ACTIVE (ballot not open)
      expect(result.eligibility?.canVote).toBe(false);
      expect(result.eligibility?.reason).toBe('BALLOT_NOT_OPEN');
    });
  });

  // ── Tally ordering ──────────────────────────────────────────────────────────

  describe('Tally ordering', () => {
    /**
     * One person, one vote: the database only counts votes per prize. The
     * order (most votes first, a tie in the order the prizes are listed) is
     * decided in the service, so these tests feed it unsorted counts.
     */

    const buildTallyContext = () => {
      const tallyingCycle = {
        _id: mockCycleId,
        status: CycleStatus.TALLYING,
        prizes: [
          { _id: mockPrizeId1, name: 'Phone' },
          { _id: mockPrizeId2, name: 'Scooter' },
          { _id: mockPrizeId3, name: 'Tablet' },
        ],
      };
      cycleModel.findById.mockResolvedValue(tallyingCycle);
      auditLogModel.create.mockResolvedValue({});
      cycleModel.findOneAndUpdate.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.COMPLETED,
      });
      return tallyingCycle;
    };

    const electedWinner = () => {
      const updateCall = cycleModel.findOneAndUpdate.mock.calls[0] as [
        unknown,
        { $set: Record<string, unknown> },
        unknown,
      ];
      return updateCall[1].$set['winner'] as {
        prizeId: Types.ObjectId;
        name: string;
        voterCount: number;
        totalWeightedVotes: number;
      };
    };

    it('should pick the prize with the most votes as winner', async () => {
      buildTallyContext();
      voteModel.aggregate.mockResolvedValue([
        { _id: mockPrizeId1, votes: 5 },
        { _id: mockPrizeId3, votes: 2 },
        { _id: mockPrizeId2, votes: 10 }, // winner
      ]);

      const result = await service.manualTally(mockCycleId.toString(), mockAdminId.toString());

      const winner = electedWinner();
      expect(winner.prizeId.toString()).toBe(mockPrizeId2.toString());
      expect(winner.name).toBe('Scooter');
      expect(winner.voterCount).toBe(10);
      expect(winner.totalWeightedVotes).toBe(10);
      expect(result.status).toBe(CycleStatus.COMPLETED);
    });

    it('should give a tie to the prize listed first', async () => {
      buildTallyContext();
      // Counted in the opposite order from the listing: the listing still decides.
      voteModel.aggregate.mockResolvedValue([
        { _id: mockPrizeId2, votes: 7 },
        { _id: mockPrizeId1, votes: 7 },
        { _id: mockPrizeId3, votes: 1 },
      ]);

      await service.manualTally(mockCycleId.toString(), mockAdminId.toString());

      expect(electedWinner().prizeId.toString()).toBe(mockPrizeId1.toString());
    });

    it('should elect the first listed prize when no prize has a vote', async () => {
      buildTallyContext();
      voteModel.aggregate.mockResolvedValue([]);

      await service.manualTally(mockCycleId.toString(), mockAdminId.toString());

      const winner = electedWinner();
      expect(winner.prizeId.toString()).toBe(mockPrizeId1.toString());
      expect(winner.voterCount).toBe(0);
    });

    it('should ask the database for a vote count per prize of this season only', async () => {
      buildTallyContext();
      voteModel.aggregate.mockResolvedValue([]);

      await service.manualTally(mockCycleId.toString(), mockAdminId.toString());

      expect(voteModel.aggregate).toHaveBeenCalledWith([
        { $match: { cycleId: mockCycleId } },
        { $group: { _id: '$prizeId', votes: { $sum: 1 } } },
      ]);
    });
  });
});
