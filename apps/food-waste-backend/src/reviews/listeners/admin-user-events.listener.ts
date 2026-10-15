import { RabbitSubscribe, Nack } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { plainToClass } from 'class-transformer';
import { Model, Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import {
  Establishment,
  EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Review, ReviewDocument } from '../schemas/review.schema';
import { recomputeEstablishmentReviewStats } from '../utils/establishment-review-stats';

const CASCADE_DELETION_REASON = 'user_account_deleted';

@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger('ReviewsAdminUserEventsListener');

  constructor(
    @InjectModel(Review.name)
    private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(Establishment.name)
    private readonly establishmentModel: Model<EstablishmentDocument>,
  ) {}

  /**
   * Every shop the matching reviews belong to, read before they change, so
   * their ratings can be recomputed after: hiding or restoring a reviewer's
   * reviews moves `averageRating` and `totalReviews` like any other review
   * deletion does.
   */
  private async shopsOf(filter: Record<string, unknown>): Promise<string[]> {
    const ids: unknown[] = await this.reviewModel
      .distinct('establishmentId', filter)
      .setOptions({ includeDeleted: true });
    return ids.filter(id => id !== null && id !== undefined).map(id => String(id));
  }

  /** One shop failing to update must not stop the others. */
  private async refreshShops(shops: string[]): Promise<void> {
    for (const shop of shops) {
      try {
        await recomputeEstablishmentReviewStats(this.reviewModel, this.establishmentModel, shop);
      } catch (error) {
        this.logger.error(`Failed to refresh review stats for establishment ${shop}`, error);
      }
    }
  }

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.softDeleteUserReviews(event);
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.deleted',
    queue: 'foodwaste.reviews.user-deleted',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000,
      },
    },
  })
  async handleUserDeletedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserDeletedEvent, msg);
      await this.softDeleteUserReviews(event);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.deleted for reviews`, error);
      return new Nack(true);
    }
  }

  // ============================================
  // USER RESTORED HANDLERS
  // ============================================

  @OnEvent('admin.user.restored')
  async handleUserRestoredLegacy(event: AdminUserRestoredEvent): Promise<void> {
    await this.restoreCascadeDeletedReviews(event.userId);
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.restored',
    queue: 'foodwaste.reviews.user-restored',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000,
      },
    },
  })
  async handleUserRestoredRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(AdminUserRestoredEvent, msg);
      await this.restoreCascadeDeletedReviews(event.userId);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.restored for reviews`, error);
      return new Nack(true);
    }
  }

  // ============================================
  // PRIVATE METHODS
  // ============================================

  private async softDeleteUserReviews(event: AdminUserDeletedEvent): Promise<void> {
    try {
      const now = new Date();
      // The event carries the id as a string, and `reviewerId` is a Mixed path
      // (@Prop({ type: Types.ObjectId }) is not cast by @nestjs/mongoose), so a
      // string filter never matches the stored ObjectId. Cast it here; an id
      // that is not an ObjectId throws into the catch below and touches nothing.
      const live = { reviewerId: new Types.ObjectId(event.userId), isDeleted: { $ne: true } };
      const shops = await this.shopsOf(live);
      const result = await this.reviewModel
        .updateMany(live, {
          $set: {
            isDeleted: true,
            deletedAt: now,
            deletedBy: event.adminId,
            deletionReason: CASCADE_DELETION_REASON,
          },
        })
        .setOptions({ includeDeleted: true });

      if (result.modifiedCount > 0) {
        this.logger.log(`Soft-deleted ${result.modifiedCount} review(s) for user ${event.userId}`);
        await this.refreshShops(shops);
      }
    } catch (error) {
      this.logger.error(`Failed to soft-delete reviews for user ${event.userId}`, error);
    }
  }

  private async restoreCascadeDeletedReviews(userId: string): Promise<void> {
    try {
      // Only restore reviews that were cascade-deleted, not moderation-deleted
      const cascadeDeleted = {
        reviewerId: new Types.ObjectId(userId),
        isDeleted: true,
        deletionReason: CASCADE_DELETION_REASON,
      };
      const shops = await this.shopsOf(cascadeDeleted);
      const result = await this.reviewModel
        .updateMany(cascadeDeleted, {
          $set: { isDeleted: false },
          $unset: { deletedAt: 1, deletedBy: 1, deletionReason: 1 },
        })
        .setOptions({ includeDeleted: true });

      if (result.modifiedCount > 0) {
        this.logger.log(
          `Restored ${result.modifiedCount} cascade-deleted review(s) for user ${userId}`,
        );
        await this.refreshShops(shops);
      }
    } catch (error) {
      this.logger.error(`Failed to restore reviews for user ${userId}`, error);
    }
  }
}
