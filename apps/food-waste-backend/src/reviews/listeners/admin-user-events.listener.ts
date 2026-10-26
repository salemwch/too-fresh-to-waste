import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, mongo, Types } from 'mongoose';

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

/** Reviews restored per write. */
const RESTORE_BATCH_SIZE = 500;

/** MongoDB's duplicate-key error: here, `one_live_review_per_order` refusing a restore. */
const DUPLICATE_KEY = 11000;

interface HiddenReview {
  _id: Types.ObjectId;
  orderId?: unknown;
}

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

  // ============================================
  // USER RESTORED HANDLERS
  // ============================================

  @OnEvent('admin.user.restored')
  async handleUserRestoredLegacy(event: AdminUserRestoredEvent): Promise<void> {
    await this.restoreCascadeDeletedReviews(event.userId);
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

  /**
   * Brings back the reviews this account's deletion hid, not the ones a
   * moderator or the reviewer deleted. One review per order stays live
   * (`ONE_LIVE_REVIEW_PER_ORDER_INDEX`): a hidden review whose order got
   * another live review meanwhile, or a second hidden review of the same
   * order (the first written comes back, as migration 20261025-02 keeps it),
   * stays deleted and is logged, and every other one comes back. A live
   * review written between the check and the write is refused by the index
   * alone, and kept the same way. The shops are recomputed whenever one came
   * back.
   */
  private async restoreCascadeDeletedReviews(userId: string): Promise<void> {
    try {
      const cascadeDeleted = {
        reviewerId: new Types.ObjectId(userId),
        isDeleted: true,
        deletionReason: CASCADE_DELETION_REASON,
      };
      const shops = await this.shopsOf(cascadeDeleted);
      // One account's reviews: bounded by how many orders it placed.
      const hidden = await this.reviewModel
        .find(cascadeDeleted)
        .setOptions({ includeDeleted: true })
        .sort({ createdAt: 1, _id: 1 })
        .select('_id orderId')
        .lean<HiddenReview[]>()
        .exec();
      if (hidden.length === 0) {
        return;
      }

      const orders = hidden.map(r => r.orderId).filter(id => id !== null && id !== undefined);
      const reviewed = new Set(
        (
          await this.reviewModel.distinct('orderId', {
            orderId: { $in: orders },
            isDeleted: { $ne: true },
          })
        ).map(id => String(id)),
      );
      const kept: string[] = [];
      const restorable: Types.ObjectId[] = [];
      for (const review of hidden) {
        const order =
          review.orderId === null || review.orderId === undefined ? null : String(review.orderId);
        if (order !== null && reviewed.has(order)) {
          kept.push(String(review._id));
          continue;
        }
        if (order !== null) {
          reviewed.add(order);
        }
        restorable.push(review._id);
      }

      let restored = 0;
      for (let i = 0; i < restorable.length; i += RESTORE_BATCH_SIZE) {
        const outcome = await this.restoreBatch(
          restorable.slice(i, i + RESTORE_BATCH_SIZE),
          cascadeDeleted,
        );
        restored += outcome.restored;
        kept.push(...outcome.refused);
      }

      if (kept.length > 0) {
        this.logger.warn(
          `Kept ${kept.length} review(s) of user ${userId} deleted: their order already has a live review: ${kept.join(', ')}`,
        );
      }
      if (restored > 0) {
        this.logger.log(`Restored ${restored} cascade-deleted review(s) for user ${userId}`);
        await this.refreshShops(shops);
      }
    } catch (error) {
      this.logger.error(`Failed to restore reviews for user ${userId}`, error);
    }
  }

  /**
   * One write per review, unordered: the index refusing one (E11000) does
   * not stop the others. Any other error is thrown.
   */
  private async restoreBatch(
    ids: Types.ObjectId[],
    cascadeDeleted: Record<string, unknown>,
  ): Promise<{ restored: number; refused: string[] }> {
    const operations = ids.map(_id => ({
      updateOne: {
        filter: { ...cascadeDeleted, _id },
        update: {
          $set: { isDeleted: false },
          $unset: { deletedAt: '', deletedBy: '', deletionReason: '' },
        },
      },
    }));
    try {
      const result = await this.reviewModel.collection.bulkWrite(operations, { ordered: false });
      return { restored: result.modifiedCount, refused: [] };
    } catch (error) {
      if (!(error instanceof mongo.MongoBulkWriteError)) {
        throw error;
      }
      const writeErrors = Array.isArray(error.writeErrors)
        ? error.writeErrors
        : [error.writeErrors];
      // No write error at all: the batch failed as a whole (write concern).
      if (writeErrors.length === 0 || writeErrors.some(e => e.code !== DUPLICATE_KEY)) {
        throw error;
      }
      return {
        restored: error.result.modifiedCount,
        refused: writeErrors.map(e => String(ids[e.index])),
      };
    }
  }
}
