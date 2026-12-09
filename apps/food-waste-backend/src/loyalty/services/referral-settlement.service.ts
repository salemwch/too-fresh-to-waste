import { FULFILLED_ORDER_STATUSES, PointReasonCode } from '@foodwaste/shared';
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
import { Order, type OrderDocument } from '../../orders/schemas/order.schema';
import { User, UserStatus, type UserDocument } from '../../users/schemas/user.schema';
import {
  REFERRAL_POINTS,
  REFERRAL_TARGET,
  referralExpiryCutoff,
  referralWindowEnd,
} from '../constants/referral-points';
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
  orders: number;
}

/** Referrals each step of the daily run handles at most; the next run takes the rest. */
export const SETTLEMENT_BATCH = 500;

/** A friend referral waiting for the friend's first orders. */
const pendingFriend = (friendUserId?: Types.ObjectId) => ({
  ...(friendUserId ? { friendUserId } : {}),
  status: FriendReferralStatus.PENDING,
  qualifiesOn: ReferralQualifier.FIRST_ORDERS,
});

/** A shop referral waiting for an approved shop, then for its first sales. */
const pendingShop = (businessUserId?: Types.ObjectId) => ({
  ...(businessUserId ? { businessUserId } : {}),
  status: BusinessReferralStatus.PENDING,
  qualifiesOn: ReferralQualifier.FIRST_SALES,
});

/** An account that counts as confirmed: ACTIVE with its email verified. */
const CONFIRMED_ACCOUNT = { status: UserStatus.ACTIVE, isEmailVerified: true } as const;

/** A referrer who can be paid. */
const ACTIVE_REFERRER = { status: UserStatus.ACTIVE } as const;

/**
 * A shop that counts as approved: ACTIVE and not deleted. A `findOne` on shops
 * also gets the schema's soft-delete hook; the daily run's `$lookup` does not,
 * so it is stated here.
 */
const APPROVED_SHOP = { status: EstablishmentStatus.ACTIVE, isDeleted: { $ne: true } } as const;

/**
 * An order that counts toward a referral: the food reached the customer
 * (`FULFILLED_ORDER_STATUSES`: a refunded, cancelled or unfinished one does
 * not) and it was placed inside the referral's month. One order is one,
 * however many bags it holds. Served by the indexes
 * `customerId+status+createdAt` and `merchantId+status+createdAt`.
 */
const COUNTED_ORDER = {
  status: { $in: [...FULFILLED_ORDER_STATUSES] },
  isDeleted: { $ne: true },
} as const;
const countedOrders = (start: Date, end: Date) => ({
  ...COUNTED_ORDER,
  createdAt: { $gte: start, $lt: end },
});

/**
 * Something a referral needs, read by the daily run in the same query as the
 * referral: at least `atLeast` (default 1) documents in `from` whose
 * `foreignField` equals the referral's `localField` and that match `match`
 * (`$$` variables from `let`, read off the unwound referral). `present: false`
 * inverts it: fewer than `atLeast`.
 */
interface ReferralCondition {
  from: string;
  localField: string;
  foreignField: string;
  match: Record<string, unknown>;
  let?: Record<string, string>;
  atLeast?: number;
  present?: boolean;
}

/**
 * Pays a referral once the person invited has used the app (owner,
 * 2026-12-09; `.claude/work/referral-points-on-signup.md`):
 *
 * - a friend: 2 separate completed orders placed within 30 days of signing up
 *   (`REFERRAL_TARGET`); the referrer and the friend get 50 each, the friend
 *   once their account is ACTIVE and confirmed;
 * - a shop: 5 separate completed orders at the merchant's shops placed within
 *   30 days of the first approval of one of them, not counting the referrer's
 *   own; the referrer gets 50 (a merchant has no points account).
 *
 * Counted from the orders themselves each time, never from counters: a lost or
 * repeated event changes nothing, and a refunded order stops counting.
 *
 * `order.completed`, the status event (a friend made ACTIVE again) and the
 * approval (which starts a shop's month) make it punctual; the daily run pays
 * whatever they missed and expires what did not reach its target in time.
 * Each payment claims the referral PENDING -> COMPLETED and credits in one
 * transaction, so it pays once however often it runs. A referrer whose own
 * account is not ACTIVE is not paid; a referral that met its target waits.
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
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly loyaltyService: LoyaltyService,
    private readonly cronLock: CronLockService,
  ) {}

  /**
   * Pays the referral of this friend if their first orders are done in time.
   *
   * @returns whether this call paid it; false when there is nothing to pay yet
   * (too few orders, not confirmed, no points account, the referrer not ACTIVE)
   * or another call already paid it.
   */
  async settleFriendReferral(friendUserId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(friendUserId)) {
      return false;
    }
    const friendId = new Types.ObjectId(friendUserId);
    const pending = { $elemMatch: pendingFriend(friendId) };
    const referrer = await this.loyaltyModel
      .findOne({ friendReferrals: pending })
      .select({ userId: 1, friendReferrals: pending })
      .lean();
    const referral = referrer?.friendReferrals?.[0];
    // Every referral under this rule is stored with its month's end.
    if (!referrer || !referral?.expiresAt) {
      return false;
    }

    const orders = await this.orderModel.countDocuments(
      { customerId: friendId, ...countedOrders(referral.referredAt, referral.expiresAt) },
      { limit: REFERRAL_TARGET.friendOrders },
    );
    if (orders < REFERRAL_TARGET.friendOrders) {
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
          reason: `A friend you invited completed ${orders} orders`,
          code: PointReasonCode.FRIEND_FIRST_ORDERS,
          orders,
        },
        {
          userId: friendUserId,
          amount: REFERRAL_POINTS.friendJoiner,
          reason: `Invite bonus: your first ${orders} orders`,
          code: PointReasonCode.INVITE_FIRST_ORDERS,
          orders,
        },
      ],
    );
    return paid;
  }

  /**
   * Starts this merchant's month when they have an approved shop, then pays
   * the referral if its first sales are done in time.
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
      .select({ userId: 1, businessReferrals: pending })
      .lean();
    const referral = referrer?.businessReferrals?.[0];
    if (!referrer || !referral) {
      return false;
    }
    const shop = await this.establishmentModel
      .findOne({ ownerId, ...APPROVED_SHOP })
      .select('_id')
      .lean();

    let window =
      referral.windowStartsAt && referral.expiresAt
        ? { start: referral.windowStartsAt, end: referral.expiresAt }
        : null;
    if (!window) {
      // No month yet: it starts the first time a shop of theirs is seen approved.
      if (!shop) {
        return false;
      }
      window = await this.startShopWindow(referrer._id, ownerId);
      if (!window) {
        return false;
      }
    }

    const sales = await this.orderModel.countDocuments(
      {
        merchantId: ownerId,
        // The referrer buying at the shop does not count toward its sales.
        customerId: { $ne: referrer.userId },
        ...countedOrders(window.start, window.end),
      },
      { limit: REFERRAL_TARGET.shopSales },
    );
    if (sales < REFERRAL_TARGET.shopSales) {
      return false;
    }
    if (!(await this.userModel.exists({ _id: referrer.userId, ...ACTIVE_REFERRER }))) {
      return false;
    }

    const paid = await this.claimAndPay(
      { _id: referrer._id, businessReferrals: pending },
      {
        $set: {
          'businessReferrals.$.status': BusinessReferralStatus.COMPLETED,
          'businessReferrals.$.completedAt': new Date(),
          'businessReferrals.$.pointsAwarded': REFERRAL_POINTS.shopReferrer,
          ...(shop ? { 'businessReferrals.$.establishmentId': shop._id } : {}),
        },
        $inc: { businessReferralsCompleted: 1 },
      },
      [
        {
          userId: referrer.userId.toString(),
          amount: REFERRAL_POINTS.shopReferrer,
          reason: `A shop you invited completed ${sales} sales`,
          code: PointReasonCode.SHOP_FIRST_SALES,
          orders: sales,
        },
      ],
    );
    return paid;
  }

  /**
   * Starts a shop referral's month now, unless another call started it first;
   * returns the month as stored either way (null if the referral left PENDING).
   */
  private async startShopWindow(
    accountId: Types.ObjectId,
    ownerId: Types.ObjectId,
  ): Promise<{ start: Date; end: Date } | null> {
    const now = new Date();
    await this.loyaltyModel.updateOne(
      {
        _id: accountId,
        businessReferrals: { $elemMatch: { ...pendingShop(ownerId), windowStartsAt: null } },
      },
      {
        $set: {
          'businessReferrals.$.windowStartsAt': now,
          'businessReferrals.$.expiresAt': referralWindowEnd(now),
        },
      },
    );
    const pending = { $elemMatch: pendingShop(ownerId) };
    const stored = await this.loyaltyModel
      .findOne({ _id: accountId, businessReferrals: pending })
      .select({ businessReferrals: pending })
      .lean();
    const referral = stored?.businessReferrals?.[0];
    return referral?.windowStartsAt && referral.expiresAt
      ? { start: referral.windowStartsAt, end: referral.expiresAt }
      : null;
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
   * In order: moves old-rule referrals still inside their deadline to this
   * rule and expires the others; starts the months of shops approved without
   * the event; pays every referral that met its target and that no event paid;
   * expires those whose month ended (plus the grace) short of it. A referral
   * that fails is logged and left for the next run; it never stops the others.
   */
  async runSettlement(): Promise<void> {
    const now = new Date();
    const migrated = await this.convertOldRuleReferrals(now);

    const users = this.userModel.collection.name;
    const orders = this.orderModel.collection.name;
    // The referrer, on the account document the referral is in.
    const referrerActive: ReferralCondition = {
      from: users,
      localField: 'userId',
      foreignField: '_id',
      match: ACTIVE_REFERRER,
    };
    const inMonth = { $gte: ['$createdAt', '$$start'] };
    const beforeEnd = { $lt: ['$createdAt', '$$end'] };
    const friendOrders = (present: boolean): ReferralCondition => ({
      from: orders,
      localField: 'friendReferrals.friendUserId',
      foreignField: 'customerId',
      let: { start: '$friendReferrals.referredAt', end: '$friendReferrals.expiresAt' },
      match: { ...COUNTED_ORDER, $expr: { $and: [inMonth, beforeEnd] } },
      atLeast: REFERRAL_TARGET.friendOrders,
      present,
    });
    const shopSales = (present: boolean): ReferralCondition => ({
      from: orders,
      localField: 'businessReferrals.businessUserId',
      foreignField: 'merchantId',
      let: {
        start: '$businessReferrals.windowStartsAt',
        end: '$businessReferrals.expiresAt',
        referrer: '$userId',
      },
      match: {
        ...COUNTED_ORDER,
        $expr: { $and: [inMonth, beforeEnd, { $ne: ['$customerId', '$$referrer'] }] },
      },
      atLeast: REFERRAL_TARGET.shopSales,
      present,
    });

    // Shops approved without the event: their month starts now.
    const unstarted = await this.referralsWhere(
      'businessReferrals',
      'businessUserId',
      { ...pendingShop(), windowStartsAt: null },
      [
        {
          from: this.establishmentModel.collection.name,
          localField: 'businessReferrals.businessUserId',
          foreignField: 'ownerId',
          match: APPROVED_SHOP,
        },
      ],
    );
    // Every condition `settleFriendReferral` / `settleBusinessReferral` checks,
    // so a referral they would refuse (too few orders, the referrer suspended,
    // the friend's points account missing) never takes a place in the batch: a
    // pile of those read every night would otherwise starve the payable ones.
    const friends = await this.referralsWhere('friendReferrals', 'friendUserId', pendingFriend(), [
      friendOrders(true),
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
    const shops = await this.referralsWhere(
      'businessReferrals',
      'businessUserId',
      { ...pendingShop(), windowStartsAt: { $ne: null } },
      [shopSales(true), referrerActive],
    );

    const paid =
      (await this.settleEach('shop', [...unstarted, ...shops])) +
      (await this.settleEach('friend', friends));

    // After paying: a referral that met its target is paid or waits, never expired.
    const cutoff = referralExpiryCutoff(now);
    const lateFriends = await this.referralsWhere(
      'friendReferrals',
      'friendUserId',
      { ...pendingFriend(), expiresAt: { $lt: cutoff } },
      [friendOrders(false)],
    );
    const lateShops = await this.referralsWhere(
      'businessReferrals',
      'businessUserId',
      { ...pendingShop(), windowStartsAt: { $ne: null }, expiresAt: { $lt: cutoff } },
      [shopSales(false)],
    );
    const expired =
      (await this.expire(
        'friendReferrals',
        'friendUserId',
        FriendReferralStatus,
        lateFriends,
        cutoff,
      )) +
      (await this.expire(
        'businessReferrals',
        'businessUserId',
        BusinessReferralStatus,
        lateShops,
        cutoff,
      ));

    if (migrated > 0 || paid > 0 || expired > 0) {
      this.logger.log(
        `Referrals: ${paid} paid, ${expired} expired, ${migrated} accounts with old-rule ones settled`,
      );
    }
  }

  /**
   * Settles each of these invited users' referrals; returns how many paid. One
   * that throws is logged and left for the next run; it never stops the others.
   */
  private async settleEach(kind: 'friend' | 'shop', ids: readonly string[]): Promise<number> {
    let paid = 0;
    for (const id of new Set(ids)) {
      try {
        const settled =
          kind === 'friend'
            ? await this.settleFriendReferral(id)
            : await this.settleBusinessReferral(id);
        if (settled) {
          paid += 1;
        }
      } catch (error) {
        this.logger.error(
          `Referral for ${id} not paid: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return paid;
  }

  /**
   * Old-rule referrals (PENDING, no `qualifiesOn`): one still inside its
   * deadline continues under this rule (owner, 2026-12-09), keeping its dates;
   * a shop's month then starts at its approval, so its old deadline is
   * cleared. The others are expired, never paid.
   */
  private async convertOldRuleReferrals(now: Date): Promise<number> {
    let modified = 0;
    const old = (status: string) => ({ 'old.status': status, 'old.qualifiesOn': null });
    const inTime = (status: string) => ({ ...old(status), 'old.expiresAt': { $gt: now } });
    const friend = FriendReferralStatus.PENDING;
    const shop = BusinessReferralStatus.PENDING;
    const steps: Array<[string, Record<string, unknown>, UpdateQuery<LoyaltyAccountDocument>]> = [
      [
        'friendReferrals',
        inTime(friend),
        { $set: { 'friendReferrals.$[old].qualifiesOn': ReferralQualifier.FIRST_ORDERS } },
      ],
      [
        'businessReferrals',
        inTime(shop),
        {
          $set: { 'businessReferrals.$[old].qualifiesOn': ReferralQualifier.FIRST_SALES },
          $unset: { 'businessReferrals.$[old].expiresAt': '' },
        },
      ],
      [
        'friendReferrals',
        old(friend),
        { $set: { 'friendReferrals.$[old].status': FriendReferralStatus.EXPIRED } },
      ],
      [
        'businessReferrals',
        old(shop),
        { $set: { 'businessReferrals.$[old].status': BusinessReferralStatus.EXPIRED } },
      ],
    ];
    for (const [path, filter, update] of steps) {
      const elem = Object.fromEntries(
        Object.entries(filter).map(([key, value]) => [key.replace('old.', ''), value]),
      );
      const result = await this.loyaltyModel.updateMany({ [path]: { $elemMatch: elem } }, update, {
        arrayFilters: [filter],
      });
      modified += result.modifiedCount;
    }
    return modified;
  }

  /** Marks these PENDING referrals EXPIRED, if their month still ended before `cutoff`. */
  private async expire(
    path: 'friendReferrals' | 'businessReferrals',
    idField: 'friendUserId' | 'businessUserId',
    status: typeof FriendReferralStatus | typeof BusinessReferralStatus,
    ids: readonly string[],
    cutoff: Date,
  ): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    const late = {
      [`late.${idField}`]: { $in: ids.map(id => new Types.ObjectId(id)) },
      'late.status': status.PENDING,
      'late.expiresAt': { $lt: cutoff },
    };
    const result = await this.loyaltyModel.updateMany(
      {
        [path]: {
          $elemMatch: {
            [idField]: { $in: ids.map(id => new Types.ObjectId(id)) },
            status: status.PENDING,
            expiresAt: { $lt: cutoff },
          },
        },
      },
      { $set: { [`${path}.$[late].status`]: status.EXPIRED } },
      { arrayFilters: [late] },
    );
    return result.modifiedCount;
  }

  /**
   * The invited users whose referral matches `qualifies` and meets every
   * condition, read in one aggregation: one `$lookup` per condition (each on
   * an indexed field), and a referral failing any is left out.
   */
  private async referralsWhere(
    path: 'friendReferrals' | 'businessReferrals',
    idField: 'friendUserId' | 'businessUserId',
    qualifies: Record<string, unknown>,
    conditions: readonly ReferralCondition[],
  ): Promise<string[]> {
    const elem = Object.fromEntries(
      Object.entries(qualifies).map(([key, value]) => [`${path}.${key}`, value]),
    );
    const checks = conditions.flatMap((condition, i): PipelineStage[] => {
      const atLeast = condition.atLeast ?? 1;
      return [
        {
          $lookup: {
            from: condition.from,
            localField: condition.localField,
            foreignField: condition.foreignField,
            ...(condition.let ? { let: condition.let } : {}),
            pipeline: [{ $match: condition.match }, { $limit: atLeast }, { $project: { _id: 1 } }],
            as: `met${i}`,
          },
        },
        { $match: { [`met${i}.${atLeast - 1}`]: { $exists: condition.present ?? true } } },
      ];
    });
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
            { code: credit.code, params: { orders: credit.orders } },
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
