import { UserRole, UserStatus } from '@foodwaste/shared';
import { InjectQueue } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bull';
import { FilterQuery, Model, Types } from 'mongoose';

import type { AppLocale } from '../common/i18n/request-locale';
import { nextSweepAt } from '../common/utils/sweep-backoff.util';
import { websiteLink } from '../common/utils/website-link';

import {
  Establishment,
  EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import { newReviewCopy, noticeLocale } from '../notifications/i18n/notification-copy';
import {
  NOTIFICATION_QUEUE,
  OWED_NOTICE_JOB_OPTIONS,
  PERMANENT_NOTIFICATION_FAILURES,
} from '../notifications/notifications.constants';
import { NotificationService } from '../notifications/services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
} from '../notifications/types/notification.types';
import { User, UserDocument } from '../users/schemas/user.schema';

import { Review, ReviewDocument, ReviewStatus } from './schemas/review.schema';
import { highlightsOf } from './utils/review-highlights';

/**
 * A review approved later than this after it was written is not news: a
 * flagged review restored months on, or one written before these notices
 * existed (those carry no `ownerNotifiedAt`), is not announced as new. The
 * same bound ends an owed notice: one that could not go out within it is
 * dropped, never sent late.
 */
export const NEW_REVIEW_NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The job, on the notifications queue, that delivers one review's notice. */
export const REVIEW_OWNER_NOTICE_JOB = 'review-owner-notice';

/**
 * How long a fresh claim is left to its own job before the sweep queues it
 * again. A job normally runs within seconds and spends about half a minute on
 * its retries; past this, it was lost (Redis down at the enqueue, a crash
 * before it, Redis losing its data) or ran out of attempts.
 */
export const REVIEW_OWNER_NOTICE_GRACE_MS = 5 * 60 * 1000;

/** Owed notices queued per sweep; the next sweep takes the rest. */
const SWEEP_BATCH = 100;

/**
 * The longest a notice the sweep queued waits before it is queued again. The
 * wait starts at the grace and doubles; six hours keeps a notice that fails
 * for days tried four times a day inside its window.
 */
export const REVIEW_OWNER_NOTICE_MAX_SWEEP_WAIT_MS = 6 * 60 * 60 * 1000;

/** A rating at or below this reaches the merchant as high priority. */
const LOW_RATING = 2;

export interface ReviewOwnerNoticeJob {
  reviewId: string;
}

/** One job per review: a second enqueue while it exists is a no-op. Hyphens only (Bull, Resend). */
export const reviewOwnerNoticeJobId = (reviewId: string): string => `review-owner-${reviewId}`;

interface OwedReview {
  _id: Types.ObjectId;
  establishmentId: Types.ObjectId;
  overallRating: number;
  tags?: string[];
  comment?: string | null;
  ownerNoticeSentTo?: Types.ObjectId[];
}

interface SweptNotice {
  _id: Types.ObjectId;
  ownerNoticeSweptCount?: number;
  ownerNoticeNextSweepAt?: Date | null;
}

interface Recipient {
  _id: Types.ObjectId;
  preferences?: { language?: string };
}

/**
 * Tells an establishment's owner, and any location manager assigned to it,
 * that a customer's review has gone public. By email: merchants work in the
 * web dashboard, which registers no push device.
 *
 * Called wherever a review can become APPROVED, both from
 * `ReviewEventListener`: when a review is written (it is public at once,
 * there being no text to moderate) and after a moderator's decision. The
 * email quotes the review by the rule the apps use (`reviewQuote`): the sentence
 * written from the rating and the highlights in the recipient's language, or,
 * for a review from before structured reviews with no highlight, its stored
 * comment as an excerpt (an old review a moderator approves inside the window).
 *
 * At least once, sent once. The review is claimed with one atomic update that
 * stamps `ownerNotifiedAt` and marks the notice owed (`ownerNoticePending`),
 * so it is claimed once however many paths run, in whatever order, on however
 * many workers. One job per review (`reviewOwnerNoticeJobId`) delivers it and
 * clears the owed mark; a job lost to a failed enqueue, a crash or Redis is
 * queued again by `sendOwed`, the five-minute sweep. A recipient is mailed
 * under a stable provider idempotency key and recorded once the provider
 * accepted, so a retry mails only who is left. The one duplicate left is an
 * email accepted whose record was then lost, retried more than 24 hours
 * later (Resend keeps an idempotency key for 24 hours).
 *
 * A pending, rejected, flagged, hidden or deleted review is never claimed, and
 * an owed notice waits while its review is not public. The user's email
 * preference still applies (`NEW_REVIEW` is not an account notice), and the
 * email service skips closed accounts.
 */
@Injectable()
export class ReviewOwnerNotifier {
  private readonly logger = new Logger(ReviewOwnerNotifier.name);

  constructor(
    @InjectModel(Review.name) private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
    @InjectQueue(NOTIFICATION_QUEUE) private readonly noticeQueue: Queue<ReviewOwnerNoticeJob>,
  ) {}

  /**
   * Claims a public review's notice and queues its delivery. True when this
   * call claimed it, whether or not the enqueue succeeded: a claimed notice is
   * owed in MongoDB, and the sweep queues it if this enqueue did not.
   */
  async notifyIfPublic(reviewId: string, now: Date = new Date()): Promise<boolean> {
    if (!Types.ObjectId.isValid(reviewId)) {
      return false;
    }
    const claimed = await this.reviewModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(reviewId),
          status: ReviewStatus.APPROVED,
          isDeleted: { $ne: true },
          // Matches a missing field as well as null.
          ownerNotifiedAt: null,
          createdAt: { $gte: new Date(now.getTime() - NEW_REVIEW_NOTICE_WINDOW_MS) },
        },
        { $set: { ownerNotifiedAt: now, ownerNoticePending: true } },
        {
          // Bookkeeping, not an edit of the review.
          timestamps: false,
          projection: { _id: 1 },
        },
      )
      .lean()
      .exec();
    if (!claimed) {
      return false;
    }
    await this.enqueue(reviewId);
    return true;
  }

  /**
   * Sends the review's owed notice to every recipient not yet handled, then
   * marks it sent. False when nothing is owed now: already sent, never
   * claimed, not public at the moment, or past the window.
   *
   * Throws when a recipient's email failed for a reason a retry can change
   * (the provider is down), after recording who was handled: the job retries,
   * and the sweep queues it again once its attempts run out.
   */
  async deliver(reviewId: string, now: Date = new Date()): Promise<boolean> {
    if (!Types.ObjectId.isValid(reviewId)) {
      return false;
    }
    const _id = new Types.ObjectId(reviewId);
    const review = await this.reviewModel
      .findOne({ _id, ...this.owedFilter(now) })
      .select('establishmentId overallRating tags comment ownerNoticeSentTo')
      .lean<OwedReview>()
      .exec();
    if (!review) {
      return false;
    }

    const establishment = await this.establishmentModel
      .findById(review.establishmentId)
      .select('name ownerId')
      .lean<{ _id: Types.ObjectId; name: string; ownerId?: Types.ObjectId }>()
      .exec();
    if (!establishment) {
      this.logger.warn(`Review ${reviewId}: establishment not found, nobody to notify`);
      await this.markSent(_id, now);
      return true;
    }

    const recipients = await this.userModel
      .find({
        status: UserStatus.ACTIVE,
        _id: { $nin: review.ownerNoticeSentTo ?? [] },
        $or: [
          ...(establishment.ownerId ? [{ _id: establishment.ownerId }] : []),
          { role: UserRole.LOCATION_MANAGER, assignedEstablishmentId: establishment._id },
        ],
      })
      .select('preferences.language')
      .lean<Recipient[]>()
      .exec();

    const highlights = highlightsOf(review.tags);
    let failed = 0;
    for (const recipient of recipients) {
      const locale = noticeLocale(recipient.preferences?.language);
      const clickAction = this.reviewsPageUrl(locale);
      const copy = newReviewCopy(locale, {
        name: establishment.name,
        rating: review.overallRating,
        highlights,
        comment: review.comment ?? null,
      });
      // Never throws; reports the provider's answer.
      const result = await this.notificationService.sendNotification({
        type: 'email',
        trigger: NotificationTrigger.NEW_REVIEW,
        target: {
          userId: recipient._id.toString(),
          establishmentId: establishment._id.toString(),
        },
        payload: {
          title: copy.title,
          body: copy.body,
          ...(clickAction ? { clickAction } : {}),
          data: {
            reviewId,
            establishmentId: establishment._id.toString(),
            rating: review.overallRating,
          },
        },
        priority:
          review.overallRating <= LOW_RATING
            ? NotificationPriority.HIGH
            : NotificationPriority.MEDIUM,
        // The same on every attempt and every job for this review and
        // recipient, so the provider drops a resend it already accepted.
        metadata: { idempotencyKey: `review-owner-${reviewId}-${recipient._id.toString()}` },
      });
      const handled =
        result.success ||
        (result.error !== undefined && PERMANENT_NOTIFICATION_FAILURES.has(result.error));
      if (!handled) {
        failed += 1;
        this.logger.warn(
          `Review ${reviewId}: new-review email to ${recipient._id.toString()} not sent, will retry: ${result.error ?? 'unknown'}`,
        );
        continue;
      }
      await this.reviewModel
        .updateOne(
          { _id },
          { $addToSet: { ownerNoticeSentTo: recipient._id } },
          { timestamps: false },
        )
        .exec();
    }

    if (failed > 0) {
      throw new Error(
        `Review ${reviewId}: ${failed} of ${recipients.length} new-review email(s) not sent`,
      );
    }
    await this.markSent(_id, now);
    return true;
  }

  /**
   * The catch-up: queues again every notice owed for longer than the grace,
   * at most SWEEP_BATCH. A notice whose job still waits, runs or backs off is
   * not queued twice (same job id). Drops an owed notice whose review left
   * the window. Returns how many it queued.
   *
   * Each notice it queues waits before it is taken again (`nextSweepAt`,
   * doubling from the grace), and a notice never swept is read first, oldest
   * claim first. So notices whose delivery fails every time cannot fill every
   * batch: a newer owed notice is reached by the next sweep.
   */
  async sendOwed(now: Date = new Date()): Promise<number> {
    const windowStart = new Date(now.getTime() - NEW_REVIEW_NOTICE_WINDOW_MS);
    const dropped = await this.reviewModel
      .updateMany(
        { ownerNoticePending: true, createdAt: { $lt: windowStart } },
        { $set: { ownerNoticePending: false } },
        { timestamps: false },
      )
      .exec();
    if (dropped.modifiedCount > 0) {
      this.logger.warn(
        `Dropped ${dropped.modifiedCount} new-review email(s) not sent within the 30-day window`,
      );
    }

    const owed = await this.reviewModel
      .find({
        ...this.owedFilter(now),
        ownerNotifiedAt: { $lte: new Date(now.getTime() - REVIEW_OWNER_NOTICE_GRACE_MS) },
        // Matches a missing field as well as null: never swept.
        $or: [{ ownerNoticeNextSweepAt: null }, { ownerNoticeNextSweepAt: { $lte: now } }],
      })
      // Never swept (null) sorts first.
      .sort({ ownerNoticeNextSweepAt: 1, ownerNotifiedAt: 1 })
      .limit(SWEEP_BATCH)
      .select('_id ownerNoticeSweptCount ownerNoticeNextSweepAt')
      .lean<SweptNotice[]>()
      .exec();

    let queued = 0;
    for (const notice of owed) {
      if (await this.enqueue(notice._id.toString())) {
        queued += 1;
        await this.deferNextSweep(notice, now);
      }
    }
    return queued;
  }

  /**
   * Steps a queued notice aside until its wait is over. Only from the state
   * this sweep read: two sweeps at once (the cron lock prevents it) count it
   * once.
   */
  private async deferNextSweep(notice: SweptNotice, now: Date): Promise<void> {
    const sweptCount = notice.ownerNoticeSweptCount ?? 0;
    await this.reviewModel
      .updateOne(
        {
          _id: notice._id,
          ownerNoticePending: true,
          ownerNoticeNextSweepAt: notice.ownerNoticeNextSweepAt ?? null,
        },
        {
          $set: {
            ownerNoticeSweptCount: sweptCount + 1,
            ownerNoticeNextSweepAt: nextSweepAt(
              sweptCount,
              now,
              REVIEW_OWNER_NOTICE_GRACE_MS,
              REVIEW_OWNER_NOTICE_MAX_SWEEP_WAIT_MS,
            ),
          },
        },
        { timestamps: false },
      )
      .exec();
  }

  /** Owed, public and inside the window. Served by the `owner_notice_pending` index. */
  private owedFilter(now: Date): FilterQuery<ReviewDocument> {
    return {
      ownerNoticePending: true,
      status: ReviewStatus.APPROVED,
      isDeleted: { $ne: true },
      createdAt: { $gte: new Date(now.getTime() - NEW_REVIEW_NOTICE_WINDOW_MS) },
    };
  }

  /** False when the queue is unreachable; the notice stays owed for the sweep. */
  private async enqueue(reviewId: string): Promise<boolean> {
    try {
      await this.noticeQueue.add(
        REVIEW_OWNER_NOTICE_JOB,
        { reviewId },
        { ...OWED_NOTICE_JOB_OPTIONS, jobId: reviewOwnerNoticeJobId(reviewId) },
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Review ${reviewId}: new-review email not queued, the sweep will: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  private async markSent(_id: Types.ObjectId, now: Date): Promise<void> {
    await this.reviewModel
      .updateOne(
        { _id, ownerNoticePending: true },
        { $set: { ownerNoticePending: false, ownerNoticeSentAt: now } },
        { timestamps: false },
      )
      .exec();
  }

  /**
   * The web merchant reviews page, where the reader reads it, in their
   * language; no button when the web URL is not configured.
   */
  private reviewsPageUrl(locale: AppLocale): string | undefined {
    const base = this.configService.get<string>('WEB_FRONTEND_URL')?.trim();
    return base ? websiteLink(base, locale, '/merchant/reviews') : undefined;
  }
}
