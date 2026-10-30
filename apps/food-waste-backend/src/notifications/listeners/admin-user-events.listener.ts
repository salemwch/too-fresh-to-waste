import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';
import { NotificationSend, NotificationSendDocument } from '../schemas/notification-send.schema';

@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger('NotificationsAdminUserEventsListener');

  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly prefModel: Model<NotificationPreferenceDocument>,
    @InjectModel(NotificationSend.name)
    private readonly sendModel: Model<NotificationSendDocument>,
  ) {}

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.sanitizeUserPreferences(event.userId);
    if (event.hardDelete) {
      await this.eraseConsentRecords(event.userId);
      await this.eraseSends(event.userId);
    }
  }

  // ============================================
  // USER RESTORED HANDLERS
  // ============================================

  @OnEvent('admin.user.restored')
  async handleUserRestoredLegacy(event: AdminUserRestoredEvent): Promise<void> {
    await this.reEnableUserPreferences(event.userId);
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
      // Saved only once ($ifNull), so a second delivery of the same event (a
      // republished `admin.user.deleted`) cannot overwrite them with the
      // already-cleared values.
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
            preDeletionConsents: {
              $ifNull: ['$preDeletionConsents', { $ifNull: ['$consents', null] }],
            },
            consents: '$$REMOVE',
            deviceTokens: { $literal: [] },
            deviceState: { $literal: [] },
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
              consents: { $ifNull: ['$preDeletionConsents', '$$REMOVE'] },
            },
          },
          { $unset: ['preDeletionChannels', 'preDeletionConsents'] },
        ],
      );

      if (result.modifiedCount > 0) {
        this.logger.log(`Restored notification preferences for user ${userId}`);
      }
    } catch (error) {
      this.logger.error(`Failed to re-enable notifications for user ${userId}`, error);
    }
  }

  /**
   * An erasure (`hardDelete`: an admin hard delete, a privacy erasure, or the
   * daily anonymisation of a closed account) removes the consent evidence and
   * the device states with it. The switches stay as the closure left them.
   */
  private async eraseConsentRecords(userId: string): Promise<void> {
    try {
      await this.prefModel.updateOne(
        { userId: new Types.ObjectId(userId) },
        {
          $unset: {
            consents: '',
            consentHistory: '',
            preDeletionConsents: '',
            deviceState: '',
            promotionalDay: '',
            promotionalCount: '',
          },
        },
      );
    } catch (error) {
      this.logger.error(`Failed to erase notification consent for user ${userId}`, error);
    }
  }

  /** Who was told what and when, by device hash: removed with the account. */
  private async eraseSends(userId: string): Promise<void> {
    try {
      await this.sendModel.deleteMany({ userId: new Types.ObjectId(userId) });
    } catch (error) {
      this.logger.error(`Failed to erase notification sends for user ${userId}`, error);
    }
  }
}
