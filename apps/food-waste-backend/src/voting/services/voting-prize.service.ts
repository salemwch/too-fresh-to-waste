import { DEFAULT_SEASON_DISCOUNT_PERCENT } from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  PrizeClaim,
  PrizeClaimDocument,
  PrizeClaimStatus,
  PrizeSource,
  PrizeType,
} from '../../loyalty/schemas/prize-claim.schema';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { VotingCycle, type VotingCycleDocument } from '../schemas/voting-cycle.schema';

import { findClaimableSeason, hasGrandPrize } from '../utils/claimable-season.util';
import { grandPrizeBagBar } from '../utils/season-bags.util';

import {
  hasFrozenStandings,
  SeasonStandingsService,
  type VotingWinnerRow,
} from './season-standings.service';

import { appError } from '../../common/errors';

export interface VotingPrizeStatus {
  isWinner: boolean;
  rank: number | null;
  recipientCount: number;
  /** The season's discount in percent, for the ranks that do not win the grand prize. */
  discountPercent: number;
  cycleId: string | null;
  cycleName: string | null;
  prizeName: string | null;
  hasClaimed: boolean;
  voucherCode: string | null;
  establishmentName: string | null;
  status: 'pending' | 'verified' | 'delivered' | 'rejected' | null;
}

const NOT_A_WINNER: VotingPrizeStatus = {
  isWinner: false,
  rank: null,
  recipientCount: 0,
  discountPercent: DEFAULT_SEASON_DISCOUNT_PERCENT,
  cycleId: null,
  cycleName: null,
  prizeName: null,
  hasClaimed: false,
  voucherCode: null,
  establishmentName: null,
  status: null,
};

@Injectable()
export class VotingPrizeService {
  private readonly logger = new Logger(VotingPrizeService.name);

  constructor(
    @InjectModel(VotingCycle.name) private readonly cycleModel: Model<VotingCycleDocument>,
    @InjectModel(PrizeClaim.name) private readonly prizeClaimModel: Model<PrizeClaimDocument>,
    private readonly emailService: EmailNotificationService,
    private readonly configService: ConfigService,
    private readonly seasonStandings: SeasonStandingsService,
  ) {}

  /**
   * The users who win the voted prize: the top `recipientCount` of the
   * **leaderboard** as it stood when the season closed, among the players
   * whose bags in the season reach its `minimumBags` (owner, 2026-10-26).
   *
   * The vote decides *what* the prize is. The leaderboard decides *who* gets
   * it. Voting is not a lottery ticket. This previously ranked the top voters
   * **who had backed the winning prize**, which punished people for voting
   * honestly; and after that it ranked today's points, which kept moving
   * after the close. See `SeasonStandingsService`.
   */
  private async winnersOf(cycle: VotingCycleDocument): Promise<VotingWinnerRow[]> {
    const winners = await this.seasonStandings.winners(cycle);
    return winners;
  }

  /**
   * The user's grand prize status in the season being claimed: the latest
   * closed season, the one the discount reads too (`findClaimableSeason`).
   *
   * It used to read the latest COMPLETED season *with a winning prize*, so a
   * season nobody voted in, or one that expired, was skipped and an older
   * season's prize was offered again, while the discount talked about the
   * latest season. A closed season without a grand prize now answers "not a
   * winner" for that season.
   */
  async getMyPrize(userId: string): Promise<VotingPrizeStatus> {
    const cycle = await findClaimableSeason(this.cycleModel);
    if (!cycle) {
      return { ...NOT_A_WINNER };
    }

    const cycleId = (cycle._id as Types.ObjectId).toString();
    const prizeName = hasGrandPrize(cycle) ? (cycle.winner?.name ?? null) : null;
    const ranks = hasGrandPrize(cycle) ? await this.winnersOf(cycle) : [];
    const mine = ranks.find(r => r.userId === userId);

    if (!mine) {
      return {
        ...NOT_A_WINNER,
        recipientCount: cycle.recipientCount,
        discountPercent: cycle.discountPercent,
        cycleId,
        cycleName: cycle.name,
        prizeName,
      };
    }

    const existing = await this.prizeClaimModel.findOne({
      userId: new Types.ObjectId(userId),
      votingCycleId: new Types.ObjectId(cycleId),
      source: PrizeSource.VOTING,
    });

    this.logger.debug(`getMyPrize userId=${userId} cycleId=${cycleId} rank=${mine.rank}`);

    return {
      isWinner: true,
      rank: mine.rank,
      recipientCount: cycle.recipientCount,
      discountPercent: cycle.discountPercent,
      cycleId,
      cycleName: cycle.name,
      prizeName,
      hasClaimed: existing !== null,
      voucherCode: existing?.voucherCode ?? null,
      establishmentName: existing?.establishmentName ?? null,
      status: existing?.status ?? null,
    };
  }

  /**
   * Claims the grand prize the community voted for.
   *
   * No establishment and no voucher code: the grand prize is a physical item —
   * a scooter, a hotel stay, a gym year — delivered by an admin, not redeemed
   * at a business. Only the *discount*, which every other participant gets, is
   * tied to an establishment of their choosing.
   *
   * Previously this stamped `prizeType: DISCOUNT` on every winner whatever they
   * had actually won, and demanded an establishment for a scooter, so the
   * record of what was awarded was wrong and the claim flow asked a question
   * that made no sense.
   */
  async claimPrize(userId: string): Promise<VotingPrizeStatus> {
    // The season being claimed, as the discount reads it. No older season
    // stands in when it has no grand prize.
    const cycle = await findClaimableSeason(this.cycleModel);
    if (!cycle || !hasGrandPrize(cycle)) {
      throw new BadRequestException(appError('VOTING_NO_COMPLETED_CYCLE'));
    }

    // Owner, 2026-10-26: not while the account is suspended, blocked, closed
    // or anonymised, or its loyalty account is off; a restored account can.
    // The discount makes the same check (PrizeClaimService).
    if (hasFrozenStandings(cycle) && !(await this.seasonStandings.mayClaim(userId))) {
      throw new ForbiddenException(appError('ACCOUNT_INACTIVE'));
    }

    const cycleId = (cycle._id as Types.ObjectId).toString();
    const ranks = await this.winnersOf(cycle);
    const mine = ranks.find(r => r.userId === userId);
    if (!mine) {
      throw new BadRequestException(
        appError('VOTING_PRIZE_TOP_ONLY', {
          count: cycle.recipientCount,
          bags: grandPrizeBagBar(cycle),
        }),
      );
    }

    const duplicate = await this.prizeClaimModel.findOne({
      userId: new Types.ObjectId(userId),
      votingCycleId: new Types.ObjectId(cycleId),
      source: PrizeSource.VOTING,
    });
    if (duplicate) {
      throw new ConflictException(appError('VOTING_PRIZE_ALREADY_CLAIMED'));
    }

    const prizeLabel = cycle.winner?.name ?? 'the grand prize';
    const winningPrize = cycle.prizes?.find(
      p => p._id.toString() === cycle.winnerPrizeId?.toString(),
    );

    try {
      await this.prizeClaimModel.create({
        userId: new Types.ObjectId(userId),
        prizeType: PrizeType.GRAND_PRIZE,
        // Snapshotted so an admin editing the catalogue later cannot rewrite
        // what this user was told they won.
        ...(cycle.winner?.name !== undefined ? { prizeName: cycle.winner.name } : {}),
        ...(winningPrize?.category !== undefined ? { prizeCategory: winningPrize.category } : {}),
        status: PrizeClaimStatus.PENDING,
        rank: mine.rank,
        totalPoints: mine.pointsSnapshot,
        cycleNumber: cycle.cycleNumber,
        source: PrizeSource.VOTING,
        votingCycleId: new Types.ObjectId(cycleId),
      });
    } catch (err) {
      // The read-then-write above lets two concurrent claims through; the
      // partial unique index is what actually stops the second one.
      if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000) {
        throw new ConflictException(appError('VOTING_PRIZE_ALREADY_CLAIMED'));
      }
      throw err;
    }

    this.logger.log(
      `Voting grand prize claimed by user ${userId} (rank ${mine.rank}) for cycle ${cycleId}`,
    );

    // Moved here from the deleted bag-goal claim path. A grand prize is
    // physically shipped, so an admin has to know a claim is waiting.
    this.notifyAdmins(userId, mine.rank, mine.pointsSnapshot, cycle.cycleNumber, prizeLabel).catch(
      err => this.logger.error(`Admin notification failed: ${(err as Error).message}`),
    );

    return this.getMyPrize(userId);
  }

  /**
   * Email the admins that a grand prize needs verifying and shipping.
   *
   * Swallows its own failure — a missing SMTP config must not turn a
   * successful claim into an error for the user.
   */
  private async notifyAdmins(
    userId: string,
    rank: number,
    totalPoints: number,
    cycleNumber: number,
    prizeName: string,
  ): Promise<void> {
    const adminEmails = this.configService.get<string>('ADMIN_NOTIFICATION_EMAILS');
    if (!adminEmails) {
      this.logger.warn('ADMIN_NOTIFICATION_EMAILS not configured — skipping prize notification');
      return;
    }

    const emails = adminEmails
      .split(',')
      .map(e => e.trim())
      .filter(Boolean);

    for (const email of emails) {
      await this.emailService.sendTemplateEmail(
        {
          subject: `[Prize Claim] ${prizeName} claimed - Rank #${rank} (Cycle ${cycleNumber})`,
          htmlBody: `
            <h2>Grand Prize Claimed</h2>
            <p>A user has claimed <strong>${prizeName}</strong> and needs verification.</p>
            <table style="border-collapse:collapse;margin:16px 0">
              <tr><td style="padding:8px;font-weight:bold">User ID</td><td style="padding:8px">${userId}</td></tr>
              <tr><td style="padding:8px;font-weight:bold">Prize</td><td style="padding:8px">${prizeName}</td></tr>
              <tr><td style="padding:8px;font-weight:bold">Rank</td><td style="padding:8px">#${rank}</td></tr>
              <tr><td style="padding:8px;font-weight:bold">Total Points</td><td style="padding:8px">${totalPoints.toLocaleString()}</td></tr>
              <tr><td style="padding:8px;font-weight:bold">Cycle</td><td style="padding:8px">${cycleNumber}</td></tr>
              <tr><td style="padding:8px;font-weight:bold">Status</td><td style="padding:8px;color:#F59E0B;font-weight:bold">PENDING VERIFICATION</td></tr>
            </table>
            <p>Please verify this claim in the admin dashboard before shipping.</p>
          `,
          textBody: `${prizeName} claimed - Rank #${rank}, User ${userId}, Cycle ${cycleNumber}. Status: PENDING VERIFICATION.`,
        },
        { email },
      );
    }
  }
}
