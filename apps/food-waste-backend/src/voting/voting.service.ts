import {
  CycleStatus,
  DEFAULT_SEASON_MINIMUM_BAGS,
  halfYearContaining,
  isHalfYearSeason,
  seasonFieldsLockedIn,
} from '@foodwaste/shared';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../loyalty/schemas/loyalty-account.schema';
import {
  PrizeClaim,
  type PrizeClaimDocument,
  PrizeSource,
  PrizeType,
} from '../loyalty/schemas/prize-claim.schema';
import {
  ORDER_COMPLETION_ROW_MATCH,
  type OrderEffectClaim,
} from '../loyalty/utils/order-points-row.util';

import { CastVoteDto } from './dto/cast-vote.dto';
import { CreateCycleDto } from './dto/create-cycle.dto';
import { UpdateCycleDto } from './dto/update-cycle.dto';
import { PrizeImageCleanupService } from './services/prize-image-cleanup.service';
import { SeasonStandingsService, winnerNoticeRanks } from './services/season-standings.service';
import { SeasonWinnerNotifier } from './services/season-winner-notifier.service';
import { grandPrizeBagBar } from './utils/season-bags.util';
import { withSeasonDatesLock } from './utils/season-dates-lock.util';
import { isUnchangedSeasonField } from './utils/season-field-unchanged.util';
import {
  assertPrizeImageLinks,
  droppedPrizeImages,
  prizeImageLinks,
} from './utils/prize-image-links.util';
import { overlapsAnotherSeason } from './utils/season-overlap.util';
import { seasonBagsSoFar } from './utils/season-seed.util';
import { writeVotingAudit } from './utils/voting-audit.util';
import { VOTING_COUNTER_ID, VOTING_ERROR_CODES, VOTING_AUDIT_ACTIONS } from './voting.constants';
import { Counter, type CounterDocument } from './schemas/counter.schema';
import { Vote, type VoteDocument } from './schemas/vote.schema';
import { VotingAuditLog, type VotingAuditLogDocument } from './schemas/voting-audit-log.schema';
import {
  DEFAULT_SEASON_BAG_TARGET,
  VotingCycle,
  type VotingCycleDocument,
} from './schemas/voting-cycle.schema';
import {
  VotingEligibility,
  type VotingEligibilityDocument,
} from './schemas/voting-eligibility.schema';

import { appError } from '../common/errors';
// ── Result / Stats payload types ─────────────────────────────────────────────

export interface PrizeTallyRow {
  prizeId: string;
  name: string;
  totalWeightedVotes: number;
  voterCount: number;
}

export interface ResultsPayload {
  results: PrizeTallyRow[];
  totalVoters: number;
  totalEligible: number;
}

export interface StatsPayload extends ResultsPayload {
  participationRate: number;
}

// ─────────────────────────────────────────────────────────────────────────────

@Injectable()
export class VotingService {
  private readonly logger = new Logger(VotingService.name);

  constructor(
    @InjectModel(VotingCycle.name)
    private readonly cycleModel: Model<VotingCycleDocument>,
    @InjectModel(Vote.name)
    private readonly voteModel: Model<VoteDocument>,
    @InjectModel(VotingEligibility.name)
    private readonly eligibilityModel: Model<VotingEligibilityDocument>,
    @InjectModel(VotingAuditLog.name)
    private readonly auditLogModel: Model<VotingAuditLogDocument>,
    @InjectModel(Counter.name)
    private readonly counterModel: Model<CounterDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    private readonly winnerNotifier: SeasonWinnerNotifier,
    private readonly seasonStandings: SeasonStandingsService,
    // Last, so the tests that build this class by position need no change.
    @InjectModel(PrizeClaim.name)
    private readonly prizeClaimModel: Model<PrizeClaimDocument>,
    private readonly prizeImages: PrizeImageCleanupService,
  ) {}

  // ── Audit helper ──────────────────────────────────────────────────────────

  private async writeAuditLog(
    cycleId: Types.ObjectId,
    action: string,
    fromStatus: string,
    toStatus: string,
    performedBy?: string,
  ): Promise<void> {
    await writeVotingAudit(this.auditLogModel, {
      cycleId,
      action,
      fromStatus,
      toStatus,
      performedBy,
    });
  }

  // ── Cycle CRUD ────────────────────────────────────────────────────────────

  async createCycle(dto: CreateCycleDto, adminId: string): Promise<VotingCycleDocument> {
    // Every picture of a new season is new: each must be ours.
    assertPrizeImageLinks(dto.prizes);
    // A new picture of ours must still be stored (swept, deleted: upload it again).
    await this.prizeImages.assertStillStored(dto.prizes);
    // The dates are checked against the other seasons and written under one lock (L10).
    const created = await this.underSeasonDatesLock(async () => {
      const inserted = await this.insertCycle(dto, adminId);
      return inserted;
    });
    return created;
  }

  private async insertCycle(dto: CreateCycleDto, adminId: string): Promise<VotingCycleDocument> {
    await this.assertSeasonDates(new Date(dto.cycleStartDate), new Date(dto.cycleEndDate), {
      startChanged: true,
    });

    const counter = await this.counterModel.findOneAndUpdate(
      { _id: VOTING_COUNTER_ID },
      { $inc: { seq: 1 } },
      { upsert: true, new: true },
    );

    const cycle = await this.cycleModel.create({
      name: dto.name,
      cycleStartDate: new Date(dto.cycleStartDate),
      cycleEndDate: new Date(dto.cycleEndDate),
      seasonBagTarget: dto.seasonBagTarget,
      minimumBags: dto.minimumBags ?? DEFAULT_SEASON_MINIMUM_BAGS,
      recipientCount: dto.recipientCount,
      // Left out, the schema default (10) applies.
      ...(dto.discountPercent !== undefined ? { discountPercent: dto.discountPercent } : {}),
      autoNextSeason: dto.autoNextSeason ?? true,
      prizes: dto.prizes,
      cycleNumber: counter?.seq ?? 1,
      status: CycleStatus.DRAFT,
      createdBy: new Types.ObjectId(adminId),
    });

    return cycle;
  }

  async updateCycle(cycleId: string, dto: UpdateCycleDto): Promise<VotingCycleDocument> {
    // Dates and the auto mode switch are written under the season-dates lock:
    // the roll-over reads both under it, so a switch turned off is either
    // seen by it or written after the next season started (L10).
    const { cycle, droppedImages } =
      dto.cycleStartDate === undefined &&
      dto.cycleEndDate === undefined &&
      dto.autoNextSeason === undefined
        ? await this.applyCycleUpdate(cycleId, dto)
        : // The season is read, its dates checked against the others and
          // written under one lock (L10), so neither a create nor another
          // edit lands between.
          await this.underSeasonDatesLock(async () => {
            const applied = await this.applyCycleUpdate(cycleId, dto);
            return applied;
          });
    // After the write, outside the lock: a picture the edit replaced or
    // removed goes once no season holds it (never throws).
    await this.prizeImages.releaseUnused(droppedImages);
    return cycle;
  }

  /** See `utils/season-dates-lock.util.ts`. */
  private async underSeasonDatesLock<T>(task: () => Promise<T>): Promise<T> {
    const result = await withSeasonDatesLock(
      this.cycleModel.db,
      task,
      () => new ConflictException(appError('VOTING_CYCLE_CHANGED')),
    );
    return result;
  }

  private async applyCycleUpdate(
    cycleId: string,
    sent: UpdateCycleDto,
  ): Promise<{ cycle: VotingCycleDocument; droppedImages: string[] }> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }

    // A locked field sent with the value it holds is not a change: it is
    // dropped from the update (isUnchangedSeasonField). Any other value is refused.
    const dto: UpdateCycleDto = { ...sent };
    for (const field of seasonFieldsLockedIn(cycle.status)) {
      if (dto[field] === undefined) {
        continue;
      }
      if (!isUnchangedSeasonField(field, dto[field], cycle[field])) {
        throw new BadRequestException(
          appError(VOTING_ERROR_CODES.FIELD_LOCKED_AFTER_ACTIVATION, undefined, { field }),
        );
      }
      delete dto[field];
    }

    // A picture the season already holds is accepted as sent back; a new or
    // changed one must be ours (assertPrizeImageLinks).
    if (dto.prizes !== undefined) {
      assertPrizeImageLinks(dto.prizes, cycle.prizes);
      await this.prizeImages.assertStillStored(dto.prizes, cycle.prizes);
    }

    if (dto.cycleStartDate !== undefined || dto.cycleEndDate !== undefined) {
      const start =
        dto.cycleStartDate !== undefined ? new Date(dto.cycleStartDate) : cycle.cycleStartDate;
      const end = dto.cycleEndDate !== undefined ? new Date(dto.cycleEndDate) : cycle.cycleEndDate;
      // A start sent again unchanged is not a new start (L11).
      const startChanged = start.getTime() !== cycle.cycleStartDate.getTime();
      // Dates sent back unchanged are not checked: a season stored before
      // the fixed calendar keeps its dates (owner, 2026-11-22).
      if (startChanged || end.getTime() !== cycle.cycleEndDate.getTime()) {
        await this.assertSeasonDates(start, end, {
          startChanged,
          except: cycle._id as Types.ObjectId,
        });
      }
    }

    if (dto.discountPercent !== undefined && dto.discountPercent !== cycle.discountPercent) {
      await this.ensureNoDiscountClaimed(cycle);
    }

    const updateFields: Record<string, unknown> = {};
    if (dto.name !== undefined) {
      updateFields['name'] = dto.name;
    }
    if (dto.cycleStartDate !== undefined) {
      updateFields['cycleStartDate'] = new Date(dto.cycleStartDate);
    }
    if (dto.cycleEndDate !== undefined) {
      updateFields['cycleEndDate'] = new Date(dto.cycleEndDate);
    }
    if (dto.seasonBagTarget !== undefined) {
      updateFields['seasonBagTarget'] = dto.seasonBagTarget;
    }
    if (dto.minimumBags !== undefined) {
      updateFields['minimumBags'] = dto.minimumBags;
    }
    if (dto.recipientCount !== undefined) {
      updateFields['recipientCount'] = dto.recipientCount;
    }
    if (dto.discountPercent !== undefined) {
      updateFields['discountPercent'] = dto.discountPercent;
    }
    if (dto.prizes !== undefined) {
      updateFields['prizes'] = dto.prizes;
    }
    if (dto.autoNextSeason !== undefined && dto.autoNextSeason !== cycle.autoNextSeason) {
      updateFields['autoNextSeason'] = dto.autoNextSeason;
    }
    // Only unchanged fields were sent: nothing to write, not even updatedAt.
    if (Object.keys(updateFields).length === 0) {
      return { cycle, droppedImages: [] };
    }

    // The locks above were checked against the status just read. Writing only
    // while the season is still in it keeps a status change that lands in
    // between (activation, ballot opening) from letting a now-locked field in.
    const updated = await this.cycleModel.findOneAndUpdate(
      { _id: cycle._id, status: cycle.status },
      { $set: updateFields },
      { new: true },
    );

    if (!updated) {
      const stillThere = await this.cycleModel.exists({ _id: cycle._id });
      if (!stillThere) {
        throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
      }
      throw new ConflictException(appError('VOTING_CYCLE_CHANGED'));
    }
    const droppedImages =
      dto.prizes !== undefined ? droppedPrizeImages(cycle.prizes, updated.prizes) : [];
    return { cycle: updated, droppedImages };
  }

  /**
   * Refuses season dates that end before they start, are not one half-year,
   * belong to a half-year already over, or overlap another season.
   *
   * A season ends after it starts: an end on or before the start is
   * `VOTING_SEASON_ENDS_BEFORE_START` (L9).
   *
   * A season is one fixed half-year (owner, 2026-11-18): from 00:00 Tunis on
   * 1 January or 1 July up to, not including, 00:00 Tunis on the next
   * half-year's first day (`isHalfYearSeason`); anything else is
   * `VOTING_SEASON_NOT_HALF_YEAR`. The old UTC-midnight days are gone.
   *
   * "The past" is a half-year already over: a start before the current
   * half-year's start is `VOTING_SEASON_STARTS_IN_PAST`. The current one is
   * accepted, dated from its start, so a season the admin starts late counts
   * the bags saved since the half-year began (owner's reading, 2026-11-18).
   * The login and purchase caps run from one season's start to the next;
   * the overlap check keeps a back-dated season from counting days twice.
   * Only a start the request changes is judged for the past.
   *
   * Overlap: `overlapsAnotherSeason`, drafts included (the planned order).
   */
  private async assertSeasonDates(
    start: Date,
    end: Date,
    opts: { startChanged: boolean; except?: Types.ObjectId },
  ): Promise<void> {
    if (end <= start) {
      throw new BadRequestException(appError('VOTING_SEASON_ENDS_BEFORE_START'));
    }
    if (!isHalfYearSeason(start, end)) {
      throw new BadRequestException(appError('VOTING_SEASON_NOT_HALF_YEAR'));
    }
    if (opts.startChanged && start < halfYearContaining(new Date()).start) {
      throw new BadRequestException(appError('VOTING_SEASON_STARTS_IN_PAST'));
    }
    if (
      await overlapsAnotherSeason(this.cycleModel, start, end, {
        ...(opts.except ? { except: opts.except } : {}),
      })
    ) {
      throw new BadRequestException(appError('VOTING_SEASON_OVERLAPS'));
    }
  }

  /**
   * Refuses a change of the season's discount once someone has claimed it.
   *
   * The claim stores its own percent (`PrizeClaim.discountPercent`), so a
   * claimed voucher keeps its value whatever happens here; this keeps the
   * season from then telling everyone else a different percent than the
   * vouchers already handed out. Status plays no part: before any claim, an
   * admin may still correct the percent of a season that has closed.
   *
   * Discount claims are keyed by the season's `cycleNumber`; grand prize
   * claims (`source: VOTING`) carry no percent and do not freeze it. A claim
   * landing between this read and the write below still keeps the percent it
   * read, which is the guarantee that matters.
   */
  private async ensureNoDiscountClaimed(cycle: VotingCycleDocument): Promise<void> {
    const claimed = await this.prizeClaimModel.exists({
      cycleNumber: cycle.cycleNumber,
      prizeType: PrizeType.DISCOUNT,
      source: { $ne: PrizeSource.VOTING },
    });
    if (claimed) {
      throw new BadRequestException(appError('VOTING_DISCOUNT_LOCKED_AFTER_CLAIM'));
    }
  }

  async deleteCycle(cycleId: string): Promise<void> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }
    if (cycle.status !== CycleStatus.DRAFT) {
      throw new BadRequestException(appError('VOTING_CYCLE_NOT_DRAFT'));
    }
    const { deletedCount } = await this.cycleModel.deleteOne({ _id: cycle._id });
    if (deletedCount > 0) {
      await this.prizeImages.releaseUnused(prizeImageLinks(cycle.prizes));
    }
  }

  async listCycles(
    page: number,
    limit: number,
  ): Promise<{ cycles: VotingCycleDocument[]; total: number }> {
    const [cycles, total] = await Promise.all([
      this.cycleModel
        .find()
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      this.cycleModel.countDocuments(),
    ]);
    return { cycles, total };
  }

  // ── State transitions ─────────────────────────────────────────────────────

  async activateCycle(cycleId: string, adminId: string): Promise<VotingCycleDocument> {
    // Under the dates lock, so a roll-over cannot start a season over this
    // draft's dates between the check and the write.
    const updated = await this.underSeasonDatesLock(async () => {
      const activated = await this.activateDraft(cycleId);
      return activated;
    });

    await this.writeAuditLog(
      updated._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.ACTIVATE,
      CycleStatus.DRAFT,
      CycleStatus.ACTIVE,
      adminId,
    );
    return updated;
  }

  /**
   * A draft overlapping a season that has started is refused
   * (`VOTING_SEASON_OVERLAPS`): auto mode leaves a draft prepared for the
   * next half-year in draft and starts a copy instead (owner, 2026-11-22),
   * and activating the draft afterwards would close and pay out that
   * half-year twice. Other drafts do not block it. A draft whose end has
   * passed is refused too (`VOTING_SEASON_STARTS_IN_PAST`): live, it would
   * close at the next check. A draft stored before half-years keeps its own
   * dates (owner, 2026-11-22). The bags already saved in the season are its
   * starting progress, in the write that makes it live.
   */
  private async activateDraft(cycleId: string): Promise<VotingCycleDocument> {
    const draft = await this.cycleModel.findOne({
      _id: new Types.ObjectId(cycleId),
      status: CycleStatus.DRAFT,
    });
    if (
      draft &&
      (await overlapsAnotherSeason(this.cycleModel, draft.cycleStartDate, draft.cycleEndDate, {
        except: draft._id as Types.ObjectId,
        ignoreDrafts: true,
      }))
    ) {
      throw new BadRequestException(appError('VOTING_SEASON_OVERLAPS'));
    }
    if (draft && draft.cycleEndDate <= new Date()) {
      throw new BadRequestException(appError('VOTING_SEASON_STARTS_IN_PAST'));
    }
    const seeded = draft ? await seasonBagsSoFar(this.loyaltyModel, draft) : 0;

    let updated: VotingCycleDocument | null;
    try {
      updated = await this.cycleModel.findOneAndUpdate(
        { _id: new Types.ObjectId(cycleId), status: CycleStatus.DRAFT },
        {
          $set: { status: CycleStatus.ACTIVE, isLive: true },
          ...(seeded > 0 ? { $inc: { seasonBagProgress: seeded } } : {}),
        },
        { new: true },
      );
    } catch (error) {
      // Another season is live: the unique isLive index.
      if ((error as { code?: unknown }).code === 11000) {
        throw new ConflictException(appError('VOTING_CYCLE_EXISTS'));
      }
      throw error;
    }

    if (!updated) {
      const exists = await this.cycleModel.findById(cycleId);
      if (!exists) {
        throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
      }
      if (exists.status !== CycleStatus.DRAFT) {
        throw new BadRequestException(appError('VOTING_CYCLE_NOT_DRAFT'));
      }
      throw new ConflictException(appError('VOTING_CYCLE_EXISTS'));
    }
    return updated;
  }

  /**
   * The community met the target: voting opens now and stays open until the
   * season ends (owner, 2026-11-18), so `ballotClosesAt` is the season's own
   * end date, read in the same write. A target met in a check that runs
   * after the end opens a vote already closed: the next close tallies it
   * with no votes, and the first prize goes to the winners.
   */
  async openBallot(cycleId: string): Promise<VotingCycleDocument | null> {
    const now = new Date();
    const updated = await this.cycleModel.findOneAndUpdate(
      { _id: new Types.ObjectId(cycleId), status: CycleStatus.ACTIVE },
      [
        {
          $set: {
            status: CycleStatus.BALLOT_OPEN,
            seasonGoalMetAt: now,
            ballotOpensAt: now,
            ballotClosesAt: '$cycleEndDate',
            snapshotReady: false,
          },
        },
      ],
      { new: true },
    );

    if (!updated) {
      return null;
    }

    await this.writeAuditLog(
      updated._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.OPEN_BALLOT,
      CycleStatus.ACTIVE,
      CycleStatus.BALLOT_OPEN,
    );

    return updated;
  }

  async closeBallotAndTally(cycleId: string): Promise<VotingCycleDocument | null> {
    const tallyTransition = await this.cycleModel.findOneAndUpdate(
      { _id: new Types.ObjectId(cycleId), status: CycleStatus.BALLOT_OPEN },
      // The stuck-tally wait counts from here (VotingCron.finishStuckTally).
      { $set: { status: CycleStatus.TALLYING, tallyStartedAt: new Date() } },
      { new: true },
    );

    if (!tallyTransition) {
      return null;
    }

    await this.writeAuditLog(
      tallyTransition._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.CLOSE_BALLOT,
      CycleStatus.BALLOT_OPEN,
      CycleStatus.TALLYING,
    );

    return this.runTally(cycleId);
  }

  /**
   * Ends a season whose goal was not met by its end date. Both are checked
   * when the freeze starts and again in the closing write, so a last
   * in-season bag, or an end date moved later by an admin, that lands during
   * the freeze leaves the cycle ACTIVE, not EXPIRED (L8).
   *
   * An expired season still pays every ranked user a discount, so its
   * leaderboard is frozen before the close (`SeasonStandingsService.closeSeason`).
   */
  async expireCycle(cycleId: string): Promise<VotingCycleDocument | null> {
    const updated = await this.seasonStandings.closeSeason({
      cycleId,
      from: CycleStatus.ACTIVE,
      // A cycle stored before the target existed reads the default, as
      // Mongoose hydrates it; a missing field would never compare as short.
      still: {
        $expr: {
          $and: [
            {
              $lt: [
                { $ifNull: ['$seasonBagProgress', 0] },
                { $ifNull: ['$seasonBagTarget', DEFAULT_SEASON_BAG_TARGET] },
              ],
            },
            // The app's clock, the one the cron read the end date with.
            { $lte: ['$cycleEndDate', new Date()] },
          ],
        },
      },
      set: { status: CycleStatus.EXPIRED, isLive: null },
      prizeElected: false,
    });

    if (!updated) {
      return null;
    }

    await this.writeAuditLog(
      updated._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.EXPIRE,
      CycleStatus.ACTIVE,
      CycleStatus.EXPIRED,
    );

    return updated;
  }

  async archiveCycle(cycleId: string, adminId: string): Promise<VotingCycleDocument> {
    // Read the current status before the transition so we can record the correct fromStatus
    const before = await this.cycleModel.findOne({
      _id: new Types.ObjectId(cycleId),
      status: { $in: [CycleStatus.COMPLETED, CycleStatus.EXPIRED] },
    });

    if (!before) {
      const exists = await this.cycleModel.findById(cycleId);
      if (!exists) {
        throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
      }
      throw new BadRequestException(
        appError('VOTING_CYCLE_INVALID_STATE', { status: exists.status }),
      );
    }

    const fromStatus = before.status;

    const updated = await this.cycleModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(cycleId),
        status: { $in: [CycleStatus.COMPLETED, CycleStatus.EXPIRED] },
      },
      { $set: { status: CycleStatus.ARCHIVED } },
      { new: true },
    );

    if (!updated) {
      throw new ConflictException(appError('VOTING_CYCLE_CHANGED'));
    }

    await this.writeAuditLog(
      updated._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.ARCHIVE,
      fromStatus,
      CycleStatus.ARCHIVED,
      adminId,
    );

    return updated;
  }

  // ── Tally ─────────────────────────────────────────────────────────────────

  /**
   * Every prize of the season with its votes, most votes first; a tie keeps
   * the order the admin listed the prizes in. One person, one vote (owner,
   * 2026-11-18): `totalWeightedVotes` counts votes, the same as `voterCount`,
   * and stays in the responses because installed apps read it.
   */
  private async tallyRows(cycle: VotingCycleDocument): Promise<PrizeTallyRow[]> {
    const counted = await this.voteModel.aggregate<{ _id: Types.ObjectId; votes: number }>([
      { $match: { cycleId: cycle._id as Types.ObjectId } },
      { $group: { _id: '$prizeId', votes: { $sum: 1 } } },
    ]);
    const votesOf = new Map(counted.map(row => [row._id.toString(), row.votes]));
    const rows = cycle.prizes.map(prize => {
      const votes = votesOf.get(prize._id.toString()) ?? 0;
      return {
        prizeId: prize._id.toString(),
        name: prize.name,
        totalWeightedVotes: votes,
        voterCount: votes,
      };
    });
    // Array.prototype.sort is stable: equal votes keep the listed order.
    return rows.sort((a, b) => b.voterCount - a.voterCount);
  }

  private async runTally(cycleId: string): Promise<VotingCycleDocument> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }

    // Most votes wins, a tie goes to the prize listed first, and nobody
    // voting elects the first prize (owner, 2026-11-18): the target was met,
    // so the winners get a prize either way. Only a season with no prize at
    // all elects none.
    const [top] = await this.tallyRows(cycle);
    const winnerUpdate: Record<string, unknown> =
      top === undefined
        ? { status: CycleStatus.COMPLETED, isLive: null }
        : {
            status: CycleStatus.COMPLETED,
            isLive: null,
            winner: {
              prizeId: new Types.ObjectId(top.prizeId),
              name: top.name,
              totalWeightedVotes: top.totalWeightedVotes,
              voterCount: top.voterCount,
              announcedAt: new Date(),
            },
            winnerPrizeId: new Types.ObjectId(top.prizeId),
          };

    // The season closes only once its leaderboard is frozen: the winners
    // notified below, and every later reader of this season, read that
    // ranking. A second tally racing this one (the cron and an admin's manual
    // tally) finds the freeze held, or the cycle no longer TALLYING, and
    // closes nothing.
    const completed = await this.seasonStandings.closeSeason({
      cycleId,
      from: CycleStatus.TALLYING,
      set: winnerUpdate,
      prizeElected: top !== undefined,
    });

    if (!completed) {
      throw new ConflictException(appError('VOTING_CYCLE_CHANGED'));
    }

    // The close marked its winners owed the push; queue it now (never
    // throws). If this enqueue or the process fails, the sweep queues it.
    if (winnerNoticeRanks(completed) > 0) {
      void this.winnerNotifier.enqueue((completed._id as Types.ObjectId).toString());
    }

    await this.writeAuditLog(
      completed._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.TALLY,
      CycleStatus.TALLYING,
      CycleStatus.COMPLETED,
    );

    return completed;
  }

  /**
   * Finishes a tally left in TALLYING: `closeBallotAndTally` moved the cycle
   * there and then died before the close (a crash, or a freeze that failed
   * part way; the freeze resumes where it stopped). Run by the ballot-close cron, so
   * the season closes, and its standings freeze, without waiting for an admin.
   *
   * Null when another writer closed it first: runTally's guarded close found
   * the cycle no longer TALLYING, which is the losing side of a race, not a
   * failure.
   */
  async resumeTally(cycleId: string): Promise<VotingCycleDocument | null> {
    try {
      const completed = await this.runTally(cycleId);
      return completed;
    } catch (error) {
      if (error instanceof ConflictException) {
        return null;
      }
      throw error;
    }
  }

  async manualTally(cycleId: string, adminId: string): Promise<VotingCycleDocument> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }

    if (cycle.status === CycleStatus.COMPLETED) {
      return cycle;
    }

    if (cycle.status !== CycleStatus.TALLYING) {
      throw new BadRequestException(
        appError('VOTING_CYCLE_INVALID_STATE', { status: cycle.status }),
      );
    }

    const result = await this.runTally(cycleId);

    await this.writeAuditLog(
      result._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.MANUAL_TALLY,
      CycleStatus.TALLYING,
      CycleStatus.COMPLETED,
      adminId,
    );

    return result;
  }

  // ── Snapshots ─────────────────────────────────────────────────────────────

  /**
   * Writes the eligibility list of an open vote: every account whose bags in
   * the season up to now reach its minimum. Only adds (`$setOnInsert`): a row
   * already there keeps what it said. The list no longer decides who may
   * vote (the vote counts the voter's bags itself, `castVote`); it feeds
   * `totalEligible`. Written when voting opens and refreshed every
   * ELIGIBILITY_REFRESH_MS while it is open (`VotingCron`), so a player who
   * qualifies later is counted within the hour, or at once if they vote.
   */
  async createEligibilitySnapshots(cycleId: string): Promise<number> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }
    // A refresh that reaches a season already closed (the cron read it open,
    // then the tally ran) leaves it as its close left it.
    if (cycle.status !== CycleStatus.BALLOT_OPEN) {
      return 0;
    }

    const now = new Date();
    const until = cycle.cycleEndDate < now ? cycle.cycleEndDate : now;
    const eligibleUsers = await this.getEligibleUsersForCycle(
      cycle.cycleStartDate,
      until,
      grandPrizeBagBar(cycle),
    );

    if (eligibleUsers.length > 0) {
      await this.eligibilityModel.bulkWrite(
        eligibleUsers.map(u => ({
          updateOne: {
            filter: { cycleId: cycle._id as Types.ObjectId, userId: u.userId },
            update: {
              $setOnInsert: {
                cycleId: cycle._id,
                userId: u.userId,
                bagsSavedInCycle: u.bags,
                pointsSnapshot: 0,
                snapshotAt: now,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    }

    await this.cycleModel.updateOne(
      { _id: cycle._id, status: CycleStatus.BALLOT_OPEN },
      { $set: { snapshotReady: true, eligibilityRefreshedAt: now } },
    );

    this.logger.log(
      `Eligibility list of cycle ${cycleId}: ${eligibleUsers.length} users at the minimum`,
    );
    return eligibleUsers.length;
  }

  async retrySnapshot(cycleId: string, adminId: string): Promise<number> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }
    if (cycle.status !== CycleStatus.BALLOT_OPEN || cycle.snapshotReady) {
      throw new BadRequestException(appError('VOTING_SNAPSHOT_RETRY_INVALID'));
    }

    const count = await this.createEligibilitySnapshots(cycleId);

    await this.writeAuditLog(
      cycle._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.RETRY_SNAPSHOT,
      CycleStatus.BALLOT_OPEN,
      CycleStatus.BALLOT_OPEN,
      adminId,
    );

    return count;
  }

  private async getEligibleUsersForCycle(
    cycleStartDate: Date,
    until: Date,
    minimumBags: number,
  ): Promise<Array<{ userId: Types.ObjectId; bags: number }>> {
    const results = await this.loyaltyModel.aggregate<{
      _id: Types.ObjectId;
      bagsSavedInCycle: number;
    }>([
      { $unwind: '$pointsHistory' },
      {
        $match: {
          ...ORDER_COMPLETION_ROW_MATCH,
          'pointsHistory.createdAt': { $gte: cycleStartDate, $lt: until },
        },
      },
      {
        $group: {
          _id: '$userId',
          bagsSavedInCycle: { $sum: { $ifNull: ['$pointsHistory.bagCount', 1] } },
        },
      },
      { $match: { bagsSavedInCycle: { $gte: minimumBags } } },
    ]);

    return results.map(r => ({ userId: r._id, bags: r.bagsSavedInCycle }));
  }

  // ── Voting ────────────────────────────────────────────────────────────────

  /**
   * One vote per player while voting is open: from the moment the target is
   * met until the season ends (`ballotClosesAt`, the end date). Who may vote
   * is decided now, not when voting opened (owner, 2026-11-18): the player's
   * bags in the season up to this instant must reach its minimum, so a player
   * who qualifies while voting is open votes once. Every vote counts one.
   *
   * Refusals in order: NO_ACTIVE_CYCLE (404), BALLOT_NOT_OPEN / BALLOT_CLOSED
   * (400), INVALID_PRIZE (400), NOT_ELIGIBLE (403), ALREADY_VOTED (409, also
   * on E11000 from the unique index).
   */
  async castVote(userId: string, dto: CastVoteDto): Promise<VoteDocument> {
    const cycle = await this.cycleModel.findOne({
      isLive: true,
      status: CycleStatus.BALLOT_OPEN,
    });

    if (!cycle) {
      throw new NotFoundException(VOTING_ERROR_CODES.NO_ACTIVE_CYCLE);
    }

    const now = new Date();
    if (!cycle.ballotOpensAt || !cycle.ballotClosesAt) {
      throw new BadRequestException(VOTING_ERROR_CODES.BALLOT_NOT_OPEN);
    }
    if (now < cycle.ballotOpensAt) {
      throw new BadRequestException(VOTING_ERROR_CODES.BALLOT_NOT_OPEN);
    }
    if (now >= cycle.ballotClosesAt) {
      throw new BadRequestException(VOTING_ERROR_CODES.BALLOT_CLOSED);
    }

    const prizeExists = cycle.prizes.some(p => p._id.toString() === dto.prizeId);
    if (!prizeExists) {
      throw new BadRequestException(VOTING_ERROR_CODES.INVALID_PRIZE);
    }

    const bags = await this.seasonStandings.bagsOf(userId, cycle, now);
    if (bags < grandPrizeBagBar(cycle)) {
      throw new ForbiddenException(VOTING_ERROR_CODES.NOT_ELIGIBLE);
    }

    const voter = new Types.ObjectId(userId);
    const existingVote = await this.voteModel.exists({ cycleId: cycle._id, userId: voter });
    if (existingVote) {
      throw new ConflictException(VOTING_ERROR_CODES.ALREADY_VOTED);
    }

    // A voter is always among the eligible, even before the hourly refresh.
    await this.eligibilityModel.updateOne(
      { cycleId: cycle._id, userId: voter },
      {
        $setOnInsert: {
          cycleId: cycle._id,
          userId: voter,
          bagsSavedInCycle: bags,
          pointsSnapshot: 0,
          snapshotAt: now,
        },
      },
      { upsert: true },
    );

    try {
      const vote = await this.voteModel.create({
        cycleId: cycle._id,
        userId: voter,
        prizeId: new Types.ObjectId(dto.prizeId),
        votedAt: now,
      });
      return vote;
    } catch (error: unknown) {
      if (error instanceof Error && 'code' in error && (error as { code: number }).code === 11000) {
        throw new ConflictException(VOTING_ERROR_CODES.ALREADY_VOTED);
      }
      throw error;
    }
  }

  // ── User queries ──────────────────────────────────────────────────────────

  /**
   * The live season with the caller's own state. Their bags are counted in
   * the season up to now (or its end), whatever the status: the eligibility
   * list no longer decides. `reason`, when they cannot vote: ALREADY_VOTED,
   * NOT_ENOUGH_BAGS, or BALLOT_NOT_OPEN (voting not open yet, or closed).
   * `pointsSnapshot` is the account's points, no longer a vote weight.
   */
  async getActiveCycle(userId: string): Promise<{
    cycle: VotingCycleDocument | null;
    eligibility: {
      canVote: boolean;
      reason?: string;
      userBagsInCycle: number;
      requiredBags: number;
      pointsSnapshot: number;
    } | null;
    myVote: VoteDocument | null;
  }> {
    const cycle = await this.cycleModel.findOne({ isLive: true });

    if (!cycle) {
      return { cycle: null, eligibility: null, myVote: null };
    }

    const userObjId = new Types.ObjectId(userId);
    const now = new Date();
    const until = cycle.cycleEndDate < now ? cycle.cycleEndDate : now;
    const [userBagsInCycle, account, myVote] = await Promise.all([
      this.seasonStandings.bagsOf(userId, cycle, until),
      this.loyaltyModel
        .findOne({ userId: userObjId }, { availablePoints: 1 })
        .lean<{ availablePoints?: number }>(),
      this.voteModel.findOne({ cycleId: cycle._id, userId: userObjId }),
    ]);
    const requiredBags = grandPrizeBagBar(cycle);
    const votingOpen =
      cycle.status === CycleStatus.BALLOT_OPEN &&
      cycle.ballotOpensAt !== undefined &&
      cycle.ballotClosesAt !== undefined &&
      now >= cycle.ballotOpensAt &&
      now < cycle.ballotClosesAt;

    let reason: string | undefined;
    if (myVote) {
      reason = 'ALREADY_VOTED';
    } else if (cycle.status !== CycleStatus.ACTIVE && userBagsInCycle < requiredBags) {
      reason = 'NOT_ENOUGH_BAGS';
    } else if (!votingOpen) {
      reason = 'BALLOT_NOT_OPEN';
    }

    return {
      cycle,
      eligibility: {
        canVote: reason === undefined,
        ...(reason ? { reason } : {}),
        userBagsInCycle,
        requiredBags,
        pointsSnapshot: account?.availablePoints ?? 0,
      },
      myVote,
    };
  }

  async getResults(userId: string, cycleId?: string): Promise<ResultsPayload> {
    let cycle: VotingCycleDocument | null;

    if (cycleId) {
      cycle = await this.cycleModel.findById(cycleId);
    } else {
      cycle = await this.cycleModel.findOne({ isLive: true });
    }

    if (!cycle) {
      throw new NotFoundException(VOTING_ERROR_CODES.NO_ACTIVE_CYCLE);
    }

    if (cycle.status === CycleStatus.DRAFT || cycle.status === CycleStatus.ACTIVE) {
      throw new NotFoundException(VOTING_ERROR_CODES.NO_ACTIVE_CYCLE);
    }

    // Vote-first-to-see rule during BALLOT_OPEN
    if (cycle.status === CycleStatus.BALLOT_OPEN) {
      const hasVoted = await this.voteModel.exists({
        cycleId: cycle._id,
        userId: new Types.ObjectId(userId),
      });
      if (!hasVoted) {
        throw new ForbiddenException(VOTING_ERROR_CODES.VOTE_FIRST_TO_SEE_RESULTS);
      }
    }

    const payload = await this.resultsOf(cycle);
    return payload;
  }

  /** The prizes that have votes, most first, with the voter and eligible counts. */
  private async resultsOf(cycle: VotingCycleDocument): Promise<ResultsPayload> {
    const [rows, totalEligible] = await Promise.all([
      this.tallyRows(cycle),
      this.eligibilityModel.countDocuments({ cycleId: cycle._id }),
    ]);
    const results = rows.filter(row => row.voterCount > 0);
    const totalVoters = results.reduce((sum, r) => sum + r.voterCount, 0);
    return { results, totalVoters, totalEligible };
  }

  async getHistory(): Promise<VotingCycleDocument[]> {
    const cycles = await this.cycleModel
      .find({
        status: { $in: [CycleStatus.COMPLETED, CycleStatus.ARCHIVED] },
      })
      .sort({ createdAt: -1 })
      .select('name cycleStartDate cycleEndDate winner status cycleNumber')
      .limit(20)
      .exec();
    return cycles;
  }

  async getCycleStats(cycleId: string): Promise<StatsPayload> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }

    const { results, totalVoters, totalEligible } = await this.resultsOf(cycle);
    const participationRate = totalEligible > 0 ? totalVoters / totalEligible : 0;

    return { results, totalVoters, totalEligible, participationRate };
  }

  // ── Season bag progress increment ─────────────────────────────────────────

  /**
   * Counts bags toward the active season's goal, only when they were saved
   * inside the season. A cycle stays ACTIVE past its end date until the cron
   * expires it; bags saved in that window must not meet a goal after the fact.
   * `savedAt` is when the order completed; an unreadable one counts as now.
   */
  /**
   * `once`, when given, makes this count once per order: it takes the order's
   * claim in the same transaction as the `$inc`, so the two commit together
   * and a redelivered order counts nothing.
   */
  async incrementSeasonBagProgress(
    bagCount: number,
    savedAt: Date = new Date(),
    once?: OrderEffectClaim,
  ): Promise<void> {
    const at = Number.isNaN(savedAt.getTime()) ? new Date() : savedAt;
    const filter = {
      status: CycleStatus.ACTIVE,
      cycleStartDate: { $lte: at },
      cycleEndDate: { $gt: at },
    };
    if (once === undefined) {
      await this.cycleModel.updateOne(filter, { $inc: { seasonBagProgress: bagCount } });
      return;
    }
    const session = await this.cycleModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        if (await once(session)) {
          await this.cycleModel.updateOne(
            filter,
            { $inc: { seasonBagProgress: bagCount } },
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
  }
}
