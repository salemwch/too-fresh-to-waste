import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { ReviewOwnerNotifier } from '../reviews/review-owner-notifier.service';
import { ReviewDocument } from '../reviews/schemas/review.schema';

// Event payload interfaces for type safety
export interface ReviewCreatedEvent {
  review: ReviewDocument;
  establishmentId: string;
  reviewerId: string;
  isFirstReview?: boolean;
  metadata?: {
    source?: 'web' | 'mobile' | 'api';
    userAgent?: string;
    ipAddress?: string;
    timestamp: Date;
  };
}

export interface ReviewDeletedEvent {
  reviewId: string;
  establishmentId: string;
  reviewerId: string;
  deletedBy: string;
  deletionReason: string;
  softDelete: boolean;
  metadata?: {
    originalData: Partial<ReviewDocument>;
    cascadeOperations?: string[];
    timestamp: Date;
  };
}

export interface ReviewModeratedEvent {
  reviewId: string;
  moderatorId?: string;
  previousStatus?: string;
  newStatus?: string;
  reason?: string;
}

/**
 * Tells the merchant when a review goes public (`ReviewOwnerNotifier`,
 * which reads the status from MongoDB and announces a review once): when a
 * review is written, since a review is stars and highlights with no text to
 * moderate and is public at once (owner, 2026-10-24), and after a
 * moderator's decision. A deleted review needs nothing here:
 * `ReviewsService` recomputes the establishment's stats in the deletion's
 * own transaction.
 *
 * This listener used to queue a content pass (word filter, sentiment,
 * keywords) on `review-processing`; with no text there is nothing to pass
 * over, and the queue is gone. Before that it queued notification jobs,
 * analytics jobs and cache writes that nothing ran.
 * `queue-job-handlers.spec.ts` fails on any job queued without a handler.
 *
 * `review.updated`, `review.deleted` and `review.analyzed` have no handler:
 * reviews are no longer edited (`PATCH /reviews/:id` is gone), a deletion's
 * stats are recomputed in its own transaction, and nothing produces
 * `review.analyzed` since structured reviews (2026-10-24).
 */
@Injectable()
export class ReviewEventListener {
  private readonly logger = new Logger(ReviewEventListener.name);

  constructor(private readonly ownerNotifier: ReviewOwnerNotifier) {}

  // ==================== REVIEW CREATED ====================

  @OnEvent('review.created')
  async handleReviewCreatedEventLegacy(payload: ReviewCreatedEvent): Promise<void> {
    try {
      await this.processReviewCreated(payload);
    } catch (error) {
      this.logger.error('[Legacy] Failed to process review created event:', error);
    }
  }

  private async processReviewCreated(payload: ReviewCreatedEvent): Promise<void> {
    if (!this.validateReviewCreatedPayload(payload)) {
      this.logger.error('Invalid review created event payload');
      return;
    }

    // Public at once; the notifier acts on the status stored now.
    await this.ownerNotifier.notifyIfPublic(payload.review._id.toString());
  }

  // ==================== REVIEW MODERATED ====================

  @OnEvent('review.moderated')
  async handleReviewModeratedEventLegacy(payload: ReviewModeratedEvent): Promise<void> {
    try {
      await this.processReviewModerated(payload);
    } catch (error) {
      this.logger.error('[Legacy] Failed to process review moderated event:', error);
    }
  }

  private async processReviewModerated(
    payload: ReviewModeratedEvent | null | undefined,
  ): Promise<void> {
    if (typeof payload?.reviewId !== 'string') {
      this.logger.error('Invalid review moderated event payload');
      return;
    }
    // Whatever the event says, the notifier acts on the status stored now.
    await this.ownerNotifier.notifyIfPublic(payload.reviewId);
  }

  // ==================== HELPERS ====================

  private validateReviewCreatedPayload(payload: ReviewCreatedEvent | null | undefined): boolean {
    return (
      payload?.review?._id !== null &&
      payload?.review?._id !== undefined &&
      payload.establishmentId !== null &&
      payload.establishmentId !== undefined &&
      payload.reviewerId !== null &&
      payload.reviewerId !== undefined
    );
  }
}
