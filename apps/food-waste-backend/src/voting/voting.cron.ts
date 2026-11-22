import { CycleStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';

import { VotingCycle, type VotingCycleDocument } from './schemas/voting-cycle.schema';
import { SeasonRolloverService } from './services/season-rollover.service';
import {
  ELIGIBILITY_REFRESH_MS,
  MAX_TALLY_ATTEMPTS,
  STUCK_TALLY_AFTER_MS,
} from './voting.constants';

/** Enough of an error for the admin; a stack or a huge driver message is cut. */
const MAX_TALLY_ERROR_LENGTH = 500;
import { VotingService } from './voting.service';

@Injectable()
export class VotingCron {
  private readonly logger = new Logger(VotingCron.name);

  constructor(
    @InjectModel(VotingCycle.name) private readonly cycleModel: Model<VotingCycleDocument>,
    private readonly votingService: VotingService,
    private readonly cronLock: CronLockService,
    private readonly rollover: SeasonRolloverService,
  ) {}

  /**
   * Locked: this transitions cycle state. Two replicas racing here can close
   * or expire the same cycle twice, double-firing the downstream events.
   */
  @Cron(CronSchedule.VOTING_COMMUNITY_GOAL)
  async checkCommunityGoal(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.VOTING_CYCLE_TRANSITION,
      CronLockTtl.QUICK,
      async () => {
        await this.runCommunityGoalCheck();
        await this.startNextSeason();
      },
    );
  }

  /**
   * Auto mode: once no season is live and the last one has closed, the next
   * half-year starts (`SeasonRolloverService`). After the goal check, so a
   * season it expires is followed in the same run; a season the ballot-close
   * cron completes is followed within one interval.
   */
  private async startNextSeason(): Promise<void> {
    try {
      const started = await this.rollover.startNextSeasonIfDue();
      if (started) {
        this.logger.log(`Auto mode started season ${started.name} (${started.cycleNumber})`);
      }
    } catch (error) {
      this.logger.error(
        `Auto mode check failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private async runCommunityGoalCheck(): Promise<void> {
    try {
      const activeCycle = await this.cycleModel.findOne({ status: CycleStatus.ACTIVE });
      if (!activeCycle) {
        return;
      }

      // Goal first. Progress counts only bags saved before the end date: live
      // ones by the order's completion time (incrementSeasonBagProgress), and
      // the activation seed by when their points were recorded. So a goal met
      // here was met in time, even when this check runs after the end date - a
      // sleeping instance, or the five-minute interval straddling it. Checking
      // the date first expired it. A bag whose event arrives after this has
      // expired the cycle is not counted: the cycle is no longer ACTIVE.
      if (activeCycle.seasonBagProgress >= activeCycle.seasonBagTarget) {
        const cycleId = (activeCycle._id as import('mongoose').Types.ObjectId).toString();
        const opened = await this.votingService.openBallot(cycleId);
        if (opened) {
          this.logger.log(`Ballot opened for cycle ${activeCycle.name}`);

          try {
            const count = await this.votingService.createEligibilitySnapshots(cycleId);
            this.logger.log(`Created ${count} eligibility snapshots for cycle ${activeCycle.name}`);
          } catch (snapshotError) {
            this.logger.error(
              `Snapshot creation failed for cycle ${cycleId}: ${snapshotError instanceof Error ? snapshotError.message : 'Unknown error'}`,
              snapshotError instanceof Error ? snapshotError.stack : undefined,
            );
          }
        }
        return;
      }

      if (new Date() >= activeCycle.cycleEndDate) {
        const expired = await this.votingService.expireCycle(
          (activeCycle._id as import('mongoose').Types.ObjectId).toString(),
        );
        if (expired) {
          this.logger.log(`Cycle ${activeCycle.name} expired - goal not met by end date`);
        }
      }
    } catch (error) {
      this.logger.error(
        `Community goal check failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @Cron(CronSchedule.VOTING_BALLOT_CLOSE)
  async checkBallotClose(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.VOTING_TALLY, CronLockTtl.QUICK, async () => {
      await this.runBallotCloseCheck();
    });
  }

  private async runBallotCloseCheck(): Promise<void> {
    try {
      const now = new Date();
      const openCycle = await this.cycleModel.findOne({
        status: CycleStatus.BALLOT_OPEN,
        ballotClosesAt: { $lte: now },
      });

      if (openCycle) {
        const cycleId = (openCycle._id as import('mongoose').Types.ObjectId).toString();
        const completed = await this.votingService.closeBallotAndTally(cycleId);
        if (completed) {
          this.logger.log(`Ballot closed and tally completed for cycle ${openCycle.name}`);
        }
      }
    } catch (error) {
      this.logger.error(
        `Ballot close check failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }

    await this.finishStuckTally();
  }

  /**
   * The catch-up for a tally that died after the ballot closed. The season
   * closes only once its standings are frozen, so a failure leaves it in
   * TALLYING (its freeze resumable); only this, or an admin's manual tally,
   * moves it on.
   *
   * Stuck means the current attempt started STUCK_TALLY_AFTER_MS ago
   * (`tallyStartedAt`, which no admin edit moves; `updatedAt` for a season
   * that went into TALLYING before the field existed) and no freeze has
   * written for as long, so a tally still running is never doubled; if one
   * races anyway, the freeze's lease lets one of them close.
   *
   * At most MAX_TALLY_ATTEMPTS attempts: each is counted and stamped on the
   * season in the same write that claims it, and a failure stores its error
   * (`tallyLastError`) for the admin. After the last one the cron leaves the
   * season to the admin's manual tally, and says so in the log.
   */
  private async finishStuckTally(): Promise<void> {
    const cutoff = new Date(Date.now() - STUCK_TALLY_AFTER_MS);
    let stuck: VotingCycleDocument | null = null;
    try {
      stuck = await this.cycleModel.findOneAndUpdate(
        {
          status: CycleStatus.TALLYING,
          $and: [
            {
              $or: [
                { tallyStartedAt: { $lte: cutoff } },
                { tallyStartedAt: null, updatedAt: { $lte: cutoff } },
              ],
            },
            { $or: [{ tallyAttempts: null }, { tallyAttempts: { $lt: MAX_TALLY_ATTEMPTS } }] },
            {
              $or: [
                { 'standingsFreeze.heartbeatAt': null },
                { 'standingsFreeze.heartbeatAt': { $lte: cutoff } },
              ],
            },
          ],
        },
        { $inc: { tallyAttempts: 1 }, $set: { tallyStartedAt: new Date() } },
        { new: true, timestamps: false },
      );
      if (!stuck) {
        return;
      }

      const cycleId = (stuck._id as import('mongoose').Types.ObjectId).toString();
      this.logger.warn(
        `Finishing the tally left in TALLYING for cycle ${stuck.name} (attempt ${stuck.tallyAttempts ?? 1} of ${MAX_TALLY_ATTEMPTS})`,
      );
      const completed = await this.votingService.resumeTally(cycleId);
      if (completed) {
        this.logger.log(`Stuck tally completed for cycle ${stuck.name}`);
      } else if (await this.stillTallying(stuck)) {
        // Null without a throw: the close found the freeze held, lost it, or
        // no longer matched. The attempt is spent all the same (L12).
        const message =
          'The tally closed nothing: another run held the season, or the season changed during the close.';
        this.logger.warn(`Stuck tally of cycle ${stuck.name}: ${message}`);
        await this.recordTallyFailure(stuck, message);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Stuck tally check failed: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );
      if (stuck) {
        await this.recordTallyFailure(stuck, message);
      }
    }
  }

  /** Is the season still waiting for its tally (not closed by another writer meanwhile)? */
  private async stillTallying(stuck: VotingCycleDocument): Promise<boolean> {
    const tallying = await this.cycleModel.exists({
      _id: stuck._id,
      status: CycleStatus.TALLYING,
    });
    return tallying !== null;
  }

  /** Stores why the attempt failed; past the last attempt, says the cron stops. */
  private async recordTallyFailure(stuck: VotingCycleDocument, message: string): Promise<void> {
    try {
      await this.cycleModel.updateOne(
        { _id: stuck._id },
        { $set: { tallyLastError: message.slice(0, MAX_TALLY_ERROR_LENGTH) } },
        { timestamps: false },
      );
    } catch (error) {
      this.logger.error(
        `Could not record the tally failure of cycle ${stuck.name}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
    if ((stuck.tallyAttempts ?? 0) >= MAX_TALLY_ATTEMPTS) {
      this.logger.error(
        `Tally of cycle ${stuck.name} failed ${MAX_TALLY_ATTEMPTS} times; the cron stops retrying it. An admin's manual tally finishes it.`,
      );
    }
  }

  @Cron(CronSchedule.VOTING_SNAPSHOT_RETRY)
  async retryFailedSnapshots(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.VOTING_CLEANUP, CronLockTtl.QUICK, async () => {
      await this.runFailedSnapshotRetry();
    });
  }

  private async runFailedSnapshotRetry(): Promise<void> {
    try {
      // A list never written, or one older than the refresh interval: voting
      // stays open until the season ends, and players who reach the minimum
      // meanwhile join the count.
      const staleBefore = new Date(Date.now() - ELIGIBILITY_REFRESH_MS);
      const cycle = await this.cycleModel.findOne({
        status: CycleStatus.BALLOT_OPEN,
        $or: [
          { snapshotReady: false },
          { eligibilityRefreshedAt: null },
          { eligibilityRefreshedAt: { $lte: staleBefore } },
        ],
      });

      if (!cycle) {
        return;
      }

      const cycleId = (cycle._id as import('mongoose').Types.ObjectId).toString();
      if (!cycle.snapshotReady) {
        this.logger.warn(`Retrying snapshot creation for cycle ${cycle.name}`);
      }

      try {
        const count = await this.votingService.createEligibilitySnapshots(cycleId);
        this.logger.log(`Snapshot retry succeeded: ${count} users for cycle ${cycle.name}`);
      } catch (error) {
        this.logger.error(
          `Snapshot retry failed for cycle ${cycleId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    } catch (error) {
      this.logger.error(
        `Snapshot retry check failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
