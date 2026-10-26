import {
  parseSocialPostLink,
  REVIEWABLE_ORDER_STATUSES,
  SocialPostKind,
  SocialPostRefusalReason,
  SocialPostStatus,
} from '@foodwaste/shared';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { appError } from '../common/errors';
import { isDuplicateKeyError } from '../common/utils/mongo.utils';
import {
  Establishment,
  type EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import { REVIEW_POINTS } from '../loyalty/constants/review-points';
import { SOCIAL_POST_POINTS } from '../loyalty/constants/social-post-points';
import { LoyaltyService } from '../loyalty/loyalty.service';
import type { LoyaltyAccountDocument } from '../loyalty/schemas/loyalty-account.schema';
import { GamificationService } from '../loyalty/services/gamification.service';
import {
  noticeLocale,
  socialPostApprovedCopy,
  socialPostRefusedCopy,
} from '../notifications/i18n/notification-copy';
import { NotificationService } from '../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../notifications/types/notification.types';
import { Order, type OrderDocument } from '../orders/schemas/order.schema';
import { User, type UserDocument } from '../users/schemas/user.schema';
import type {
  SocialPostBoxDto,
  SocialPostClaimViewDto,
  SocialPostQueueItemDto,
} from './dto/social-post.dto';
import { SocialPostClaim, type SocialPostClaimDocument } from './schemas/social-post-claim.schema';

/**
 * How many of a customer's latest orders are read to find the last bag they
 * received. Orders are read newest-created first and a bag is received within
 * hours of its order, so the latest received is among the first few; ten
 * leaves room for a run of cancelled or unpaid orders after it.
 */
const RECENT_ORDERS_READ = 10;

/** What each way of reviewing a bag earns, sent so the apps keep no copy. */
const reviewPoints = (): { video: number; photo: number; review: number } => ({
  ...SOCIAL_POST_POINTS,
  review: REVIEW_POINTS,
});

/** What the box reads of an order. */
interface ReceivedOrder {
  _id: Types.ObjectId;
  orderNumber: string;
  establishmentId: Types.ObjectId;
  status: string;
  pickedUpAt?: Date;
  deliveredAt?: Date;
  completedAt?: Date;
  createdAt: Date;
}

type ClaimRow = SocialPostClaim & { _id: Types.ObjectId };

/** When the bag reached the customer: picked up, delivered, or (settled pickup) completed. */
const receivedAt = (order: ReceivedOrder): Date =>
  order.pickedUpAt ?? order.deliveredAt ?? order.completedAt ?? order.createdAt;

const claimView = (claim: ClaimRow): SocialPostClaimViewDto => ({
  id: claim._id.toHexString(),
  kind: claim.kind,
  url: claim.url,
  status: claim.status,
  approvedKind: claim.approvedKind ?? null,
  pointsAwarded: claim.pointsAwarded ?? null,
  refusalReason: claim.refusalReason ?? null,
  createdAt: claim.createdAt.toISOString(),
  decidedAt: claim.decidedAt ? claim.decidedAt.toISOString() : null,
});

/**
 * Points for posting about a saved bag (`.claude/work/social-post-points.md`).
 *
 * The customer has one link box: the latest bag they received (picked up or
 * delivered). It is open until they send a link for it; a refused link opens
 * it again; their next bag moves it to the new order. An admin or moderator
 * approves a link (the points are added in the same transaction) or refuses
 * it with a reason, and the customer gets a push either way.
 */
@Injectable()
export class SocialPostsService {
  private readonly logger = new Logger(SocialPostsService.name);

  constructor(
    @InjectModel(SocialPostClaim.name)
    private readonly claimModel: Model<SocialPostClaimDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly gamificationService: GamificationService,
    private readonly loyaltyService: LoyaltyService,
    private readonly notificationService: NotificationService,
  ) {}

  /** The customer's link box. */
  async getBox(userId: string): Promise<SocialPostBoxDto> {
    const points = reviewPoints();
    const order = await this.latestReceivedOrder(userId);
    if (order === null) {
      return { order: null, open: false, claim: null, points };
    }
    const [claim, establishment] = await Promise.all([
      this.claimModel
        .findOne({ orderId: order._id })
        .sort({ createdAt: -1 })
        .lean<ClaimRow>()
        .exec(),
      this.establishmentModel
        .findById(order.establishmentId)
        .select('name')
        .lean<{ name?: string }>()
        .exec(),
    ]);
    return {
      order: {
        id: order._id.toHexString(),
        orderNumber: order.orderNumber,
        establishmentId: order.establishmentId.toHexString(),
        establishmentName: establishment?.name ?? '',
        receivedAt: receivedAt(order).toISOString(),
      },
      open: claim === null || claim.status === SocialPostStatus.REFUSED,
      claim: claim ? claimView(claim) : null,
      points,
    };
  }

  /**
   * Sends a link for the customer's latest bag. Refused, with a code, when the
   * link is not a post on one of our platforms, the tags are not confirmed,
   * the order is not the latest bag, or a live link exists for the bag or the
   * post. The two "already" cases are decided by the partial unique indexes,
   * so two requests at once cannot both get through.
   */
  async submit(
    userId: string,
    input: { orderId: string; kind: SocialPostKind; url: string; tagsConfirmed: boolean },
  ): Promise<SocialPostClaimViewDto> {
    const link = parseSocialPostLink(input.url);
    if (link === null) {
      throw new BadRequestException(appError('SOCIAL_POST_LINK_INVALID'));
    }
    if (!input.tagsConfirmed) {
      throw new BadRequestException(appError('SOCIAL_POST_TAGS_NOT_CONFIRMED'));
    }
    const order = await this.latestReceivedOrder(userId);
    if (order?._id.toHexString() !== input.orderId) {
      throw new ConflictException(appError('SOCIAL_POST_NOT_OPEN'));
    }

    try {
      const created = await this.claimModel.create({
        userId: new Types.ObjectId(userId),
        orderId: order._id,
        establishmentId: order.establishmentId,
        kind: input.kind,
        url: link.url,
        urlKey: link.key,
        platform: link.platform,
        status: SocialPostStatus.PENDING,
        live: true,
      });
      return claimView(created.toObject() as ClaimRow);
    } catch (err) {
      if (!isDuplicateKeyError(err)) {
        throw err;
      }
      const onOrder = (err as { keyPattern?: Record<string, unknown> }).keyPattern?.['orderId'];
      throw new ConflictException(
        appError(onOrder !== undefined ? 'SOCIAL_POST_ALREADY_SENT' : 'SOCIAL_POST_LINK_USED'),
      );
    }
  }

  /** The moderation queue: pending oldest first, decided newest first; and the points per kind. */
  async queue(query: { status?: SocialPostStatus; page?: number; limit?: number }): Promise<{
    items: SocialPostQueueItemDto[];
    total: number;
    page: number;
    limit: number;
    points: { video: number; photo: number; review: number };
  }> {
    const status = query.status ?? SocialPostStatus.PENDING;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const filter = { status };
    const [rows, total] = await Promise.all([
      this.claimModel
        .find(filter)
        .sort(status === SocialPostStatus.PENDING ? { createdAt: 1 } : { decidedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<ClaimRow[]>()
        .exec(),
      this.claimModel.countDocuments(filter).exec(),
    ]);

    // One read per collection for the page, not one per row.
    const [users, orders, establishments] = await Promise.all([
      this.userModel
        .find({ _id: { $in: rows.map(r => r.userId) } })
        .select('firstName lastName')
        .lean<Array<{ _id: Types.ObjectId; firstName?: string; lastName?: string }>>()
        .exec(),
      this.orderModel
        .find({ _id: { $in: rows.map(r => r.orderId) } })
        .select('orderNumber pickedUpAt deliveredAt completedAt createdAt')
        .lean<ReceivedOrder[]>()
        .exec(),
      this.establishmentModel
        .find({ _id: { $in: rows.map(r => r.establishmentId) } })
        .select('name')
        .lean<Array<{ _id: Types.ObjectId; name?: string }>>()
        .exec(),
    ]);
    const byId = <T extends { _id: Types.ObjectId }>(list: T[]) =>
      new Map(list.map(item => [item._id.toHexString(), item]));
    const userById = byId(users);
    const orderById = byId(orders);
    const establishmentById = byId(establishments);

    const items = rows.map(row => {
      const user = userById.get(row.userId.toHexString());
      const order = orderById.get(row.orderId.toHexString());
      return {
        ...claimView(row),
        userId: row.userId.toHexString(),
        customerName: [user?.firstName, user?.lastName ? `${user.lastName.charAt(0)}.` : '']
          .filter(Boolean)
          .join(' '),
        orderId: row.orderId.toHexString(),
        orderNumber: order?.orderNumber ?? '',
        establishmentName: establishmentById.get(row.establishmentId.toHexString())?.name ?? '',
        receivedAt: order ? receivedAt(order).toISOString() : null,
        platform: row.platform,
      };
    });
    return { items, total, page, limit, points: reviewPoints() };
  }

  /**
   * Approves a pending link as `kind` and adds its points, in one transaction:
   * the decision and the points commit together or not at all. A second
   * approval finds nothing pending and changes nothing. An order refunded or
   * cancelled since the link was sent earns nothing.
   */
  async approve(
    claimId: string,
    moderatorId: string,
    kind: SocialPostKind,
  ): Promise<SocialPostClaimViewDto> {
    const points = SOCIAL_POST_POINTS[kind];
    const session = await this.claimModel.db.startSession();
    let committed: { claim: ClaimRow; account: LoyaltyAccountDocument };
    try {
      committed = await session.withTransaction(async () => {
        const claim = await this.claimModel
          .findOneAndUpdate(
            { _id: new Types.ObjectId(claimId), status: SocialPostStatus.PENDING },
            {
              $set: {
                status: SocialPostStatus.APPROVED,
                approvedKind: kind,
                pointsAwarded: points,
                decidedBy: new Types.ObjectId(moderatorId),
                decidedAt: new Date(),
              },
            },
            { new: true, session },
          )
          .lean<ClaimRow>()
          .exec();
        if (claim === null) {
          return this.throwNotPending(claimId);
        }
        const order = await this.orderModel
          .findById(claim.orderId)
          .select('status')
          .session(session)
          .lean<{ status: string }>()
          .exec();
        if (!order || !(REVIEWABLE_ORDER_STATUSES as readonly string[]).includes(order.status)) {
          throw new ConflictException(appError('SOCIAL_POST_ORDER_NOT_ELIGIBLE'));
        }
        const award = await this.gamificationService.awardSocialPostPoints(
          claim.userId.toHexString(),
          claim.orderId.toHexString(),
          kind,
          session,
        );
        if (award === null) {
          throw new ConflictException(appError('SOCIAL_POST_ALREADY_PAID'));
        }
        return { claim, account: award.account };
      });
    } finally {
      await session.endSession();
    }

    // Committed. Badges, the leaderboard and the push live outside MongoDB.
    const { claim, account } = committed;
    await this.loyaltyService.afterPointsCredited(claim.userId.toHexString(), account);
    await this.notifyDecision(claim, { approved: true, kind, points });
    return claimView(claim);
  }

  /** Refuses a pending link with a reason; the bag's link box opens again. */
  async refuse(
    claimId: string,
    moderatorId: string,
    reason: SocialPostRefusalReason,
  ): Promise<SocialPostClaimViewDto> {
    const claim = await this.claimModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(claimId), status: SocialPostStatus.PENDING },
        {
          $set: {
            status: SocialPostStatus.REFUSED,
            refusalReason: reason,
            decidedBy: new Types.ObjectId(moderatorId),
            decidedAt: new Date(),
          },
          $unset: { live: '' },
        },
        { new: true },
      )
      .lean<ClaimRow>()
      .exec();
    if (claim === null) {
      return this.throwNotPending(claimId);
    }
    await this.notifyDecision(claim, { approved: false, reason });
    return claimView(claim);
  }

  /** The latest bag the customer received, or null. */
  private async latestReceivedOrder(userId: string): Promise<ReceivedOrder | null> {
    const orders = await this.orderModel
      .find({
        customerId: new Types.ObjectId(userId),
        status: { $in: REVIEWABLE_ORDER_STATUSES },
      })
      .select('orderNumber establishmentId status pickedUpAt deliveredAt completedAt createdAt')
      .sort({ createdAt: -1 })
      .limit(RECENT_ORDERS_READ)
      .lean<ReceivedOrder[]>()
      .exec();
    let latest: ReceivedOrder | null = null;
    for (const order of orders) {
      if (latest === null || receivedAt(order) > receivedAt(latest)) {
        latest = order;
      }
    }
    return latest;
  }

  /** Why nothing pending matched: no such claim (404), or already decided (409). */
  private async throwNotPending(claimId: string): Promise<never> {
    const exists = await this.claimModel.exists({ _id: new Types.ObjectId(claimId) });
    throw exists
      ? new ConflictException(appError('SOCIAL_POST_ALREADY_DECIDED'))
      : new NotFoundException(appError('SOCIAL_POST_NOT_FOUND'));
  }

  /** Tells the customer, in their language. Never throws: the decision stands. */
  private async notifyDecision(
    claim: ClaimRow,
    decision:
      | { approved: true; kind: SocialPostKind; points: number }
      | { approved: false; reason: SocialPostRefusalReason },
  ): Promise<void> {
    try {
      const [user, establishment] = await Promise.all([
        this.userModel
          .findById(claim.userId)
          .select('preferences.language')
          .lean<{ preferences?: { language?: string } }>()
          .exec(),
        this.establishmentModel
          .findById(claim.establishmentId)
          .select('name')
          .lean<{ name?: string }>()
          .exec(),
      ]);
      const locale = noticeLocale(user?.preferences?.language);
      const shop = establishment?.name ?? '';
      const copy = decision.approved
        ? socialPostApprovedCopy(locale, { points: decision.points, kind: decision.kind, shop })
        : socialPostRefusedCopy(locale, { reason: decision.reason, shop });
      await this.notificationService.sendNotification({
        type: NotificationType.PUSH,
        trigger: NotificationTrigger.SOCIAL_POST_DECIDED,
        target: { userId: claim.userId.toHexString() },
        payload: {
          title: copy.title,
          body: copy.body,
          // `trigger` is what the app routes a tap by (navigateFromNotification).
          data: {
            type: 'social_post_decided',
            trigger: NotificationTrigger.SOCIAL_POST_DECIDED,
            claimId: claim._id.toHexString(),
            status: decision.approved ? SocialPostStatus.APPROVED : SocialPostStatus.REFUSED,
          },
        },
        priority: NotificationPriority.MEDIUM,
      });
    } catch (err) {
      this.logger.error(
        `Social post decision push failed for claim ${claim._id.toHexString()}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
