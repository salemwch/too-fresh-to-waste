import {
  CycleStatus,
  halfYearContaining,
  halfYearStartingAtOrAfter,
  type HalfYear,
} from '@foodwaste/shared';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { appError } from '../../common/errors';
import { isOwnPublicStorageUrl } from '../../common/utils/own-public-storage-url';
import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { Counter, type CounterDocument } from '../schemas/counter.schema';
import { VotingAuditLog, type VotingAuditLogDocument } from '../schemas/voting-audit-log.schema';
import {
  VotingCycle,
  type PrizeOption,
  type VotingCycleDocument,
} from '../schemas/voting-cycle.schema';
import { CLOSED_SEASON_STATUSES } from '../utils/claimable-season.util';
import { withSeasonDatesLock } from '../utils/season-dates-lock.util';
import { overlapsAnotherSeason } from '../utils/season-overlap.util';
import { seasonBagsSoFar } from '../utils/season-seed.util';
import { writeVotingAudit } from '../utils/voting-audit.util';
import { VOTING_AUDIT_ACTIONS, VOTING_COUNTER_ID } from '../voting.constants';

/**
 * The prize fields an admin sets; the copy gets its own ids. Its picture goes along
 * only when it is a public object of our own storage, the one kind a season
 * accepts today (`isOwnPublicStorageUrl`): a legacy link from another site
 * (Cloudinary) is left behind, and the prize shows its fallback until the
 * admin uploads one.
 */
const copyPrize = (prize: PrizeOption): Omit<PrizeOption, '_id'> => ({
  name: prize.name,
  description: prize.description,
  category: prize.category,
  value: prize.value,
  ...(isOwnPublicStorageUrl(prize.imageUrl) ? { imageUrl: prize.imageUrl } : {}),
  ...(prize.nameI18n ? { nameI18n: { ...prize.nameI18n } } : {}),
  ...(prize.descriptionI18n ? { descriptionI18n: { ...prize.descriptionI18n } } : {}),
});

/**
 * Auto mode (owner, 2026-11-18): when a season ends, the next half-year
 * season starts by itself, a copy of the one that ended (name, prizes,
 * discount, recipient count, minimum bags, target, auto mode). Off on the
 * season that ended, nothing starts until the admin starts one.
 *
 * Run by the community-goal cron after its own transition, under its lock,
 * so it also catches up after a crash between a close and this. Idempotent
 * without a marker: it starts a season only while none is live and the
 * latest season that is not a draft has closed; the season it starts is
 * then the latest. Two replicas at once: the season-dates lock, then the
 * unique `isLive` index, let one through.
 */
@Injectable()
export class SeasonRolloverService {
  private readonly logger = new Logger(SeasonRolloverService.name);

  constructor(
    @InjectModel(VotingCycle.name) private readonly cycleModel: Model<VotingCycleDocument>,
    @InjectModel(Counter.name) private readonly counterModel: Model<CounterDocument>,
    @InjectModel(VotingAuditLog.name)
    private readonly auditLogModel: Model<VotingAuditLogDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
  ) {}

  /** The season started, or null when none is due (or another writer started it). */
  async startNextSeasonIfDue(): Promise<VotingCycleDocument | null> {
    const ended = await this.dueAfter();
    if (ended === null || this.nextHalfYear(ended, new Date()) === null) {
      return null;
    }
    try {
      const started = await withSeasonDatesLock(
        this.cycleModel.db,
        async () => {
          const created = await this.startUnderLock();
          return created;
        },
        () => new ConflictException(appError('VOTING_CYCLE_CHANGED')),
      );
      return started;
    } catch (error) {
      if (error instanceof ConflictException) {
        // A create, a date edit or another replica holds the dates: next tick.
        return null;
      }
      throw error;
    }
  }

  /**
   * The season that just ended, when the next one is due: none is live and
   * the latest season that is not a draft has closed with auto mode on.
   * Drafts are passed over (owner, 2026-11-22: a draft stays a draft).
   */
  private async dueAfter(): Promise<VotingCycleDocument | null> {
    if (await this.cycleModel.exists({ isLive: true })) {
      return null;
    }
    const latest = await this.cycleModel
      .findOne({ status: { $ne: CycleStatus.DRAFT } })
      .sort({ cycleEndDate: -1, cycleNumber: -1 });
    if (
      latest === null ||
      !CLOSED_SEASON_STATUSES.includes(latest.status) ||
      latest.autoNextSeason === false
    ) {
      return null;
    }
    return latest;
  }

  /**
   * The half-year after the season that ended: the first one starting at or
   * after its end (a season stored before 2026-11-22 may end mid half-year,
   * owner: a gap is possible), and never one already over, so the current
   * one at the latest (a roll-over that runs late, or auto mode turned back
   * on weeks later, is dated from its half-year start). Null while that
   * half-year has not begun: a season live before its start would show a
   * progress that counts nothing yet, so it starts at its start.
   */
  private nextHalfYear(ended: VotingCycleDocument, now: Date): HalfYear | null {
    const after = halfYearStartingAtOrAfter(ended.cycleEndDate);
    const current = halfYearContaining(now);
    const next = after.start < current.start ? current : after;
    return next.start > now ? null : next;
  }

  private async startUnderLock(): Promise<VotingCycleDocument | null> {
    const ended = await this.dueAfter();
    if (ended === null) {
      return null;
    }
    const now = new Date();
    const halfYear = this.nextHalfYear(ended, now);
    if (halfYear === null) {
      return null;
    }
    if (
      await overlapsAnotherSeason(this.cycleModel, halfYear.start, halfYear.end, {
        ignoreDrafts: true,
      })
    ) {
      this.logger.warn(
        `Auto mode: the half-year from ${halfYear.start.toISOString()} already has a season; nothing started`,
      );
      return null;
    }

    // Counted before the write that makes it live: a failure starts nothing,
    // and the next check tries again.
    const seasonBagProgress = await seasonBagsSoFar(
      this.loyaltyModel,
      { cycleStartDate: halfYear.start, cycleEndDate: halfYear.end },
      now,
    );
    const counter = await this.counterModel.findOneAndUpdate(
      { _id: VOTING_COUNTER_ID },
      { $inc: { seq: 1 } },
      { upsert: true, new: true },
    );
    let started: VotingCycleDocument;
    try {
      started = await this.cycleModel.create({
        name: ended.name,
        cycleStartDate: halfYear.start,
        cycleEndDate: halfYear.end,
        seasonBagTarget: ended.seasonBagTarget,
        seasonBagProgress,
        minimumBags: ended.minimumBags,
        recipientCount: ended.recipientCount,
        discountPercent: ended.discountPercent,
        prizes: ended.prizes.map(copyPrize),
        autoNextSeason: true,
        cycleNumber: counter?.seq ?? ended.cycleNumber + 1,
        status: CycleStatus.ACTIVE,
        isLive: true,
        ...(ended.createdBy ? { createdBy: ended.createdBy } : {}),
      });
    } catch (error) {
      if ((error as { code?: unknown }).code === 11000) {
        // An admin activated a season in between: the unique isLive index.
        return null;
      }
      throw error;
    }

    await writeVotingAudit(this.auditLogModel, {
      cycleId: started._id as Types.ObjectId,
      action: VOTING_AUDIT_ACTIONS.AUTO_START,
      fromStatus: ended.status,
      toStatus: CycleStatus.ACTIVE,
    });
    this.logger.log(
      `Auto mode: season ${started.cycleNumber} started for ${halfYear.start.toISOString()} after season ${ended.cycleNumber}`,
    );
    return started;
  }
}
