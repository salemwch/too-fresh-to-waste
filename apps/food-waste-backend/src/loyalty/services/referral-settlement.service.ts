import { PointReasonCode } from '@foodwaste/shared';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FilterQuery, Model, PipelineStage, Types, UpdateQuery } from 'mongoose';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { appError } from '../../common/errors';
import { CronLockService } from '../../common/services/cron-lock.service';
import {
  Establishment,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { User, UserStatus, type UserDocument } from '../../users/schemas/user.schema';
import { REFERRAL_POINTS } from '../constants/referral-points';
import { LoyaltyService } from '../loyalty.service';
import {
  BusinessReferralStatus,
  FriendReferralStatus,
  LoyaltyAccount,
  ReferralQualifier,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';

/** One credit of a settlement: who, how much, and how the row reads. */
interface ReferralCredit {
  userId: string;
  amount: number;
  reason: string;
  code: PointReasonCode;
}

/** Referrals the daily run settles at most; the next run takes the rest. */
export const SETTLEMENT_BATCH = 500;

/** A friend referral still waiting for the friend's confirmation. */
const pendingFriend = (friendUserId?: Types.ObjectId) => ({
  ...(friendUserId ? { friendUserId } : {}),
  status: FriendReferralStatus.PENDING,
  qualifiesOn: ReferralQualifier.EMAIL_VERIFIED,
});

/** A shop referral still waiting for an approved shop. */
const pendingShop = (businessUserId?: Types.ObjectId) => ({
  ...(businessUserId ? { businessUserId } : {}),
  status: BusinessReferralStatus.PENDING,
  qualifiesOn: ReferralQualifier.SHOP_APPROVED,
});

/** An account that counts as confirmed: ACTIVE with its email verified. */
const CONFIRMED_ACCOUNT = { status: UserStatus.ACTIVE, isEmailVerified: true } as const;

/** A referrer who can be paid. */
const ACTIVE_REFERRER = { status: UserStatus.ACTIVE } as const;

/**
 * Something a referral needs before it pays, read by the daily run in the same
 * query as the referral: a document in `from` whose `foreignField` equals the
 * referral's `localField` and that matches `match`.
 */
interface PaymentCondition {
  from: string;
  localField: string;
  foreignField: string;
  match: Record<string, unknown>;
}

/**
 * A shop that counts as approved: ACTIVE and not deleted. A `findOne` on shops
 * also gets the schema's soft-delete hook; the daily run's `$lookup` does not,
 * so it is stated here.
 */
const APPROVED_SHOP = { status: EstablishmentStatus.ACTIVE, isDeleted: { $ne: true } } as const;

/**
 * Pays a referral when the person invited joins (owner, 2026-12-08;
 * `.claude/work/referral-points-on-signup.md`):
 *
 * - a friend, once their account is ACTIVE and its email verified (a Google
 *   sign-up is verified at once): the referrer and the friend get 50 each;
 * - a shop, once its owner has an ACTIVE shop (approved by an admin): the
 *   referrer gets 50. The merchant gets nothing (no points account).
 *
 * The events make it punctual (`user.status_written`, the shop approval, and
 * registration for an account already confirmed); the daily run pays whatever
 * they missed. Each payment claims the referral PENDING -> COMPLETED and
 * credits in one transaction, so it pays once however often it runs. A
 * referrer whose own account is not ACTIVE is not paid; the referral waits.
 *
 * The referred identity record (one referrer per email or phone,
 * `GamificationService.checkAndRecordReferredIdentity`) keeps a friend to one
 * referral, so to one welcome credit.
 */
@Injectable()
export class ReferralSettlementService {
  private readonly logger = new Logger(ReferralSettlementService.name);

  constructor(
    @InjectModel(LoyaltyAccount.name) private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly loyaltyService: LoyaltyService,
    private readonly cronLock: CronLockService,
  ) {}

  /**
   * Pays the referral of this friend if the friend is confirmed.
   *
   * @returns whether this call paid it; false when there is nothing to pay yet
   * (not confirmed, no points account yet, the referrer not ACTIVE) or another
   * call already paid it.
   */
  async settleFriendReferral(friendUserId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(friendUserId)) {
      return false;
    }
    const friendId = new Types.ObjectId(friendUserId);
    const pending = { $elemMatch: pendingFriend(friendId) };
    const referrer = await this.loyaltyModel
      .findOne({ friendReferrals: pending })
      .select('_id userId')
      .lean();
    if (!referrer) {
      return false;
    }
    const [friendConfirmed, friendAccount, referrerActive] = await Promise.all([
      this.userModel.exists({ _id: friendId, ...CONFIRMED_ACCOUNT }),
      this.loyaltyModel.exists({ userId: friendId }),
      this.userModel.exists({ _id: referrer.userId, ...ACTIVE_REFERRER }),
    ]);
    if (!friendConfirmed || !friendAccount || !referrerActive) {
      return false;
    }

    const paid = await this.claimAndPay(
      { _id: referrer._id, friendReferrals: pending },
      {
        $set: {
          'friendReferrals.$.status': FriendReferralStatus.COMPLETED,
          'friendReferrals.$.completedAt': new Date(),
          'friendReferrals.$.pointsAwarded': REFERRAL_POINTS.friendReferrer,
        },
        $inc: { friendReferralsCompleted: 1 },
      },
      [
        {
          userId: referrer.userId.toString(),
          amount: REFERRAL_POINTS.friendReferrer,
          reason: 'A friend joined with your invite',
          code: PointReasonCode.FRIEND_JOINED,
        },
        {
          userId: friendUserId,
          amount: REFERRAL_POINTS.friendJoiner,
          reason: 'Joined with an invite',
          code: PointReasonCode.JOINED_WITH_INVITE,
        },
      ],
    );
    return paid;
  }

  /**
   * Pays the referral of this merchant if they have an approved shop.
   *
   * @returns whether this call paid it.
   */
  async settleBusinessReferral(businessUserId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(businessUserId)) {
      return false;
    }
    const ownerId = new Types.ObjectId(businessUserId);
    const pending = { $elemMatch: pendingShop(ownerId) };
    const referrer = await this.loyaltyModel
      .findOne({ businessReferrals: pending })
      .select('_id userId')
      .lean();
    if (!referrer) {
      return false;
    }
    const [shop, referrerActive] = await Promise.all([
      this.establishmentModel
        .findOne({ ownerId, ...APPROVED_SHOP })
        .select('_id')
        .lean(),
      this.userModel.exists({ _id: referrer.userId, ...ACTIVE_REFERRER }),
    ]);
    if (!shop || !referrerActive) {
      return false;
    }

    const paid = await this.claimAndPay(
      { _id: referrer._id, businessReferrals: pending },
      {
        $set: {
          'businessReferrals.$.status': BusinessReferralStatus.COMPLETED,
          'businessReferrals.$.completedAt': new Date(),
          'businessReferrals.$.establishmentId': shop._id,
          'businessReferrals.$.pointsAwarded': REFERRAL_POINTS.shopReferrer,
        },
        $inc: { businessReferralsCompleted: 1 },
      },
      [
        {
          userId: referrer.userId.toString(),
          amount: REFERRAL_POINTS.shopReferrer,
          reason: 'A shop joined with your invite',
          code: PointReasonCode.SHOP_JOINED,
        },
      ],
    );
    return paid;
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async settleDailyReferrals(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.REFERRAL_SETTLEMENT,
      CronLockTtl.STANDARD,
      async () => {
        await this.runSettlement();
      },
    );
  }

  /**
   * Expires the referrals made under the old rule (never paid, owner
   * 2026-12-08), then pays every referral whose person has joined since and
   * that no event paid. A referral that fails is logged and left for the next
   * run; it never stops the others.
   */
  async runSettlement(): Promise<void> {
    const expired = await this.expireOldRuleReferrals();

    const users = this.userModel.collection.name;
    // The referrer, on the account document the referral is in.
    const referrerActive: PaymentCondition = {
      from: users,
      localField: 'userId',
      foreignField: '_id',
      match: ACTIVE_REFERRER,
    };
    // Every condition `settleFriendReferral` / `settleBusinessReferral` checks,
    // so a referral they would refuse (the referrer suspended, the friend's
    // points account missing) never takes a place in the batch: a pile of those
    // read every night would otherwise starve the payable ones.
    const friends = await this.dueReferrals('friendReferrals', 'friendUserId', pendingFriend(), [
      {
        from: users,
        localField: 'friendReferrals.friendUserId',
        foreignField: '_id',
        match: CONFIRMED_ACCOUNT,
      },
      {
        from: this.loyaltyModel.collection.name,
        localField: 'friendReferrals.friendUserId',
        foreignField: 'userId',
        match: {},
      },
      referrerActive,
    ]);
    const shops = await this.dueReferrals('businessReferrals', 'businessUserId', pendingShop(), [
      {
        from: this.establishmentModel.collection.name,
        localField: 'businessReferrals.businessUserId',
        foreignField: 'ownerId',
        match: APPROVED_SHOP,
      },
      referrerActive,
    ]);

    let paid = 0;
    for (const [ids, settle] of [
      [
        friends,
        async (id: string) => {
          const settled = await this.settleFriendReferral(id);
          return settled;
        },
      ],
      [
        shops,
        async (id: string) => {
          const settled = await this.settleBusinessReferral(id);
          return settled;
        },
      ],
    ] as const) {
      for (const id of ids) {
        try {
          if (await settle(id)) {
            paid += 1;
          }
        } catch (error) {
          this.logger.error(
            `Referral for ${id} not paid: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    if (expired > 0 || paid > 0) {
      this.logger.log(`Referrals: ${paid} paid, ${expired} accounts with old-rule ones expired`);
    }
  }

  /** PENDING referrals with no `qualifiesOn`: made under the old rule. */
  private async expireOldRuleReferrals(): Promise<number> {
    let modified = 0;
    for (const [path, status] of [
      ['friendReferrals', FriendReferralStatus],
      ['businessReferrals', BusinessReferralStatus],
    ] as const) {
      const result = await this.loyaltyModel.updateMany(
        { [path]: { $elemMatch: { status: status.PENDING, qualifiesOn: null } } },
        { $set: { [`${path}.$[old].status`]: status.EXPIRED } },
        { arrayFilters: [{ 'old.status': status.PENDING, 'old.qualifiesOn': null }] },
      );
      modified += result.modifiedCount;
    }
    return modified;
  }

  /**
   * The invited users whose referral is PENDING and meets every condition of
   * its payment, read in one aggregation: one `$lookup` per condition (each on
   * an indexed field), and a referral missing any is left out.
   */
  private async dueReferrals(
    path: 'friendReferrals' | 'businessReferrals',
    idField: 'friendUserId' | 'businessUserId',
    qualifies: Record<string, unknown>,
    conditions: readonly PaymentCondition[],
  ): Promise<string[]> {
    const elem = Object.fromEntries(
      Object.entries(qualifies).map(([key, value]) => [`${path}.${key}`, value]),
    );
    const checks = conditions.flatMap((condition, i): PipelineStage[] => [
      {
        $lookup: {
          from: condition.from,
          localField: condition.localField,
          foreignField: condition.foreignField,
          pipeline: [{ $match: condition.match }, { $limit: 1 }, { $project: { _id: 1 } }],
          as: `met${i}`,
        },
      },
      { $match: { [`met${i}.0`]: { $exists: true } } },
    ]);
    const rows = await this.loyaltyModel.aggregate<{ id: Types.ObjectId }>([
      { $match: { [path]: { $elemMatch: qualifies } } },
      { $unwind: `$${path}` },
      { $match: elem },
      ...checks,
      { $limit: SETTLEMENT_BATCH },
      { $project: { _id: 0, id: `$${path}.${idField}` } },
    ]);
    return rows.map(row => row.id.toString());
  }

  /**
   * Claims the referral (`claimFilter` matches it only while PENDING) and makes
   * every credit, in one transaction: all commit or none. Nothing is claimed
   * when another call already completed it.
   */
  private async claimAndPay(
    claimFilter: FilterQuery<LoyaltyAccountDocument>,
    claimUpdate: UpdateQuery<LoyaltyAccountDocument>,
    credits: readonly ReferralCredit[],
  ): Promise<boolean> {
    const paid: Array<{ userId: string; account: LoyaltyAccountDocument }> = [];
    const session = await this.loyaltyModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        paid.length = 0;
        const claimed = await this.loyaltyModel.findOneAndUpdate(claimFilter, claimUpdate, {
          new: true,
          session,
        });
        if (!claimed) {
          return;
        }
        for (const credit of credits) {
          const account = await this.loyaltyService.creditPointsInTransaction(
            credit.userId,
            { amount: credit.amount, reason: credit.reason, bypassMultiplier: true },
            { code: credit.code },
            session,
          );
          if (!account) {
            // Checked before the claim; unreachable unless the account was
            // removed meanwhile. Abort the claim and every credit.
            throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
          }
          paid.push({ userId: credit.userId, account });
        }
      });
    } finally {
      await session.endSession();
    }
    if (paid.length === 0) {
      return false;
    }
    // Badges and the leaderboard, after the commit; never throws.
    for (const { userId, account } of paid) {
      await this.loyaltyService.afterPointsCredited(userId, account);
    }
    this.logger.log(`Referral paid: ${paid.map(p => p.userId).join(', ')}`);
    return true;
  }
}
