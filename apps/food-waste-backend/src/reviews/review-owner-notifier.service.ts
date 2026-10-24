import { UserRole, UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  Establishment,
  EstablishmentDocument,
} from '../establishments/schemas/establishment.schema';
import { newReviewCopy, noticeLocale } from '../notifications/i18n/notification-copy';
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
 * existed (those carry no `ownerNotifiedAt`), is not announced as new.
 */
export const NEW_REVIEW_NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** A rating at or below this reaches the merchant as high priority. */
const LOW_RATING = 2;

interface ClaimedReview {
  _id: Types.ObjectId;
  establishmentId: Types.ObjectId;
  overallRating: number;
  tags?: string[];
  comment?: string | null;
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
 * comment as an excerpt (an old review a moderator approves inside the window). The review
 * is claimed first with one atomic update on `ownerNotifiedAt`, so it is
 * announced at most once however many of those paths run, in whatever order,
 * on however many workers. A pending, rejected,
 * flagged, hidden or deleted review is never claimed.
 *
 * The user's email preference still applies (`NEW_REVIEW` is not an account
 * notice), and the email service skips closed accounts.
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
  ) {}

  /** True when this call claimed the review and queued its notices. */
  async notifyIfPublic(reviewId: string, now: Date = new Date()): Promise<boolean> {
    if (!Types.ObjectId.isValid(reviewId)) {
      return false;
    }
    const review = await this.reviewModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(reviewId),
          status: ReviewStatus.APPROVED,
          isDeleted: { $ne: true },
          // Matches a missing field as well as null.
          ownerNotifiedAt: null,
          createdAt: { $gte: new Date(now.getTime() - NEW_REVIEW_NOTICE_WINDOW_MS) },
        },
        { $set: { ownerNotifiedAt: now } },
        {
          new: true,
          // Bookkeeping, not an edit of the review.
          timestamps: false,
          projection: { establishmentId: 1, overallRating: 1, tags: 1, comment: 1 },
        },
      )
      .lean<ClaimedReview>()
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
      return true;
    }

    const recipients = await this.userModel
      .find({
        status: UserStatus.ACTIVE,
        $or: [
          ...(establishment.ownerId ? [{ _id: establishment.ownerId }] : []),
          { role: UserRole.LOCATION_MANAGER, assignedEstablishmentId: establishment._id },
        ],
      })
      .select('preferences.language')
      .lean<Recipient[]>()
      .exec();

    const clickAction = this.reviewsPageUrl();
    const highlights = highlightsOf(review.tags);
    for (const recipient of recipients) {
      const copy = newReviewCopy(noticeLocale(recipient.preferences?.language), {
        name: establishment.name,
        rating: review.overallRating,
        highlights,
        comment: review.comment ?? null,
      });
      // Never throws: a failure to enqueue is logged by the service.
      await this.notificationService.queueNotification({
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
            reviewId: review._id.toString(),
            establishmentId: establishment._id.toString(),
            rating: review.overallRating,
          },
        },
        priority:
          review.overallRating <= LOW_RATING
            ? NotificationPriority.HIGH
            : NotificationPriority.MEDIUM,
      });
    }
    return true;
  }

  /**
   * The web merchant reviews page, where the owner reads it. Without the
   * locale, which the web adds on arrival; no button when the web URL is not
   * configured.
   */
  private reviewsPageUrl(): string | undefined {
    const base = this.configService.get<string>('WEB_FRONTEND_URL')?.trim().replace(/\/+$/u, '');
    return base ? `${base}/merchant/reviews` : undefined;
  }
}
