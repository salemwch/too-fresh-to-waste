import { CycleStatus, DEFAULT_SEASON_MINIMUM_BAGS, seasonFieldsLockedIn } from '@foodwaste/shared';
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
import { SeasonStandingsService, winnerNoticeRanks } from './services/season-standings.service';
import { SeasonWinnerNotifier } from './services/season-winner-notifier.service';
import { CLOSED_SEASON_STATUSES } from './utils/claimable-season.util';
import { withSeasonDatesLock } from './utils/season-dates-lock.util';
import { isUnchangedSeasonField } from './utils/season-field-unchanged.util';
import {
  BALLOT_DURATION_MS,
  VOTING_COUNTER_ID,
  VOTING_ERROR_CODES,
  VOTING_AUDIT_ACTIONS,
} from './voting.constants';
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
  ) {}

  // ── Audit helper ──────────────────────────────────────────────────────────

  private async writeAuditLog(
    cycleId: Types.ObjectId,
    action: string,
    fromStatus: string,
    toStatus: string,
    performedBy?: string,
  ): Promise<void> {
    await this.auditLogModel.create({
      cycleId,
      action,
      fromStatus,
      toStatus,
      ...(performedBy ? { performedBy: new Types.ObjectId(performedBy) } : {}),
    });
  }

  // ── Cycle CRUD ────────────────────────────────────────────────────────────

  async createCycle(dto: CreateCycleDto, adminId: string): Promise<VotingCycleDocument> {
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
      prizes: dto.prizes,
      cycleNumber: counter?.seq ?? 1,
      status: CycleStatus.DRAFT,
      createdBy: new Types.ObjectId(adminId),
    });

    return cycle;
  }

  async updateCycle(cycleId: string, dto: UpdateCycleDto): Promise<VotingCycleDocument> {
    if (dto.cycleStartDate === undefined && dto.cycleEndDate === undefined) {
      const updated = await this.applyCycleUpdate(cycleId, dto);
      return updated;
    }
    // The season is read, its dates checked against the others and written
    // under one lock (L10), so neither a create nor another edit lands between.
    const updated = await this.underSeasonDatesLock(async () => {
      const applied = await this.applyCycleUpdate(cycleId, dto);
      return applied;
    });
    return updated;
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
  ): Promise<VotingCycleDocument> {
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

    if (dto.cycleStartDate !== undefined || dto.cycleEndDate !== undefined) {
      const start =
        dto.cycleStartDate !== undefined ? new Date(dto.cycleStartDate) : cycle.cycleStartDate;
      await this.assertSeasonDates(
        start,
        dto.cycleEndDate !== undefined ? new Date(dto.cycleEndDate) : cycle.cycleEndDate,
        {
          // A start sent again unchanged is not a new start (L11).
          startChanged: start.getTime() !== cycle.cycleStartDate.getTime(),
          except: cycle._id as Types.ObjectId,
        },
      );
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
    // Only unchanged fields were sent: nothing to write, not even updatedAt.
    if (Object.keys(updateFields).length === 0) {
      return cycle;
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
    return updated;
  }

  /**
   * Refuses season dates that end before they start, start in the past or
   * overlap another season (owner decision 5, 2026-10-26). The login and
   * purchase caps run from one season's start to the next, so a back-dated or
   * overlapping season would count the same days twice.
   *
   * A season ends after it starts: an end on or before the start is
   * `VOTING_SEASON_ENDS_BEFORE_START` (L9).
   *
   * "The past" is before today, midnight UTC: the admin form sends a picked
   * day as its midnight UTC, so a season starting today is accepted. Only a
   * start the request changes is judged; an end date moved on a season that
   * has started is not refused for its start.
   *
   * Dates are instants, as every reader of them takes them: a season runs
   * from `cycleStartDate` up to, not including, `cycleEndDate` (the cron
   * expires it at that instant; bags count while `at < cycleEndDate`). The
   * form sends a picked day as its midnight UTC, so an end day D means the
   * season's last day is D - 1 (F-9). Another season ends at its end date, or
   * at its close when it closed earlier (a goal met early closes the season
   * before its end date). Two seasons overlap when each starts before the
   * other ends; one may start the moment the other ends, so a season may
   * start on the day picked as the previous one's end. Draft seasons count:
   * they are the planned order.
   */
  private async assertSeasonDates(
    start: Date,
    end: Date,
    opts: { startChanged: boolean; except?: Types.ObjectId },
  ): Promise<void> {
    if (end <= start) {
      throw new BadRequestException(appError('VOTING_SEASON_ENDS_BEFORE_START'));
    }

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    if (opts.startChanged && start < today) {
      throw new BadRequestException(appError('VOTING_SEASON_STARTS_IN_PAST'));
    }

    const others = await this.cycleModel
      .find({
        ...(opts.except ? { _id: { $ne: opts.except } } : {}),
        cycleStartDate: { $lt: end },
        cycleEndDate: { $gt: start },
      })
      .select('status cycleEndDate standingsFrozenAt')
      .lean<{ status: string; cycleEndDate: Date; standingsFrozenAt?: Date | null }[]>();
    const overlaps = others.some(other => {
      const closedAt = CLOSED_SEASON_STATUSES.includes(other.status)
        ? (other.standingsFrozenAt ?? null)
        : null;
      const endsAt =
        closedAt !== null && closedAt < other.cycleEndDate ? closedAt : other.cycleEndDate;
      return endsAt > start;
    });
    if (overlaps) {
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
    await this.cycleModel.deleteOne({ _id: cycle._id });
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
    const updated = await this.cycleModel.findOneAndUpdate(
      { _id: new Types.ObjectId(cycleId), status: CycleStatus.DRAFT },
      { $set: { status: CycleStatus.ACTIVE, isLive: true } },
      { new: true },
    );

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

    await this.writeAuditLog(
      updated._id as Types.ObjectId,
      VOTING_AUDIT_ACTIONS.ACTIVATE,
      CycleStatus.DRAFT,
      CycleStatus.ACTIVE,
      adminId,
    );

    // Seed season bag progress if cycleStartDate is in the past, counting only
    // bags inside the season. Points history records when the points were
    // written, not when the order completed, so the seed's clock is the
    // processing time; the live path uses the completion time.
    const now = new Date();
    if (updated.cycleStartDate < now) {
      const seedUntil = updated.cycleEndDate < now ? updated.cycleEndDate : now;
      const seedCount = await this.aggregateBagCountForCycle(updated.cycleStartDate, seedUntil);
      if (seedCount > 0) {
        await this.cycleModel.updateOne(
          { _id: updated._id },
          { $inc: { seasonBagProgress: seedCount } },
        );
      }
    }

    return updated;
  }

  async openBallot(cycleId: string): Promise<VotingCycleDocument | null> {
    const now = new Date();
    const updated = await this.cycleModel.findOneAndUpdate(
      { _id: new Types.ObjectId(cycleId), status: CycleStatus.ACTIVE },
      {
        $set: {
          status: CycleStatus.BALLOT_OPEN,
          seasonGoalMetAt: now,
          ballotOpensAt: now,
          ballotClosesAt: new Date(now.getTime() + BALLOT_DURATION_MS),
          snapshotReady: false,
        },
      },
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
            { $lte: ['$cycleEndDate', '$$NOW'] },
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

  private async runTally(cycleId: string): Promise<VotingCycleDocument> {
    const results = await this.voteModel.aggregate<{
      _id: Types.ObjectId;
      totalWeightedVotes: number;
      voterCount: number;
    }>([
      { $match: { cycleId: new Types.ObjectId(cycleId) } },
      {
        $group: {
          _id: '$prizeId',
          totalWeightedVotes: { $sum: '$pointsSnapshot' },
          voterCount: { $sum: 1 },
        },
      },
      { $sort: { totalWeightedVotes: -1, voterCount: -1, _id: 1 } },
    ]);

    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }

    let winnerUpdate: Record<string, unknown>;

    if (results.length === 0) {
      winnerUpdate = {
        status: CycleStatus.COMPLETED,
        isLive: null,
      };
    } else {
      // results.length > 0 is guaranteed by the outer `if` branch
      const topResult = results[0] as NonNullable<(typeof results)[0]>;
      const winningPrizeId = topResult._id;
      const winningPrize = cycle.prizes.find(p => p._id.toString() === winningPrizeId.toString());

      winnerUpdate = {
        status: CycleStatus.COMPLETED,
        isLive: null,
        winner: {
          prizeId: winningPrizeId,
          name: winningPrize?.name ?? 'Unknown Prize',
          totalWeightedVotes: topResult.totalWeightedVotes,
          voterCount: topResult.voterCount,
          announcedAt: new Date(),
        },
        winnerPrizeId: winningPrizeId,
      };
    }

    // The season closes only once its leaderboard is frozen: the winners
    // notified below, and every later reader of this season, read that
    // ranking. A second tally racing this one (the cron and an admin's manual
    // tally) finds the freeze held, or the cycle no longer TALLYING, and
    // closes nothing.
    const completed = await this.seasonStandings.closeSeason({
      cycleId,
      from: CycleStatus.TALLYING,
      set: winnerUpdate,
      prizeElected: results.length > 0,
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

  async createEligibilitySnapshots(cycleId: string): Promise<number> {
    const cycle = await this.cycleModel.findById(cycleId);
    if (!cycle) {
      throw new NotFoundException(appError('VOTING_CYCLE_NOT_FOUND'));
    }

    const eligibleUsers = await this.getEligibleUsersForCycle(
      cycle.cycleStartDate,
      cycle.ballotOpensAt ?? new Date(),
      cycle.minimumBags,
    );

    if (eligibleUsers.length === 0) {
      await this.cycleModel.updateOne({ _id: cycle._id }, { $set: { snapshotReady: true } });
      return 0;
    }

    const userIds = eligibleUsers.map(u => u.userId);
    const loyaltyAccounts = await this.loyaltyModel.find(
      { userId: { $in: userIds } },
      { userId: 1, availablePoints: 1 },
    );

    const pointsMap = new Map<string, number>();
    for (const account of loyaltyAccounts) {
      pointsMap.set(account.userId.toString(), account.availablePoints);
    }

    const snapshotAt = cycle.ballotOpensAt ?? new Date();

    await this.eligibilityModel.bulkWrite(
      eligibleUsers.map(u => ({
        updateOne: {
          filter: {
            cycleId: cycle._id as Types.ObjectId,
            userId: u.userId,
          },
          update: {
            $setOnInsert: {
              cycleId: cycle._id,
              userId: u.userId,
              bagsSavedInCycle: u.bags,
              pointsSnapshot: pointsMap.get(u.userId.toString()) ?? 0,
              snapshotAt,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    await this.cycleModel.updateOne({ _id: cycle._id }, { $set: { snapshotReady: true } });

    this.logger.log(
      `Created eligibility snapshots for ${eligibleUsers.length} users in cycle ${cycleId}`,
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
    ballotOpensAt: Date,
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
          'pointsHistory.createdAt': {
            $gte: cycleStartDate,
            $lt: ballotOpensAt,
          },
        },
      },
      {
        $addFields: {
          bags: { $ifNull: ['$pointsHistory.bagCount', 1] },
        },
      },
      {
        $group: {
          _id: '$userId',
          bagsSavedInCycle: { $sum: '$bags' },
        },
      },
      { $match: { bagsSavedInCycle: { $gte: minimumBags } } },
    ]);

    return results.map(r => ({
      userId: r._id,
      bags: r.bagsSavedInCycle,
    }));
  }

  private async aggregateBagCountForCycle(cycleStartDate: Date, endDate: Date): Promise<number> {
    const results = await this.loyaltyModel.aggregate<{
      _id: null;
      totalBags: number;
    }>([
      { $unwind: '$pointsHistory' },
      {
        $match: {
          ...ORDER_COMPLETION_ROW_MATCH,
          'pointsHistory.createdAt': {
            $gte: cycleStartDate,
            $lt: endDate,
          },
        },
      },
      {
        $addFields: {
          bags: { $ifNull: ['$pointsHistory.bagCount', 1] },
        },
      },
      {
        $group: {
          _id: null,
          totalBags: { $sum: '$bags' },
        },
      },
    ]);

    return results[0]?.totalBags ?? 0;
  }

  // ── Voting ────────────────────────────────────────────────────────────────

  async castVote(userId: string, dto: CastVoteDto): Promise<VoteDocument> {
    const cycle = await this.cycleModel.findOne({
      isLive: true,
      status: CycleStatus.BALLOT_OPEN,
    });

    if (!cycle) {
      throw new NotFoundException(VOTING_ERROR_CODES.NO_ACTIVE_CYCLE);
    }

    if (!cycle.snapshotReady) {
      throw new ConflictException(VOTING_ERROR_CODES.SNAPSHOT_NOT_READY);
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

    const eligibility = await this.eligibilityModel.findOne({
      cycleId: cycle._id,
      userId: new Types.ObjectId(userId),
    });
    if (!eligibility) {
      throw new ForbiddenException(VOTING_ERROR_CODES.NOT_ELIGIBLE);
    }

    const existingVote = await this.voteModel.findOne({
      cycleId: cycle._id,
      userId: new Types.ObjectId(userId),
    });
    if (existingVote) {
      throw new ConflictException(VOTING_ERROR_CODES.ALREADY_VOTED);
    }

    try {
      const vote = await this.voteModel.create({
        cycleId: cycle._id,
        userId: new Types.ObjectId(userId),
        prizeId: new Types.ObjectId(dto.prizeId),
        pointsSnapshot: eligibility.pointsSnapshot,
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
    const cycleId = cycle._id as Types.ObjectId;

    let userBagsInCycle = 0;
    let pointsSnapshot = 0;
    let canVote = false;
    let reason: string | undefined;

    if (
      cycle.status === CycleStatus.BALLOT_OPEN ||
      cycle.status === CycleStatus.COMPLETED ||
      cycle.status === CycleStatus.TALLYING
    ) {
      const elig = await this.eligibilityModel.findOne({
        cycleId,
        userId: userObjId,
      });

      if (elig) {
        userBagsInCycle = elig.bagsSavedInCycle;
        pointsSnapshot = elig.pointsSnapshot;

        if (cycle.status === CycleStatus.BALLOT_OPEN && cycle.snapshotReady) {
          const existingVote = await this.voteModel.findOne({
            cycleId,
            userId: userObjId,
          });
          if (existingVote) {
            reason = 'ALREADY_VOTED';
          } else {
            canVote = true;
          }
        } else if (cycle.status === CycleStatus.BALLOT_OPEN && !cycle.snapshotReady) {
          reason = 'SNAPSHOT_NOT_READY';
        } else {
          reason = 'BALLOT_NOT_OPEN';
        }
      } else {
        reason = 'NOT_ENOUGH_BAGS';
      }
    } else if (cycle.status === CycleStatus.ACTIVE) {
      // Live query for pre-ballot bag count
      const bagResults = await this.loyaltyModel.aggregate<{
        _id: null;
        totalBags: number;
      }>([
        { $match: { userId: userObjId } },
        { $unwind: '$pointsHistory' },
        {
          $match: {
            ...ORDER_COMPLETION_ROW_MATCH,
            'pointsHistory.createdAt': { $gte: cycle.cycleStartDate },
          },
        },
        {
          $addFields: {
            bags: { $ifNull: ['$pointsHistory.bagCount', 1] },
          },
        },
        {
          $group: {
            _id: null,
            totalBags: { $sum: '$bags' },
          },
        },
      ]);

      userBagsInCycle = bagResults[0]?.totalBags ?? 0;

      const account = await this.loyaltyModel.findOne(
        { userId: userObjId },
        { availablePoints: 1 },
      );
      pointsSnapshot = account?.availablePoints ?? 0;
      reason = 'BALLOT_NOT_OPEN';
    }

    const myVote = await this.voteModel.findOne({
      cycleId,
      userId: userObjId,
    });

    return {
      cycle,
      eligibility: {
        canVote,
        ...(reason ? { reason } : {}),
        userBagsInCycle,
        requiredBags: cycle.minimumBags,
        pointsSnapshot,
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
      const hasVoted = await this.voteModel.findOne({
        cycleId: cycle._id,
        userId: new Types.ObjectId(userId),
      });
      if (!hasVoted) {
        throw new ForbiddenException(VOTING_ERROR_CODES.VOTE_FIRST_TO_SEE_RESULTS);
      }
    }

    const aggResults = await this.voteModel.aggregate<{
      _id: Types.ObjectId;
      totalWeightedVotes: number;
      voterCount: number;
    }>([
      { $match: { cycleId: cycle._id as Types.ObjectId } },
      {
        $group: {
          _id: '$prizeId',
          totalWeightedVotes: { $sum: '$pointsSnapshot' },
          voterCount: { $sum: 1 },
        },
      },
      { $sort: { totalWeightedVotes: -1, voterCount: -1, _id: 1 } },
    ]);

    const prizeMap = new Map(cycle.prizes.map(p => [p._id.toString(), p.name]));

    const results: PrizeTallyRow[] = aggResults.map(r => ({
      prizeId: r._id.toString(),
      name: prizeMap.get(r._id.toString()) ?? 'Unknown',
      totalWeightedVotes: r.totalWeightedVotes,
      voterCount: r.voterCount,
    }));

    const totalVoters = results.reduce((sum, r) => sum + r.voterCount, 0);
    const totalEligible = await this.eligibilityModel.countDocuments({
      cycleId: cycle._id,
    });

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

    const aggResults = await this.voteModel.aggregate<{
      _id: Types.ObjectId;
      totalWeightedVotes: number;
      voterCount: number;
    }>([
      { $match: { cycleId: cycle._id as Types.ObjectId } },
      {
        $group: {
          _id: '$prizeId',
          totalWeightedVotes: { $sum: '$pointsSnapshot' },
          voterCount: { $sum: 1 },
        },
      },
      { $sort: { totalWeightedVotes: -1, voterCount: -1, _id: 1 } },
    ]);

    const prizeMap = new Map(cycle.prizes.map(p => [p._id.toString(), p.name]));

    const results: PrizeTallyRow[] = aggResults.map(r => ({
      prizeId: r._id.toString(),
      name: prizeMap.get(r._id.toString()) ?? 'Unknown',
      totalWeightedVotes: r.totalWeightedVotes,
      voterCount: r.voterCount,
    }));

    const totalVoters = results.reduce((sum, r) => sum + r.voterCount, 0);
    const totalEligible = await this.eligibilityModel.countDocuments({
      cycleId: cycle._id,
    });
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
