import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { AppLocale } from '../../common/i18n/request-locale';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import {
  noticeLocale,
  subscriptionExpiredCopy,
  trialExpiredCopy,
  trialExpiringSoonCopy,
  trialExtendedCopy,
} from '../i18n/notification-copy';

import {
  EstablishmentSubscriptionExpiredEvent,
  EstablishmentTrialExpiringSoonEvent,
  EstablishmentTrialExpiredEvent,
  EstablishmentTrialExtendedEvent,
  STORE_PLAN_EVENTS,
} from '../../common/events/admin-establishment.events';
import { ISendNotificationRequest } from '../interfaces/notification.interfaces';
import { NotificationService } from '../services/notification.service';
import {
  NotificationPriority,
  NotificationTrigger,
  NotificationType,
} from '../types/notification.types';

/**
 * Listener for merchant trial and paid-period lifecycle events emitted by the
 * trial-expiry scanner, and for an admin's trial extension.
 *
 * Emails the merchant owner (and, when a paid period ends, pushes too). The scanner itself
 * handles the state transition (setting subscriptionStatus='suspended') — this
 * listener is purely the reaction side.
 */
@Injectable()
export class TrialExpiryListener {
  private readonly logger = new Logger(TrialExpiryListener.name);

  constructor(
    private readonly notificationService: NotificationService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  /**
   * The owner's email language (User.preferences.language); English when
   * unknown. A failed lookup also gives English: the notice is sent either way,
   * as it was before it had a language to look up.
   */
  private async ownerLocale(ownerId: string): Promise<AppLocale> {
    if (!Types.ObjectId.isValid(ownerId)) {
      return noticeLocale(undefined);
    }
    try {
      const owner = await this.userModel
        .findById(ownerId)
        .select('preferences.language')
        .lean<{ preferences?: { language?: string } }>()
        .exec();
      return noticeLocale(owner?.preferences?.language);
    } catch (error) {
      this.logger.warn(
        `Could not read the language of owner ${ownerId}; sending the notice in English`,
        error instanceof Error ? error.message : String(error),
      );
      return noticeLocale(undefined);
    }
  }

  // ============================================
  // EXPIRING SOON (2 days warning)
  // ============================================

  @OnEvent(STORE_PLAN_EVENTS.trialExpiringSoon)
  async handleTrialExpiringSoonLegacy(event: EstablishmentTrialExpiringSoonEvent): Promise<void> {
    await this.sendExpiringSoonNotification(event);
  }

  private async sendExpiringSoonNotification(
    event: EstablishmentTrialExpiringSoonEvent,
  ): Promise<void> {
    if (!event.ownerId) {
      this.logger.warn(
        `Cannot send trial-expiring-soon notification — missing ownerId for establishment ${event.establishmentId}`,
      );
      return;
    }

    const copy = trialExpiringSoonCopy(await this.ownerLocale(event.ownerId), {
      name: event.establishmentName,
      daysRemaining: event.daysRemaining,
      trialEndsAt: new Date(event.trialEndsAt),
    });

    const notificationData: ISendNotificationRequest = {
      type: 'email',
      trigger: NotificationTrigger.ESTABLISHMENT_TRIAL_EXPIRING_SOON,
      target: {
        userId: event.ownerId,
        establishmentId: event.establishmentId,
      },
      payload: {
        title: copy.title,
        body: copy.body,
        data: {
          establishmentId: event.establishmentId,
          establishmentName: event.establishmentName,
          trialEndsAt: event.trialEndsAt,
          daysRemaining: event.daysRemaining,
        },
      },
      priority: NotificationPriority.HIGH,
    };

    try {
      await this.notificationService.queueNotification(notificationData);
      this.logger.log(
        `Sent trial-expiring-soon notification for establishment ${event.establishmentId} (${event.daysRemaining}d remaining)`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send trial-expiring-soon notification for establishment ${event.establishmentId}`,
        error,
      );
    }
  }

  // ============================================
  // EXPIRED (trial ended, merchant auto-suspended)
  // ============================================

  @OnEvent(STORE_PLAN_EVENTS.trialExpired)
  async handleTrialExpiredLegacy(event: EstablishmentTrialExpiredEvent): Promise<void> {
    await this.sendTrialExpiredNotification(event);
  }

  private async sendTrialExpiredNotification(event: EstablishmentTrialExpiredEvent): Promise<void> {
    if (!event.ownerId) {
      this.logger.warn(
        `Cannot send trial-expired notification — missing ownerId for establishment ${event.establishmentId}`,
      );
      return;
    }

    const expiredCopy = trialExpiredCopy(await this.ownerLocale(event.ownerId), {
      name: event.establishmentName,
      // An event without the flag says nothing was cancelled.
      openOrdersCancelled: event.openOrdersCancelled === true,
    });

    const notificationData: ISendNotificationRequest = {
      type: 'email',
      trigger: NotificationTrigger.ESTABLISHMENT_TRIAL_EXPIRED,
      target: {
        userId: event.ownerId,
        establishmentId: event.establishmentId,
      },
      payload: {
        title: expiredCopy.title,
        body: expiredCopy.body,
        data: {
          establishmentId: event.establishmentId,
          establishmentName: event.establishmentName,
          trialEndedAt: event.trialEndedAt,
        },
      },
      priority: NotificationPriority.HIGH,
    };

    try {
      await this.notificationService.queueNotification(notificationData);
      this.logger.log(`Sent trial-expired notification for establishment ${event.establishmentId}`);
    } catch (error) {
      this.logger.error(
        `Failed to send trial-expired notification for establishment ${event.establishmentId}`,
        error,
      );
    }
  }

  // ============================================
  // EXTENDED (an admin gave the trial more time)
  // ============================================

  /**
   * The admin extended the trial and chose to tell the owner: one email, in
   * their language, with the new end. An account notice, so the channel
   * preferences do not hold it back. A failure is logged; the extension
   * itself is already saved and audited.
   */
  @OnEvent(STORE_PLAN_EVENTS.trialExtended)
  async handleTrialExtended(event: EstablishmentTrialExtendedEvent): Promise<void> {
    if (!event.notifyOwner) {
      return;
    }
    if (!event.ownerId) {
      this.logger.warn(
        `Cannot send trial-extended notification: missing ownerId for establishment ${event.establishmentId}`,
      );
      return;
    }

    const trialEndsAt = new Date(event.newTrialEndsAt);
    const copy = trialExtendedCopy(await this.ownerLocale(event.ownerId), {
      name: event.establishmentName,
      trialEndsAt,
    });

    try {
      await this.notificationService.queueNotification({
        type: NotificationType.EMAIL,
        trigger: NotificationTrigger.ESTABLISHMENT_TRIAL_EXTENDED,
        target: { userId: event.ownerId, establishmentId: event.establishmentId },
        payload: {
          title: copy.title,
          body: copy.body,
          data: {
            establishmentId: event.establishmentId,
            establishmentName: event.establishmentName,
            trialEndsAt: trialEndsAt.toISOString(),
          },
        },
        priority: NotificationPriority.MEDIUM,
      });
      this.logger.log(
        `Sent trial-extended notification for establishment ${event.establishmentId}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send trial-extended notification for establishment ${event.establishmentId}`,
        error,
      );
    }
  }

  // ============================================
  // PAID PERIOD ENDED (merchant stopped trading)
  // ============================================

  /**
   * The scan stopped a store whose paid period ended, after settling its
   * stop (offers withdrawn, open orders cancelled and customers told, unless
   * an admin's stop in force keeps them, which the copy then says). The owner
   * is told by email and push, in their language; an account notice, so the
   * channel preferences do not hold it back.
   */
  @OnEvent(STORE_PLAN_EVENTS.subscriptionExpired)
  async handleSubscriptionExpired(event: EstablishmentSubscriptionExpiredEvent): Promise<void> {
    if (!event.ownerId) {
      this.logger.warn(
        `Cannot send subscription-expired notification: missing ownerId for establishment ${event.establishmentId}`,
      );
      return;
    }

    const copy = subscriptionExpiredCopy(await this.ownerLocale(event.ownerId), {
      name: event.establishmentName,
      openOrdersCancelled: event.openOrdersCancelled === true,
    });
    for (const type of [NotificationType.EMAIL, NotificationType.PUSH]) {
      try {
        await this.notificationService.queueNotification({
          type,
          trigger: NotificationTrigger.ESTABLISHMENT_SUBSCRIPTION_EXPIRED,
          target: { userId: event.ownerId, establishmentId: event.establishmentId },
          payload: {
            title: copy.title,
            body: copy.body,
            data: {
              trigger: NotificationTrigger.ESTABLISHMENT_SUBSCRIPTION_EXPIRED,
              establishmentId: event.establishmentId,
              establishmentName: event.establishmentName,
              expiredAt: event.expiredAt,
            },
          },
          priority: NotificationPriority.HIGH,
        });
      } catch (error) {
        this.logger.error(
          `Failed to send the subscription-expired ${type} for establishment ${event.establishmentId}`,
          error,
        );
      }
    }
    this.logger.log(`Sent subscription-expired notice for establishment ${event.establishmentId}`);
  }
}
