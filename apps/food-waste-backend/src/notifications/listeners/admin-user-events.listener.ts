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
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';

@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger('NotificationsAdminUserEventsListener');

  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly prefModel: Model<NotificationPreferenceDocument>,
  ) {}

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.sanitizeUserPreferences(event.userId);
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.deleted',
    queue: 'foodwaste.notifications.user-deleted',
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
      await this.sanitizeUserPreferences(event.userId);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.deleted for notifications`, error);
      return new Nack(true);
    }
  }

  // ============================================
  // USER RESTORED HANDLERS
  // ============================================

  @OnEvent('admin.user.restored')
  async handleUserRestoredLegacy(event: AdminUserRestoredEvent): Promise<void> {
    await this.reEnableUserPreferences(event.userId);
  }

  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'admin.user.restored',
    queue: 'foodwaste.notifications.user-restored',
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
      await this.reEnableUserPreferences(event.userId);
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process admin.user.restored for notifications`, error);
      return new Nack(true);
    }
  }

  // ============================================
  // PRIVATE METHODS
  // ============================================

  private async sanitizeUserPreferences(userId: string): Promise<void> {
    try {
      // The event carries the id as a string, and `userId` is a Mixed path
      // (@Prop({ type: Types.ObjectId }) is not cast by @nestjs/mongoose), so a
      // string filter never matches the stored ObjectId. Cast it here; an id
      // that is not an ObjectId throws into the catch below and touches nothing.
      // One pipeline update: the person's switches are saved, then turned off.
      // Saved only once ($ifNull), so a second delivery of the same event (the
      // EventEmitter and RabbitMQ paths both fire) cannot overwrite them with
      // the already-cleared values.
      const result = await this.prefModel.updateOne({ userId: new Types.ObjectId(userId) }, [
        {
          $set: {
            preDeletionChannels: {
              $ifNull: [
                '$preDeletionChannels',
                {
                  globalPushEnabled: '$globalPushEnabled',
                  globalEmailEnabled: '$globalEmailEnabled',
                  globalSmsEnabled: '$globalSmsEnabled',
                },
              ],
            },
            deviceTokens: { $literal: [] },
            globalPushEnabled: false,
            globalEmailEnabled: false,
            globalSmsEnabled: false,
          },
        },
      ]);

      if (result.modifiedCount > 0) {
        this.logger.log(`Sanitized notification preferences for user ${userId}`);
      }
    } catch (error) {
      this.logger.error(`Failed to sanitize notification preferences for user ${userId}`, error);
    }
  }

  private async reEnableUserPreferences(userId: string): Promise<void> {
    try {
      // Puts back exactly the switches the person had before the deletion, and
      // nothing more: a channel they had turned off stays off. Only rows the
      // deletion saved are touched, so an account deleted before this snapshot
      // existed keeps its current switches. Device tokens were cleared and come
      // back when the app registers again. A missing saved switch takes the
      // schema default.
      const result = await this.prefModel.updateOne(
        { userId: new Types.ObjectId(userId), preDeletionChannels: { $exists: true } },
        [
          {
            $set: {
              globalPushEnabled: { $ifNull: ['$preDeletionChannels.globalPushEnabled', false] },
              globalEmailEnabled: { $ifNull: ['$preDeletionChannels.globalEmailEnabled', true] },
              globalSmsEnabled: { $ifNull: ['$preDeletionChannels.globalSmsEnabled', false] },
            },
          },
          { $unset: 'preDeletionChannels' },
        ],
      );

      if (result.modifiedCount > 0) {
        this.logger.log(`Restored notification preferences for user ${userId}`);
      }
    } catch (error) {
      this.logger.error(`Failed to re-enable notifications for user ${userId}`, error);
    }
  }
}
