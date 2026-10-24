import { RabbitSubscribe, Nack } from '@golevelup/nestjs-rabbitmq';
import { InjectQueue } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Queue } from 'bull';
// plainToClass import removed - not currently used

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

export interface ReviewUpdatedEvent {
  review: ReviewDocument;
  previousData: Partial<ReviewDocument>;
  updatedFields: string[];
  updatedBy: string;
  updateReason?: string;
  metadata?: {
    updateType: 'content' | 'status' | 'moderation' | 'admin';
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
  status: string;
  reason?: string;
}

export interface ReviewAnalyzedEvent {
  reviewId: string;
  sentiment: string;
  qualityScore: number;
  keywords?: string[];
}

/**
 * Turns review events into the background work a processor actually runs.
 *
 * Only the content pass is real work: `process` on `review-processing`
 * (moderation, sentiment, establishment metrics) when a review is created, and
 * again when its text or rating changes. A deleted review needs nothing here:
 * `ReviewsService` recomputes the establishment's stats in the deletion's
 * own transaction.
 *
 * This listener used to queue more: notification jobs on a queue no processor
 * consumes (they waited in Redis for ever), analytics jobs no handler knew
 * (each failed and was retried), a write-only review cache and an
 * `event-retry` job nothing ran. None of it reached anyone; review
 * notifications to merchants are not built. `queue-job-handlers.spec.ts`
 * fails on any job queued without a handler.
 *
 * Every event keeps its subscription (RabbitMQ when the event is routed there,
 * EventEmitter2 otherwise), so a durable queue is always drained.
 */
@Injectable()
export class ReviewEventListener {
  private readonly logger = new Logger(ReviewEventListener.name);

  constructor(@InjectQueue('review-processing') private readonly reviewQueue: Queue) {}

  // ==================== REVIEW CREATED ====================

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'review.created',
    queue: 'foodwaste.reviews.created',
    queueOptions: {
      durable: true,
      deadLetterExchange: 'foodwaste.events.dlx',
      messageTtl: 86400000, // 24 hours
    },
  })
  async handleReviewCreatedEventRabbitMQ(payload: unknown): Promise<void | Nack> {
    try {
      await this.processReviewCreated(payload as ReviewCreatedEvent);
    } catch (error) {
      this.logger.error('[RabbitMQ] Failed to process review created event:', error);
      // The payload is valid but the job could not be queued: try again.
      return new Nack(true);
    }
  }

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

    await this.reviewQueue.add(
      'process',
      {
        reviewId: payload.review._id.toString(),
        action: 'create',
        metadata: {
          priority: 'high',
          source: payload.metadata?.source ?? 'unknown',
        },
      },
      {
        priority: payload.isFirstReview === true ? 1 : 5, // First reviews get higher priority
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
      },
    );
  }

  // ==================== REVIEW UPDATED ====================

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'review.updated',
    queue: 'foodwaste.reviews.updated',
    queueOptions: {
      durable: true,
      deadLetterExchange: 'foodwaste.events.dlx',
      messageTtl: 86400000, // 24 hours
    },
  })
  async handleReviewUpdatedEventRabbitMQ(payload: unknown): Promise<void | Nack> {
    try {
      await this.processReviewUpdated(payload as ReviewUpdatedEvent);
    } catch (error) {
      this.logger.error('[RabbitMQ] Failed to process review updated event:', error);
      return new Nack(true);
    }
  }

  @OnEvent('review.updated')
  async handleReviewUpdatedEventLegacy(payload: ReviewUpdatedEvent): Promise<void> {
    try {
      await this.processReviewUpdated(payload);
    } catch (error) {
      this.logger.error('[Legacy] Failed to process review updated event:', error);
    }
  }

  private async processReviewUpdated(payload: ReviewUpdatedEvent): Promise<void> {
    if (!this.validateReviewUpdatedPayload(payload)) {
      this.logger.error('Invalid review updated event payload');
      return;
    }
    if (!this.determineReprocessingNeeds(payload.updatedFields)) {
      return;
    }

    await this.reviewQueue.add(
      'process',
      {
        reviewId: payload.review._id.toString(),
        action: 'update',
        metadata: {
          updatedFields: payload.updatedFields,
          updateType: payload.metadata?.updateType,
        },
      },
      {
        // Text changes are re-moderated, so they go first.
        priority: this.determineRemoderationNeeds(payload.updatedFields) ? 2 : 7,
        attempts: 3,
      },
    );
  }

  // ==================== DELETED, MODERATED, ANALYZED: nothing to queue ====================

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'review.deleted',
    queue: 'foodwaste.reviews.deleted',
    queueOptions: {
      durable: true,
      deadLetterExchange: 'foodwaste.events.dlx',
      messageTtl: 86400000, // 24 hours
    },
  })
  handleReviewDeletedEventRabbitMQ(_payload: unknown): void {
    // Stats were recomputed in the deletion's transaction.
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'review.moderated',
    queue: 'foodwaste.reviews.moderated',
    queueOptions: {
      durable: true,
      deadLetterExchange: 'foodwaste.events.dlx',
      messageTtl: 86400000, // 24 hours
    },
  })
  handleReviewModeratedEventRabbitMQ(_payload: unknown): void {
    // Nothing consumes a moderation outcome yet.
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'review.analyzed',
    queue: 'foodwaste.reviews.analyzed',
    queueOptions: {
      durable: true,
      deadLetterExchange: 'foodwaste.events.dlx',
      messageTtl: 86400000, // 24 hours
    },
  })
  handleReviewAnalyzedEventRabbitMQ(_payload: unknown): void {
    // Nothing consumes an analysis outcome yet.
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

  private validateReviewUpdatedPayload(payload: ReviewUpdatedEvent | null | undefined): boolean {
    return (
      payload?.review?._id !== null &&
      payload?.review?._id !== undefined &&
      Array.isArray(payload.updatedFields) &&
      payload.updatedFields.length > 0 &&
      payload.updatedBy !== null &&
      payload.updatedBy !== undefined
    );
  }

  private determineReprocessingNeeds(updatedFields: string[]): boolean {
    const reprocessingFields = ['comment', 'title', 'overallRating', 'detailedRatings'];
    return updatedFields.some(field => reprocessingFields.includes(field));
  }

  private determineRemoderationNeeds(updatedFields: string[]): boolean {
    const moderationFields = ['comment', 'title', 'images'];
    return updatedFields.some(field => moderationFields.includes(field));
  }
}
