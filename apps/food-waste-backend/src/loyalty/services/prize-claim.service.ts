import { randomBytes } from 'crypto';

import { DEFAULT_SEASON_DISCOUNT_PERCENT, MIN_BAGS_FOR_DISCOUNT } from '@foodwaste/shared';
import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { VotingCycle, type VotingCycleDocument } from '../../voting/schemas/voting-cycle.schema';
import {
  bagsCountedUntil,
  hasFrozenStandings,
  SeasonStandingsService,
  type VotingWinnerRow,
} from '../../voting/services/season-standings.service';
import { findClaimableSeason, hasGrandPrize } from '../../voting/utils/claimable-season.util';
import { grandPrizeBagBar, winsOnceQualified } from '../../voting/utils/season-bags.util';
import { outranking } from '../constants/leaderboard-ranking';
import { LoyaltyAccount, LoyaltyAccountDocument } from '../schemas/loyalty-account.schema';
import {
  PrizeClaim,
  PrizeClaimDocument,
  PrizeClaimStatus,
  PrizeType,
} from '../schemas/prize-claim.schema';

import { appError } from '../../common/errors';
/**
 * One message for both duplicate-claim paths — the pre-check and the unique
 * index — so the user cannot tell which one caught them.
 */
const DUPLICATE_CLAIM_MESSAGE = appError('CHALLENGE_PRIZE_ALREADY_CLAIMED');

/**
 * MongoDB's duplicate-key error, narrowed enough to tell which unique index
 * rejected the write. Both `{ userId, cycleNumber }` and the partial
 * `{ userId, votingCycleId }` mean "already claimed"; a collision on
 * `voucherCode` does not, and must not be reported as one.
 */
const isDuplicateKeyError = (
  err: unknown,
): err is { code: number; keyPattern?: Record<string, unknown> } =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 11000;

/**
 * Did the season hit its community bag target?
 *
 * Reads the **season** (`VotingCycle`, 30,000 bags), not the recurring
 * mini-goal (`MonthlyBagGoal`, 500 bags → points). Those are two different
 * features that both count bags; gating the grand prize on the mini-goal meant
 * it unlocked at 500. See `docs/plans/merge-two-prize-systems.md` §2.
 *
 * Reported on the claim status for the app's tier cards. Whether a grand prize
 * exists is `hasGrandPrize` (the season elected one), not this: a season that
 * met its target but that nobody voted in has no grand prize to claim.
 */
const targetReached = (
  season: Pick<VotingCycle, 'seasonBagProgress' | 'seasonBagTarget'>,
): boolean => season.seasonBagProgress >= season.seasonBagTarget;

/**
 * A user's place in the ended season, as their prize is decided on it: a rank
 * and the points it was earned on, or why they have none.
 *
 * - `no_points`: 0 points that season. Owner rule (2026-10-25): an account
 *   with 0 points earns nothing, neither the grand prize nor the discount,
 *   however few played. A frozen season has no row for it
 *   (`PRIZE_RANKING_FILTER`).
 * - `not_listed`: no active loyalty account, or no bag saved that season.
 */
type SeasonPlace =
  | { ranked: true; rank: number; totalPoints: number }
  | { ranked: false; reason: 'no_points' | 'not_listed' };

const NO_POINTS: SeasonPlace = { ranked: false, reason: 'no_points' };
const NOT_LISTED: SeasonPlace = { ranked: false, reason: 'not_listed' };

@Injectable()
export class PrizeClaimService {
  private readonly logger = new Logger(PrizeClaimService.name);

  constructor(
    @InjectModel(PrizeClaim.name) private readonly prizeClaimModel: Model<PrizeClaimDocument>,
    @InjectModel(LoyaltyAccount.name) private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(VotingCycle.name) private readonly seasonModel: Model<VotingCycleDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly seasonStandings: SeasonStandingsService,
  ) {}

  async getClaimStatus(userId: string) {
    const season = await this.getEndedSeason();
    if (!season) {
      return {
        hasClaimed: false,
        claim: null,
        eligiblePrizeType: null,
        rank: null,
        targetReached: false,
        // No season has closed: no cutoff to report. The app keeps its own
        // default rather than drawing one at 0 ("Top 0").
        recipientCount: null,
        // No season has ended: the percent a season runs at unless set.
        discountPercent: DEFAULT_SEASON_DISCOUNT_PERCENT,
        bagsShort: null,
        grandPrizeMiss: null,
      };
    }

    const place = await this.getSeasonPlace(userId, season);
    const rank = place.ranked ? place.rank : null;
    // One winners walk answers both: on a season not frozen it reads the ranking.
    const winners =
      rank !== null && hasGrandPrize(season) ? await this.seasonStandings.winners(season) : [];
    const eligiblePrizeType =
      rank === null
        ? null
        : winners.some(w => w.userId === userId)
          ? PrizeType.GRAND_PRIZE
          : PrizeType.DISCOUNT;

    const miss =
      rank === null || eligiblePrizeType === PrizeType.GRAND_PRIZE
        ? null
        : await this.grandPrizeMissOf(userId, season, rank, winners);

    const existing = await this.prizeClaimModel.findOne({
      userId: new Types.ObjectId(userId),
      cycleNumber: season.cycleNumber,
    });

    return {
      hasClaimed: existing !== null,
      claim: existing ? this.toResponse(existing) : null,
      eligiblePrizeType,
      rank,
      targetReached: targetReached(season),
      // The app draws the prize cutoff at this rank rather than assuming 3.
      recipientCount: season.recipientCount,
      // The percent the app prints on the discount; the season's, set by the admin.
      discountPercent: season.discountPercent,
      // How many bags kept a ranked player from the grand prize, or null.
      // Kept for app builds older than `grandPrizeMiss`.
      bagsShort: miss ? miss.minimumBags - miss.bagsSaved : null,
      // The same miss in full, for "Why a discount and not the grand prize?":
      // the bags saved against the season's own minimum, and its dates.
      grandPrizeMiss: miss
        ? {
            ...miss,
            seasonStartsAt: season.cycleStartDate,
            seasonEndsAt: season.cycleEndDate,
          }
        : null,
    };
  }

  async claimDiscount(userId: string, establishmentId: string) {
    const season = await this.requireEndedSeason();
    await this.requireActiveClaimant(userId, season);
    const { rank, totalPoints } = await this.requireSeasonPlace(userId, season);

    /*
     * Steer the top ranks to the grand prize, but only when there is one to
     * win: the season elected a prize (`hasGrandPrize`), the same test the
     * grand prize claim makes. A season that fell short, or one nobody voted
     * in, pays everyone a discount, top ranks included.
     *
     * Who wins it is `SeasonStandingsService.winners`, the list the grand
     * prize claim reads: the first `recipientCount` ranks whose bags in the
     * season reach its `minimumBags`. A top rank short of the bags is passed
     * over and claims the discount; the next qualified rank is steered to the
     * grand prize (owner, 2026-10-26). It used to be a hardcoded 3 here while
     * the voting path read `recipientCount`, so the two screens disagreed.
     */
    if (await this.winsGrandPrize(userId, season)) {
      throw new BadRequestException(appError('LEADERBOARD_CLAIM_GRAND_PRIZE'));
    }

    const establishment = await this.establishmentModel.findById(establishmentId);
    if (!establishment) {
      throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
    }

    await this.ensureNoDuplicateClaim(userId, season.cycleNumber);

    const voucherCode = await this.generateVoucherCode();

    const claim = await this.createClaim({
      userId: new Types.ObjectId(userId),
      prizeType: PrizeType.DISCOUNT,
      status: PrizeClaimStatus.PENDING,
      rank,
      totalPoints,
      cycleNumber: season.cycleNumber,
      establishmentId: new Types.ObjectId(establishmentId),
      establishmentName: establishment.name,
      voucherCode,
      // The voucher keeps the percent it was claimed at, whatever the season says later.
      discountPercent: season.discountPercent,
    });

    this.logger.log(
      `Discount claimed by user ${userId} at rank ${rank} (${season.discountPercent}%) for establishment ${establishment.name}`,
    );

    return this.toResponse(claim);
  }

  /**
   * Does this user win the season's grand prize? Only when the season elected
   * one (`hasGrandPrize`: its goal was met and the community voted) and the
   * user is among its winners (`SeasonStandingsService.winners`).
   *
   * Two payouts with different rules: the grand prize is collective, the
   * discount voucher the personal payout for the points you earned yourself.
   * A ranked player who does not win the grand prize, a season without one
   * included, is paid the discount.
   */
  private async winsGrandPrize(userId: string, season: VotingCycleDocument): Promise<boolean> {
    if (!hasGrandPrize(season)) {
      return false;
    }
    const winners = await this.seasonStandings.winners(season);
    return winners.some(w => w.userId === userId);
  }

  /**
   * The bags this ranked player saved against the season's minimum, when the
   * bags were what kept them from the grand prize ("15 / 18"), or null when
   * they were not
   * from it: the season elected no grand prize, they reached the bar, or
   * their rank would not have won even with the bags
   * (`winsOnceQualified` over the season's winners). Counted as the winners
   * were, up to the close.
   */
  private async grandPrizeMissOf(
    userId: string,
    season: VotingCycleDocument,
    rank: number,
    winners: VotingWinnerRow[],
  ): Promise<{ bagsSaved: number; minimumBags: number } | null> {
    if (!hasGrandPrize(season)) {
      return null;
    }
    const bar = grandPrizeBagBar(season);
    // Counted as the close counted its winners' bags.
    const until = bagsCountedUntil(season, season.standingsFrozenAt ?? season.cycleEndDate);
    const bags = await this.seasonStandings.bagsOf(userId, season, until);
    if (bags >= bar) {
      return null;
    }
    return winsOnceQualified(winners, season.recipientCount, { userId, rank })
      ? { bagsSaved: bags, minimumBags: bar }
      : null;
  }

  /**
   * The season being claimed, or null: the latest closed season, the one the
   * grand prize reads too (`findClaimableSeason`).
   *
   * Reads `VotingCycle`, not the mini-goal (`MonthlyBagGoal`), which repeats
   * every 500 bags and says nothing about whether the season is over. A season
   * is over once it has closed, not once its end date has passed: before the
   * close its ballot may still be open or being tallied, and its ranking is
   * not final, so neither are its prizes; a season that met its goal early is
   * over at its close, before its end date.
   */
  private async getEndedSeason() {
    const season = await findClaimableSeason(this.seasonModel);
    return season;
  }

  /**
   * A frozen season's prize is claimed only by an account ACTIVE now, with its
   * loyalty account switched on (owner, 2026-10-26): suspended, blocked,
   * closed or anonymised since the close, the claim waits for a restore inside
   * the claim window. Checked first, so such an account learns why before
   * anything else. A season ranked live already leaves a switched-off loyalty
   * account unranked (`getLivePlace`).
   */
  private async requireActiveClaimant(userId: string, season: VotingCycleDocument) {
    if (hasFrozenStandings(season) && !(await this.seasonStandings.mayClaim(userId))) {
      throw new ForbiddenException(appError('ACCOUNT_INACTIVE'));
    }
  }

  private async requireEndedSeason() {
    const season = await this.getEndedSeason();
    if (!season) {
      throw new BadRequestException(appError('CHALLENGE_NOT_ENDED'));
    }
    return season;
  }

  /**
   * The caller's rank in the ended season, and the points it was earned on,
   * or why they have none.
   *
   * Four ways to be unranked: no loyalty account, a deactivated one, no
   * points (an account with 0 points earns nothing, owner rule 2026-10-25),
   * or never having saved a bag. The last is the entry price: you take part
   * by rescuing food, so an account that has saved nothing has not taken part.
   *
   * Leaderboard consent deliberately plays no part: hiding your name hides
   * the name, not the player. A user shown as "Anonymous" still holds their
   * rank and still wins the prize that rank earns.
   *
   * A season closed with frozen standings answers from the moment it closed,
   * so points earned since move nobody. Only accounts with points were
   * frozen, so no row means no points at the close (or no active account
   * then). The grand prize reads the same rows (`VotingPrizeService`), so the
   * two prizes cannot disagree on who ranked where.
   */
  private async getSeasonPlace(userId: string, season: VotingCycleDocument): Promise<SeasonPlace> {
    if (hasFrozenStandings(season)) {
      const standing = await this.seasonStandings.standingOf(season._id, userId);
      // `totalPoints <= 0` cannot match a stored row: the freeze writes only
      // accounts matching `PRIZE_RANKING_FILTER` (`totalPoints > 0`). Kept so
      // a row written any other way still earns nothing.
      if (!standing || standing.totalPoints <= 0) {
        return NO_POINTS;
      }
      if (standing.totalBagsSaved < MIN_BAGS_FOR_DISCOUNT) {
        return NOT_LISTED;
      }
      return { ranked: true, rank: standing.rank, totalPoints: standing.totalPoints };
    }
    const live = await this.getLivePlace(userId);
    return live;
  }

  /**
   * The live rank, for a season closed before standings were frozen: no
   * stored record says where anyone stood at its close.
   *
   * Counts the accounts ahead rather than loading the leaderboard and calling
   * findIndex on it. The old form pulled every loyalty account into memory on
   * every prize-screen open — i.e. from every user at once, at season end,
   * which is the one moment the collection is largest and the traffic heaviest.
   *
   * Deliberately reads the database rather than the Redis rank cache
   * `resolveCurrentUserEntry` uses: a stale rank is a cosmetic problem on the
   * leaderboard and a wrong prize here.
   */
  private async getLivePlace(userId: string): Promise<SeasonPlace> {
    const account = await this.loyaltyModel
      .findOne({ userId: new Types.ObjectId(userId) })
      .select('_id totalPoints isActive totalBagsSaved')
      .lean();

    if (!account?.isActive) {
      return NOT_LISTED;
    }
    // Checked before the bags, in the order the frozen path answers: a frozen
    // season has no row at all for an account with 0 points.
    if ((account.totalPoints ?? 0) <= 0) {
      return NO_POINTS;
    }
    if ((account.totalBagsSaved ?? 0) < MIN_BAGS_FOR_DISCOUNT) {
      return NOT_LISTED;
    }

    // Every account this counts has more points or ties on points, so the
    // accounts with 0 points, which earn nothing, never count ahead.
    const ahead = await this.loyaltyModel.countDocuments(
      outranking(account.totalPoints, account._id),
    );
    return { ranked: true, rank: ahead + 1, totalPoints: account.totalPoints };
  }

  /**
   * The caller's place, or the refusal that says why they have none, before
   * anything is looked up or written. An account with 0 points is refused here
   * (`PRIZE_NO_POINTS`): before, it reached the claim write and failed
   * `PrizeClaim.totalPoints` `min: 1` as a 500.
   */
  private async requireSeasonPlace(
    userId: string,
    season: VotingCycleDocument,
  ): Promise<{ rank: number; totalPoints: number }> {
    const place = await this.getSeasonPlace(userId, season);
    if (!place.ranked) {
      throw new BadRequestException(
        appError(place.reason === 'no_points' ? 'PRIZE_NO_POINTS' : 'LEADERBOARD_NOT_LISTED'),
      );
    }
    return { rank: place.rank, totalPoints: place.totalPoints };
  }

  private async ensureNoDuplicateClaim(userId: string, cycleNumber: number) {
    const existing = await this.prizeClaimModel.findOne({
      userId: new Types.ObjectId(userId),
      cycleNumber,
    });
    if (existing) {
      throw new ConflictException(DUPLICATE_CLAIM_MESSAGE);
    }
  }

  /**
   * Writes the claim, translating a unique-index rejection into the same 409
   * the pre-check raises.
   *
   * `ensureNoDuplicateClaim` reads and then writes, so two requests arriving
   * together both pass the read. The unique index on `{ userId, cycleNumber }`
   * is what actually stops the second claim — but an unhandled E11000 surfaces
   * as a 500, telling the user the app broke when in fact it correctly refused
   * a double claim. The pre-check stays because it fails before the voucher
   * code and establishment lookup are spent; this is the guard that holds.
   */
  private async createClaim(data: Record<string, unknown>): Promise<PrizeClaimDocument> {
    try {
      return await this.prizeClaimModel.create(data);
    } catch (err) {
      // A voucherCode collision is not a duplicate claim — let it surface.
      if (isDuplicateKeyError(err) && err.keyPattern?.['userId'] !== undefined) {
        throw new ConflictException(DUPLICATE_CLAIM_MESSAGE);
      }
      throw err;
    }
  }

  private async generateVoucherCode(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = `TFW-${randomBytes(3).toString('hex').toUpperCase()}`;
      const exists = await this.prizeClaimModel.exists({ voucherCode: code });
      if (!exists) {
        return code;
      }
    }
    const fallback = `TFW-${Date.now().toString(36).toUpperCase().slice(-6)}`;
    return fallback;
  }

  private toResponse(doc: PrizeClaimDocument) {
    return {
      id: doc._id.toString(),
      userId: doc.userId.toString(),
      prizeType: doc.prizeType,
      // What the user was actually told they won — the app shows this rather
      // than assuming a phone.
      ...(doc.prizeName ? { prizeName: doc.prizeName } : {}),
      ...(doc.prizeCategory ? { prizeCategory: doc.prizeCategory } : {}),
      // A discount claim made before the percent was stored was claimed at 10.
      ...(doc.prizeType === PrizeType.DISCOUNT
        ? { discountPercent: doc.discountPercent ?? DEFAULT_SEASON_DISCOUNT_PERCENT }
        : {}),
      status: doc.status,
      rank: doc.rank,
      totalPoints: doc.totalPoints,
      cycleNumber: doc.cycleNumber,
      ...(doc.establishmentId ? { establishmentId: doc.establishmentId.toString() } : {}),
      ...(doc.establishmentName ? { establishmentName: doc.establishmentName } : {}),
      ...(doc.voucherCode ? { voucherCode: doc.voucherCode } : {}),
      ...(doc.adminNotes ? { adminNotes: doc.adminNotes } : {}),
      ...(doc.verifiedAt ? { verifiedAt: doc.verifiedAt.toISOString() } : {}),
      ...(doc.deliveredAt ? { deliveredAt: doc.deliveredAt.toISOString() } : {}),
      createdAt:
        (doc as unknown as { createdAt?: Date }).createdAt?.toISOString() ??
        new Date().toISOString(),
    };
  }
}
