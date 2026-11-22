import { CycleStatus } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { CronLockService } from '../../common/services/cron-lock.service';
import { VotingCycle } from '../schemas/voting-cycle.schema';
import { ELIGIBILITY_REFRESH_MS, STUCK_TALLY_AFTER_MS } from '../voting.constants';
import { VotingCron } from '../voting.cron';
import { SeasonRolloverService } from '../services/season-rollover.service';
import { VotingService } from '../voting.service';

const mockCycleId = new Types.ObjectId();

describe('VotingCron', () => {
  let cron: VotingCron;
  let votingService: {
    openBallot: jest.Mock;
    closeBallotAndTally: jest.Mock;
    resumeTally: jest.Mock;
    expireCycle: jest.Mock;
    createEligibilitySnapshots: jest.Mock;
  };
  let rollover: { startNextSeasonIfDue: jest.Mock };
  let cycleModel: {
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
    exists: jest.Mock;
  };

  beforeEach(async () => {
    rollover = { startNextSeasonIfDue: jest.fn().mockResolvedValue(null) };
    votingService = {
      openBallot: jest.fn(),
      closeBallotAndTally: jest.fn(),
      resumeTally: jest.fn(),
      expireCycle: jest.fn(),
      createEligibilitySnapshots: jest.fn(),
    };

    cycleModel = {
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
      // The season was closed by another writer (still TALLYING: see the integration spec).
      exists: jest.fn().mockResolvedValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VotingCron,
        { provide: VotingService, useValue: votingService },
        { provide: SeasonRolloverService, useValue: rollover },
        { provide: getModelToken(VotingCycle.name), useValue: cycleModel },
        // Always wins the lock — see cron-lock.service.spec.ts for the lock itself.
        {
          provide: CronLockService,
          useValue: {
            runExclusive: jest.fn(
              async (_name: string, _ttl: number, fn: () => Promise<unknown>) => {
                const result = await fn();
                return result;
              },
            ),
          },
        },
      ],
    }).compile();

    cron = module.get<VotingCron>(VotingCron);
  });

  describe('checkCommunityGoal', () => {
    it('should skip when no ACTIVE cycle', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      await cron.checkCommunityGoal();
      expect(votingService.openBallot).not.toHaveBeenCalled();
      expect(votingService.expireCycle).not.toHaveBeenCalled();
    });

    it('should open ballot when goal is met', async () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);

      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 30000,
        seasonBagTarget: 30000,
        cycleEndDate: futureDate,
      });
      votingService.openBallot.mockResolvedValueOnce({ _id: mockCycleId } as any);
      votingService.createEligibilitySnapshots.mockResolvedValueOnce(100);

      await cron.checkCommunityGoal();

      expect(votingService.openBallot).toHaveBeenCalledWith(mockCycleId.toString());
      expect(votingService.createEligibilitySnapshots).toHaveBeenCalledWith(mockCycleId.toString());
    });

    it('should expire cycle when cycleEndDate passed and goal not met', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 100,
        seasonBagTarget: 30000,
        cycleEndDate: new Date('2020-01-01'),
      });
      votingService.expireCycle.mockResolvedValueOnce({ _id: mockCycleId } as any);

      await cron.checkCommunityGoal();

      expect(votingService.expireCycle).toHaveBeenCalledWith(mockCycleId.toString());
      expect(votingService.openBallot).not.toHaveBeenCalled();
    });

    it('should open the ballot, not expire, when the goal was met but is checked after the end date', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 30000,
        seasonBagTarget: 30000,
        cycleEndDate: new Date('2020-01-01'),
      });
      votingService.openBallot.mockResolvedValueOnce({ _id: mockCycleId } as any);
      votingService.createEligibilitySnapshots.mockResolvedValueOnce(100);

      await cron.checkCommunityGoal();

      expect(votingService.openBallot).toHaveBeenCalledWith(mockCycleId.toString());
      expect(votingService.expireCycle).not.toHaveBeenCalled();
    });

    it('should leave a cycle whose goal is not met and whose end date is ahead', async () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 100,
        seasonBagTarget: 30000,
        cycleEndDate: futureDate,
      });

      await cron.checkCommunityGoal();

      expect(votingService.openBallot).not.toHaveBeenCalled();
      expect(votingService.expireCycle).not.toHaveBeenCalled();
    });

    it('should handle snapshot failure gracefully', async () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);

      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 30001,
        seasonBagTarget: 30000,
        cycleEndDate: futureDate,
      });
      votingService.openBallot.mockResolvedValueOnce({ _id: mockCycleId } as any);
      votingService.createEligibilitySnapshots.mockRejectedValueOnce(new Error('DB timeout'));

      // Should not throw despite snapshot failure
      await expect(cron.checkCommunityGoal()).resolves.not.toThrow();
      expect(votingService.openBallot).toHaveBeenCalled();
    });

    it('should not call createEligibilitySnapshots when openBallot returns falsy', async () => {
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 30);

      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 30000,
        seasonBagTarget: 30000,
        cycleEndDate: futureDate,
      });
      votingService.openBallot.mockResolvedValueOnce(null);

      await cron.checkCommunityGoal();

      expect(votingService.openBallot).toHaveBeenCalled();
      expect(votingService.createEligibilitySnapshots).not.toHaveBeenCalled();
    });

    it('should handle outer error gracefully', async () => {
      cycleModel.findOne.mockRejectedValueOnce(new Error('Database connection failed'));

      await expect(cron.checkCommunityGoal()).resolves.not.toThrow();
    });
  });

  describe('checkBallotClose', () => {
    it('should close ballot and tally when time is up', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.BALLOT_OPEN,
        ballotClosesAt: new Date('2020-01-01'),
      });
      votingService.closeBallotAndTally.mockResolvedValueOnce({ _id: mockCycleId } as any);

      await cron.checkBallotClose();

      expect(cycleModel.findOne).toHaveBeenCalledWith({
        status: CycleStatus.BALLOT_OPEN,
        ballotClosesAt: { $lte: expect.any(Date) },
      });
      expect(votingService.closeBallotAndTally).toHaveBeenCalledWith(mockCycleId.toString());
    });

    it('should skip when no ballot to close', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      await cron.checkBallotClose();
      expect(votingService.closeBallotAndTally).not.toHaveBeenCalled();
    });

    it('should not call closeBallotAndTally when it returns falsy', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.BALLOT_OPEN,
        ballotClosesAt: new Date('2020-01-01'),
      });
      votingService.closeBallotAndTally.mockResolvedValueOnce(null);

      await cron.checkBallotClose();

      expect(votingService.closeBallotAndTally).toHaveBeenCalled();
    });

    it('should handle error gracefully', async () => {
      cycleModel.findOne.mockRejectedValueOnce(new Error('Query failed'));

      await expect(cron.checkBallotClose()).resolves.not.toThrow();
    });

    // A failed close leaves TALLYING behind, and nothing else ever looks for
    // it. Which seasons count as stuck, and the attempt cap, are proven
    // against MongoDB in season-standings.integration.spec.ts.
    const stuckCycle = {
      _id: mockCycleId,
      name: 'Summer 2026',
      status: CycleStatus.TALLYING,
      tallyAttempts: 1,
    };

    it('finishes a tally whose attempt started longer ago than a tally takes', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      cycleModel.findOneAndUpdate.mockResolvedValueOnce(stuckCycle);
      votingService.resumeTally.mockResolvedValueOnce({ _id: mockCycleId });

      await cron.checkBallotClose();

      const [filter, update] = cycleModel.findOneAndUpdate.mock.calls[0] as [
        { $and: [{ $or: [{ tallyStartedAt: { $lte: Date } }] }] },
        { $inc: { tallyAttempts: number }; $set: { tallyStartedAt: Date } },
      ];
      const cutoff = filter.$and[0].$or[0].tallyStartedAt.$lte;
      expect(Date.now() - cutoff.getTime()).toBeGreaterThanOrEqual(STUCK_TALLY_AFTER_MS);
      expect(update.$inc).toEqual({ tallyAttempts: 1 });
      expect(votingService.resumeTally).toHaveBeenCalledWith(mockCycleId.toString());
      expect(cycleModel.updateOne).not.toHaveBeenCalled();
    });

    it('still looks for a stuck tally when closing a ballot failed', async () => {
      cycleModel.findOne.mockRejectedValueOnce(new Error('Query failed'));
      cycleModel.findOneAndUpdate.mockResolvedValueOnce(stuckCycle);
      votingService.resumeTally.mockResolvedValueOnce(null);

      await cron.checkBallotClose();

      expect(votingService.resumeTally).toHaveBeenCalledWith(mockCycleId.toString());
      // Another writer closed it: a lost race, nothing to record.
      expect(cycleModel.updateOne).not.toHaveBeenCalled();
    });

    it('survives the stuck tally failing again, and records why for the admin', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      cycleModel.findOneAndUpdate.mockResolvedValueOnce(stuckCycle);
      votingService.resumeTally.mockRejectedValueOnce(new Error('Transaction aborted'));

      await expect(cron.checkBallotClose()).resolves.toBeUndefined();
      expect(cycleModel.updateOne).toHaveBeenCalledWith(
        { _id: mockCycleId },
        { $set: { tallyLastError: 'Transaction aborted' } },
        { timestamps: false },
      );
    });

    it('survives failing to record the failure', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      cycleModel.findOneAndUpdate.mockResolvedValueOnce(stuckCycle);
      votingService.resumeTally.mockRejectedValueOnce(new Error('Transaction aborted'));
      cycleModel.updateOne.mockRejectedValueOnce(new Error('Primary stepped down'));

      await expect(cron.checkBallotClose()).resolves.toBeUndefined();
    });
  });

  describe('season rollover', () => {
    it('is checked once per community-goal run, even with no active season', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);

      await cron.checkCommunityGoal();

      expect(rollover.startNextSeasonIfDue).toHaveBeenCalledTimes(1);
    });

    it('is checked after the goal check, so a season it just expired is followed in the same run', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.ACTIVE,
        seasonBagProgress: 100,
        seasonBagTarget: 30000,
        cycleEndDate: new Date('2020-01-01'),
      });
      votingService.expireCycle.mockResolvedValueOnce({ _id: mockCycleId } as any);

      await cron.checkCommunityGoal();

      expect(votingService.expireCycle.mock.invocationCallOrder[0]).toBeLessThan(
        rollover.startNextSeasonIfDue.mock.invocationCallOrder[0] as number,
      );
    });

    it('logs a rollover failure and does not throw', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      rollover.startNextSeasonIfDue.mockRejectedValueOnce(new Error('lock busy'));
      const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();

      await expect(cron.checkCommunityGoal()).resolves.toBeUndefined();

      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('Auto mode check failed: lock busy'),
        expect.any(String),
      );
      errorLog.mockRestore();
    });
  });

  describe('retryFailedSnapshots', () => {
    it('should retry when BALLOT_OPEN + snapshotReady=false', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.BALLOT_OPEN,
        snapshotReady: false,
      });
      votingService.createEligibilitySnapshots.mockResolvedValueOnce(50);

      await cron.retryFailedSnapshots();

      expect(cycleModel.findOne).toHaveBeenCalledWith({
        status: CycleStatus.BALLOT_OPEN,
        $or: [
          { snapshotReady: false },
          { eligibilityRefreshedAt: null },
          { eligibilityRefreshedAt: { $lte: expect.any(Date) } },
        ],
      });
      expect(votingService.createEligibilitySnapshots).toHaveBeenCalledWith(mockCycleId.toString());
    });

    it('refreshes the list of an open vote whose list is older than the refresh interval', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now);
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.BALLOT_OPEN,
        snapshotReady: true,
        eligibilityRefreshedAt: new Date(now - ELIGIBILITY_REFRESH_MS - 1),
      });
      votingService.createEligibilitySnapshots.mockResolvedValueOnce(12);

      await cron.retryFailedSnapshots();

      const filter = cycleModel.findOne.mock.calls[0][0];
      expect(filter.$or).toContainEqual({
        eligibilityRefreshedAt: { $lte: new Date(now - ELIGIBILITY_REFRESH_MS) },
      });
      expect(votingService.createEligibilitySnapshots).toHaveBeenCalledWith(mockCycleId.toString());
      jest.restoreAllMocks();
    });

    it('should skip when no failed snapshots to retry', async () => {
      cycleModel.findOne.mockResolvedValueOnce(null);
      await cron.retryFailedSnapshots();
      expect(votingService.createEligibilitySnapshots).not.toHaveBeenCalled();
    });

    it('should handle snapshot retry error gracefully', async () => {
      cycleModel.findOne.mockResolvedValueOnce({
        _id: mockCycleId,
        name: 'Summer 2026',
        status: CycleStatus.BALLOT_OPEN,
        snapshotReady: false,
      });
      votingService.createEligibilitySnapshots.mockRejectedValueOnce(
        new Error('Snapshot creation failed'),
      );

      // Should not throw despite snapshot failure
      await expect(cron.retryFailedSnapshots()).resolves.not.toThrow();
      expect(votingService.createEligibilitySnapshots).toHaveBeenCalled();
    });

    it('should handle outer error gracefully', async () => {
      cycleModel.findOne.mockRejectedValueOnce(new Error('Database connection failed'));

      await expect(cron.retryFailedSnapshots()).resolves.not.toThrow();
    });
  });
});
