import { CycleStatus, PrizeCategory } from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { useOwnStorageEnv } from '../../../test/helpers/own-storage';
import { prizeImageCleanupStub } from '../../../test/helpers/prize-image-cleanup-stub';
import { LoyaltyAccount } from '../../loyalty/schemas/loyalty-account.schema';
import { PrizeClaim } from '../../loyalty/schemas/prize-claim.schema';
import { Counter } from '../schemas/counter.schema';
import { Vote } from '../schemas/vote.schema';
import { VotingAuditLog } from '../schemas/voting-audit-log.schema';
import { VotingCycle } from '../schemas/voting-cycle.schema';
import { VotingEligibility } from '../schemas/voting-eligibility.schema';
import { SeasonStandingsService } from '../services/season-standings.service';
import { SeasonWinnerNotifier } from '../services/season-winner-notifier.service';
import { VotingService } from '../voting.service';

const mockCycleId = new Types.ObjectId();
const mockUserId = new Types.ObjectId();
const mockPrizeId = new Types.ObjectId();
// 1 Jan 2099 .. 1 Jul 2099 at Tunis midnight (UTC+1): always a future half-year.
const HALF_YEAR_START = '2098-12-31T23:00:00.000Z';
const HALF_YEAR_END = '2099-06-30T23:00:00.000Z';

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
  // The season-dates lock (proven against MongoDB in season-field-locks.integration.spec.ts).
  db: {
    collection: jest.fn().mockReturnValue({
      updateOne: jest.fn().mockResolvedValue({}),
      deleteOne: jest.fn().mockResolvedValue({}),
    }),
  },
});

describe('VotingService', () => {
  // The season write checks prize links against SUPABASE_URL (assertPrizeImageLinks).
  useOwnStorageEnv();

  let service: VotingService;
  let cycleModel: ReturnType<typeof createMockModel>;
  let voteModel: ReturnType<typeof createMockModel>;
  let eligibilityModel: ReturnType<typeof createMockModel>;
  let auditLogModel: ReturnType<typeof createMockModel>;
  let counterModel: ReturnType<typeof createMockModel>;
  let loyaltyModel: ReturnType<typeof createMockModel>;
  let prizeClaimModel: ReturnType<typeof createMockModel>;
  let seasonStandings: { closeSeason: jest.Mock; bagsOf: jest.Mock };

  beforeEach(async () => {
    cycleModel = createMockModel();
    voteModel = createMockModel();
    eligibilityModel = createMockModel();
    auditLogModel = createMockModel();
    counterModel = createMockModel();
    loyaltyModel = createMockModel();
    prizeClaimModel = createMockModel();
    seasonStandings = { closeSeason: jest.fn(), bagsOf: jest.fn().mockResolvedValue(0) };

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
        {
          provide: SeasonWinnerNotifier,
          useValue: { enqueue: jest.fn().mockResolvedValue(true) },
        },
        // Closing a season is not exercised here: see voting.service.extended.spec.ts
        // and season-standings.integration.spec.ts.
        { provide: SeasonStandingsService, useValue: seasonStandings },
      ],
    }).compile();

    service = module.get<VotingService>(VotingService);
  });

  // ── createCycle ───────────────────────────────────────────────────────────

  describe('createCycle', () => {
    it('should create a cycle with atomically assigned cycleNumber', async () => {
      // No other season shares its dates (the overlap rule is proven against
      // MongoDB in season-field-locks.integration.spec.ts).
      cycleModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      // A half-year at Tunis midnight, well ahead of the real clock.
      const start = new Date(HALF_YEAR_START);
      const end = new Date(HALF_YEAR_END);
      counterModel.findOneAndUpdate.mockResolvedValue({ seq: 42 });
      cycleModel.create.mockResolvedValue({
        _id: mockCycleId,
        name: 'Summer 2026',
        cycleNumber: 42,
        status: CycleStatus.DRAFT,
      });

      const result = await service.createCycle(
        {
          name: 'Summer 2026',
          cycleStartDate: start.toISOString(),
          cycleEndDate: end.toISOString(),
          seasonBagTarget: 30000,
          minimumBags: 50,
          recipientCount: 5,
          prizes: [
            {
              name: 'Phone',
              description: 'A phone',
              imageUrl:
                'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/img.webp',
              category: PrizeCategory.PHONE,
              value: '1000 DT',
            },
            {
              name: 'Scooter',
              description: 'A scooter',
              imageUrl:
                'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/img2.webp',
              category: PrizeCategory.ELECTRIC_SCOOTER,
              value: '2000 DT',
            },
          ],
        },
        mockUserId.toString(),
      );

      expect(counterModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'votingCycle' },
        { $inc: { seq: 1 } },
        { upsert: true, new: true },
      );
      expect(result.cycleNumber).toBe(42);
      expect(result.status).toBe(CycleStatus.DRAFT);
      // The season follows its successor automatically unless the admin says otherwise.
      expect(cycleModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ autoNextSeason: true, status: CycleStatus.DRAFT }),
      );
    });

    const seasonDto = (start: string, end: string) => ({
      name: 'Season',
      cycleStartDate: start,
      cycleEndDate: end,
      seasonBagTarget: 30000,
      recipientCount: 5,
      prizes: [],
    });

    it('should refuse dates that are not exactly one half-year at Tunis midnight', async () => {
      await expect(
        service.createCycle(
          seasonDto('2098-12-31T23:00:00.000Z', '2099-03-31T23:00:00.000Z'),
          mockUserId.toString(),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(cycleModel.create).not.toHaveBeenCalled();
    });

    it('should refuse a half-year that is already over', async () => {
      await expect(
        service.createCycle(
          seasonDto('2019-12-31T23:00:00.000Z', '2020-06-30T23:00:00.000Z'),
          mockUserId.toString(),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'VOTING_SEASON_STARTS_IN_PAST' }),
      });
      expect(cycleModel.create).not.toHaveBeenCalled();
    });

    it('should keep autoNextSeason=false when the admin sends it', async () => {
      cycleModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      counterModel.findOneAndUpdate.mockResolvedValue({ seq: 1 });
      cycleModel.create.mockResolvedValue({ _id: mockCycleId });

      await service.createCycle(
        { ...seasonDto(HALF_YEAR_START, HALF_YEAR_END), autoNextSeason: false },
        mockUserId.toString(),
      );

      expect(cycleModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ autoNextSeason: false }),
      );
    });
  });

  // ── activateCycle ─────────────────────────────────────────────────────────

  describe('activateCycle', () => {
    it('should transition DRAFT → ACTIVE and set isLive', async () => {
      const mockCycle = {
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
        isLive: true,
        // Future date: no bags saved in the season yet, nothing to count
        cycleStartDate: new Date('2027-01-01'),
      };
      cycleModel.findOneAndUpdate.mockResolvedValue(mockCycle);
      auditLogModel.create.mockResolvedValue({});

      const result = await service.activateCycle(mockCycleId.toString(), mockUserId.toString());

      expect(cycleModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(mockCycleId.toString()), status: CycleStatus.DRAFT },
        { $set: { status: CycleStatus.ACTIVE, isLive: true } },
        { new: true },
      );
      expect(auditLogModel.create).toHaveBeenCalled();
      expect(result.isLive).toBe(true);
    });

    it('should throw ConflictException when another live cycle exists', async () => {
      // findOneAndUpdate returns null (DRAFT filter failed)
      cycleModel.findOneAndUpdate.mockResolvedValue(null);
      // findById returns cycle that exists but is not DRAFT (i.e., ACTIVE)
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });

      await expect(
        service.activateCycle(mockCycleId.toString(), mockUserId.toString()),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findOneAndUpdate.mockResolvedValue(null);
      cycleModel.findById.mockResolvedValue(null);

      await expect(
        service.activateCycle(mockCycleId.toString(), mockUserId.toString()),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw ConflictException for concurrent conflict (DRAFT exists but update fails)', async () => {
      cycleModel.findOneAndUpdate.mockResolvedValue(null);
      // Cycle is DRAFT so the `exists.status !== CycleStatus.DRAFT` check passes,
      // landing on the ConflictException
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.DRAFT,
      });

      await expect(
        service.activateCycle(mockCycleId.toString(), mockUserId.toString()),
      ).rejects.toThrow(ConflictException);
    });
  });

  // ── castVote ──────────────────────────────────────────────────────────────

  describe('castVote', () => {
    const now = new Date();

    const buildOpenCycle = (
      overrides: Partial<{
        snapshotReady: boolean;
        ballotOpensAt: Date;
        ballotClosesAt: Date;
      }> = {},
    ) => ({
      _id: mockCycleId,
      status: CycleStatus.BALLOT_OPEN,
      isLive: true,
      snapshotReady: overrides.snapshotReady ?? true,
      minimumBags: 50,
      ballotOpensAt: overrides.ballotOpensAt ?? new Date(now.getTime() - 3_600_000), // 1hr ago
      ballotClosesAt: overrides.ballotClosesAt ?? new Date(now.getTime() + 3_600_000), // 1hr ahead
      prizes: [{ _id: mockPrizeId, name: 'Phone' }],
    });

    it('should cast a vote for a user with enough bags, without a points weight', async () => {
      cycleModel.findOne.mockResolvedValue(buildOpenCycle());
      seasonStandings.bagsOf.mockResolvedValue(60);
      voteModel.exists.mockResolvedValue(null);
      voteModel.create.mockResolvedValue({
        cycleId: mockCycleId,
        userId: mockUserId,
        prizeId: mockPrizeId,
      });

      await service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() });

      const created = voteModel.create.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(created).toMatchObject({ cycleId: mockCycleId, prizeId: mockPrizeId });
      expect(created).not.toHaveProperty('pointsSnapshot');
    });

    it('should add the voter to the eligible list when they vote before the hourly refresh', async () => {
      cycleModel.findOne.mockResolvedValue(buildOpenCycle());
      seasonStandings.bagsOf.mockResolvedValue(50);
      voteModel.exists.mockResolvedValue(null);
      voteModel.create.mockResolvedValue({});

      await service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() });

      expect(eligibilityModel.updateOne).toHaveBeenCalledWith(
        { cycleId: mockCycleId, userId: mockUserId },
        { $setOnInsert: expect.objectContaining({ bagsSavedInCycle: 50, pointsSnapshot: 0 }) },
        { upsert: true },
      );
    });

    it('should throw NotFoundException when ballot is not open (no live BALLOT_OPEN cycle)', async () => {
      cycleModel.findOne.mockResolvedValue(null);

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should not need a ready eligibility snapshot: the bags decide', async () => {
      cycleModel.findOne.mockResolvedValue({ ...buildOpenCycle(), snapshotReady: false });
      seasonStandings.bagsOf.mockResolvedValue(50);
      voteModel.exists.mockResolvedValue(null);
      voteModel.create.mockResolvedValue({});

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() }),
      ).resolves.toBeDefined();
    });

    it('should throw BadRequestException for invalid prizeId (not in cycle prizes)', async () => {
      cycleModel.findOne.mockResolvedValue(buildOpenCycle());

      const unknownPrizeId = new Types.ObjectId();
      await expect(
        service.castVote(mockUserId.toString(), { prizeId: unknownPrizeId.toString() }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw ForbiddenException when the user saved fewer bags than the season asks', async () => {
      cycleModel.findOne.mockResolvedValue(buildOpenCycle());
      seasonStandings.bagsOf.mockResolvedValue(49);

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() }),
      ).rejects.toThrow(ForbiddenException);
      expect(voteModel.create).not.toHaveBeenCalled();
      expect(eligibilityModel.updateOne).not.toHaveBeenCalled();
    });

    it('should count the bags of the season as of now', async () => {
      const cycle = buildOpenCycle();
      cycleModel.findOne.mockResolvedValue(cycle);
      seasonStandings.bagsOf.mockResolvedValue(0);

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() }),
      ).rejects.toThrow(ForbiddenException);

      expect(seasonStandings.bagsOf).toHaveBeenCalledWith(
        mockUserId.toString(),
        cycle,
        expect.any(Date),
      );
    });

    it('should throw ConflictException for duplicate vote and write nothing', async () => {
      cycleModel.findOne.mockResolvedValue(buildOpenCycle());
      seasonStandings.bagsOf.mockResolvedValue(60);
      voteModel.exists.mockResolvedValue({ _id: new Types.ObjectId() }); // existing vote

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() }),
      ).rejects.toThrow(ConflictException);
      expect(voteModel.create).not.toHaveBeenCalled();
      expect(eligibilityModel.updateOne).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException at exact ballotClosesAt (exclusive end boundary)', async () => {
      const closesAt = new Date(); // "now" — window is [past, now) so now >= closesAt fails
      cycleModel.findOne.mockResolvedValue(
        buildOpenCycle({
          ballotOpensAt: new Date(closesAt.getTime() - 172_800_000),
          ballotClosesAt: closesAt,
        }),
      );

      await expect(
        service.castVote(mockUserId.toString(), { prizeId: mockPrizeId.toString() }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── getResults ────────────────────────────────────────────────────────────

  describe('getResults', () => {
    it('should enforce vote-first-to-see during BALLOT_OPEN', async () => {
      cycleModel.findOne.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
        isLive: true,
        prizes: [{ _id: mockPrizeId, name: 'Phone' }],
      });
      voteModel.exists.mockResolvedValue(null); // user has not voted

      await expect(service.getResults(mockUserId.toString())).rejects.toThrow(ForbiddenException);
    });

    it('should return results to everyone after COMPLETED', async () => {
      cycleModel.findOne.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.COMPLETED,
        isLive: true,
        prizes: [{ _id: mockPrizeId, name: 'Phone' }],
      });
      voteModel.aggregate.mockResolvedValue([{ _id: mockPrizeId, votes: 5 }]);
      eligibilityModel.countDocuments.mockResolvedValue(10);

      const result = await service.getResults(mockUserId.toString());

      expect(result.results).toHaveLength(1);
      const firstResult = result.results[0];
      expect(firstResult?.name).toBe('Phone');
      // One person, one vote: the weighted count is the voter count.
      expect(firstResult?.voterCount).toBe(5);
      expect(firstResult?.totalWeightedVotes).toBe(5);
      expect(result.totalVoters).toBe(5);
      expect(result.totalEligible).toBe(10);
    });

    it('should throw NotFoundException when no live cycle', async () => {
      cycleModel.findOne.mockResolvedValue(null);

      await expect(service.getResults(mockUserId.toString())).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when cycle is still ACTIVE (results not available)', async () => {
      cycleModel.findOne.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
        isLive: true,
        prizes: [],
      });

      await expect(service.getResults(mockUserId.toString())).rejects.toThrow(NotFoundException);
    });
  });

  // ── updateCycle — field locking ───────────────────────────────────────────

  describe('updateCycle — field locking', () => {
    it('should allow all fields when cycle is DRAFT', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.DRAFT,
      });
      cycleModel.findOneAndUpdate.mockResolvedValue({
        _id: mockCycleId,
        minimumBags: 100,
      });

      const result = await service.updateCycle(mockCycleId.toString(), { minimumBags: 100 });
      expect(result.minimumBags).toBe(100);
      // Written only while the season is still in the status the locks were read from.
      expect(cycleModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: mockCycleId, status: CycleStatus.DRAFT },
        { $set: { minimumBags: 100 } },
        { new: true },
      );
    });

    it('should reject locked fields (minimumBags) in ACTIVE status', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });

      await expect(
        service.updateCycle(mockCycleId.toString(), { minimumBags: 100 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject locked field (prizes) in ACTIVE status', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });

      await expect(
        service.updateCycle(mockCycleId.toString(), {
          prizes: [
            {
              name: 'Updated Phone',
              description: 'desc',
              imageUrl:
                'https://tftwtest.supabase.co/storage/v1/object/public/uploads/prizes/img.webp',
              category: PrizeCategory.PHONE,
              value: '1000 DT',
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should allow non-locked fields (name) in ACTIVE status', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });
      cycleModel.findOneAndUpdate.mockResolvedValue({
        _id: mockCycleId,
        name: 'Updated Name',
      });

      const result = await service.updateCycle(mockCycleId.toString(), { name: 'Updated Name' });
      expect(result.name).toBe('Updated Name');
    });

    it('should throw NotFoundException when cycle does not exist', async () => {
      cycleModel.findById.mockResolvedValue(null);

      await expect(service.updateCycle(mockCycleId.toString(), { name: 'X' })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should reject cycleStartDate in ACTIVE status (locked after draft)', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });

      await expect(
        service.updateCycle(mockCycleId.toString(), { cycleStartDate: '2026-08-01T00:00:00Z' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject seasonBagTarget in ACTIVE status (locked after draft)', async () => {
      cycleModel.findById.mockResolvedValue({
        _id: mockCycleId,
        status: CycleStatus.ACTIVE,
      });

      await expect(
        service.updateCycle(mockCycleId.toString(), { seasonBagTarget: 9999 }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ── getActiveCycle ────────────────────────────────────────────────────────

  describe('getActiveCycle', () => {
    it('should return null cycle and eligibility when no live cycle exists', async () => {
      cycleModel.findOne.mockResolvedValue(null);

      const result = await service.getActiveCycle(mockUserId.toString());

      expect(result.cycle).toBeNull();
      expect(result.eligibility).toBeNull();
      expect(result.myVote).toBeNull();
    });

    describe('with a live season', () => {
      const liveCycle = (overrides: Record<string, unknown> = {}) => ({
        _id: mockCycleId,
        status: CycleStatus.BALLOT_OPEN,
        isLive: true,
        minimumBags: 50,
        cycleStartDate: new Date('2026-01-01'),
        cycleEndDate: new Date('2099-01-01'),
        ballotOpensAt: new Date(Date.now() - 3_600_000),
        ballotClosesAt: new Date(Date.now() + 3_600_000),
        prizes: [{ _id: mockPrizeId, name: 'Phone' }],
        ...overrides,
      });
      const leanAccount = (value: unknown) => ({ lean: jest.fn().mockResolvedValue(value) });

      beforeEach(() => {
        loyaltyModel.findOne.mockReturnValue(leanAccount({ availablePoints: 200 }));
        voteModel.findOne.mockResolvedValue(null);
      });

      it('should return canVote=true for a user with enough bags during BALLOT_OPEN', async () => {
        const cycle = liveCycle();
        cycleModel.findOne.mockResolvedValue(cycle);
        seasonStandings.bagsOf.mockResolvedValue(60);

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.cycle).toBe(cycle);
        expect(result.eligibility).toEqual({
          canVote: true,
          userBagsInCycle: 60,
          requiredBags: 50,
          pointsSnapshot: 200,
        });
      });

      it('should return canVote=false with ALREADY_VOTED reason when user already voted', async () => {
        cycleModel.findOne.mockResolvedValue(liveCycle());
        seasonStandings.bagsOf.mockResolvedValue(60);
        voteModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.eligibility?.canVote).toBe(false);
        expect(result.eligibility?.reason).toBe('ALREADY_VOTED');
      });

      it('should say ALREADY_VOTED before NOT_ENOUGH_BAGS', async () => {
        cycleModel.findOne.mockResolvedValue(liveCycle());
        seasonStandings.bagsOf.mockResolvedValue(1);
        voteModel.findOne.mockResolvedValue({ _id: new Types.ObjectId() });

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.eligibility?.reason).toBe('ALREADY_VOTED');
      });

      it('should say NOT_ENOUGH_BAGS when the user is under the bar once voting has begun', async () => {
        cycleModel.findOne.mockResolvedValue(liveCycle());
        seasonStandings.bagsOf.mockResolvedValue(49);

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.eligibility).toMatchObject({
          canVote: false,
          reason: 'NOT_ENOUGH_BAGS',
          userBagsInCycle: 49,
        });
      });

      it('should say BALLOT_NOT_OPEN, not NOT_ENOUGH_BAGS, while the season is still ACTIVE', async () => {
        cycleModel.findOne.mockResolvedValue(
          liveCycle({
            status: CycleStatus.ACTIVE,
            ballotOpensAt: undefined,
            ballotClosesAt: undefined,
          }),
        );
        seasonStandings.bagsOf.mockResolvedValue(3);

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.eligibility).toMatchObject({ canVote: false, reason: 'BALLOT_NOT_OPEN' });
      });

      it('should say BALLOT_NOT_OPEN once the ballot has closed', async () => {
        cycleModel.findOne.mockResolvedValue(
          liveCycle({ ballotClosesAt: new Date(Date.now() - 1_000) }),
        );
        seasonStandings.bagsOf.mockResolvedValue(60);

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.eligibility).toMatchObject({ canVote: false, reason: 'BALLOT_NOT_OPEN' });
      });

      it('should count bags only up to the season end once it is over', async () => {
        const end = new Date(Date.now() - 86_400_000);
        const cycle = liveCycle({ cycleEndDate: end });
        cycleModel.findOne.mockResolvedValue(cycle);
        seasonStandings.bagsOf.mockResolvedValue(60);

        await service.getActiveCycle(mockUserId.toString());

        expect(seasonStandings.bagsOf).toHaveBeenCalledWith(mockUserId.toString(), cycle, end);
      });

      it('should report zero points when the user has no loyalty account', async () => {
        cycleModel.findOne.mockResolvedValue(liveCycle());
        loyaltyModel.findOne.mockReturnValue(leanAccount(null));
        seasonStandings.bagsOf.mockResolvedValue(60);

        const result = await service.getActiveCycle(mockUserId.toString());

        expect(result.eligibility?.pointsSnapshot).toBe(0);
      });
    });
  });

  // ── incrementSeasonBagProgress ────────────────────────────────────────

  describe('incrementSeasonBagProgress', () => {
    const savedAt = new Date('2026-10-14T10:00:00Z');
    const inSeason = (at: Date) => ({
      status: CycleStatus.ACTIVE,
      cycleStartDate: { $lte: at },
      cycleEndDate: { $gt: at },
    });

    it('should $inc seasonBagProgress on the ACTIVE cycle whose season holds the save', async () => {
      cycleModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

      await service.incrementSeasonBagProgress(3, savedAt);

      expect(cycleModel.updateOne).toHaveBeenCalledWith(inSeason(savedAt), {
        $inc: { seasonBagProgress: 3 },
      });
    });

    it('should increment by exactly the provided bagCount', async () => {
      cycleModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

      await service.incrementSeasonBagProgress(10, savedAt);

      expect(cycleModel.updateOne).toHaveBeenCalledWith(inSeason(savedAt), {
        $inc: { seasonBagProgress: 10 },
      });
    });

    it('should judge an unreadable save time by the current time', async () => {
      cycleModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
      const before = Date.now();

      await service.incrementSeasonBagProgress(1, new Date('not a date'));

      const [filter] = cycleModel.updateOne.mock.calls[0] as [{ cycleEndDate: { $gt: Date } }];
      expect(filter.cycleEndDate.$gt.getTime()).toBeGreaterThanOrEqual(before);
    });
  });
});
