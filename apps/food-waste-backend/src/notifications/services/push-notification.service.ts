import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { getMessaging } from 'firebase-admin/messaging';
import { Model, Types } from 'mongoose';

import { NOTIFICATION_DEVICE_TOKENS_MAX } from '../../common/constants/document-limits.constant';
import { FirebaseAdminService } from '../../common/services/firebase-admin.service';
import { INotificationProvider, NotificationResult } from '../interfaces/notification.interfaces';
import { NotificationFailure } from '../notifications.constants';
import { NotificationPreference } from '../schemas/notification-preference.schema';
import { NotificationTarget, NotificationPayload } from '../types/notification.types';
import {
  classifyFcmError,
  type DeviceDispatchResult,
  hashToken,
  latestUnique,
  legacyResultOf,
  type PushDispatchOptions,
} from '../utils/push-device-result.util';

import type { FirebaseError } from 'firebase-admin/app';
import type {
  BatchResponse,
  Message,
  MulticastMessage,
  SendResponse,
  TokenMessage,
  TopicMessage,
} from 'firebase-admin/messaging';

/**
 * `sending`, or a rejection once `ms` pass without an answer. The rejection
 * carries no `messaging/` code, so `classifyFcmError` reads it as ambiguous:
 * FCM may still deliver what it has not answered. The send itself is not
 * cancelled (the SDK cannot), only no longer waited for.
 */
async function answeredWithin(sending: Promise<string>, ms: number): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer from FCM within ${ms} ms`)), ms);
  });
  try {
    const messageId = await Promise.race([sending, timeout]);
    return messageId;
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class PushNotificationService implements INotificationProvider {
  private readonly logger = new Logger(PushNotificationService.name);

  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreference>,
    private readonly configService: ConfigService,
    private readonly firebaseAdminService: FirebaseAdminService,
  ) {
    void this.configService;
    // Firebase is now initialized by FirebaseAdminService
  }

  /**
   * Ensure Firebase Admin is initialized before use
   */
  private ensureFirebaseInitialized(): void {
    if (!this.firebaseAdminService.isInitialized()) {
      throw new Error('Firebase Admin SDK is not initialized. Check Firebase configuration.');
    }
  }

  async send(
    payload: NotificationPayload,
    target: NotificationTarget,
  ): Promise<NotificationResult> {
    // Reported as a permanent failure, not thrown: the SDK is set up once at
    // boot, so a queued push retried five times (or an owed one swept every
    // five minutes) would reach the same answer each time.
    if (!this.firebaseAdminService.isInitialized()) {
      return { success: false, error: NotificationFailure.PUSH_UNAVAILABLE };
    }
    try {
      const devices = await this.dispatch(target, payload);
      return legacyResultOf(devices);
    } catch (error) {
      // dispatch rejects only before any device is sent to (reading the
      // tokens failed), so the legacy retry is safe.
      this.logger.error(
        `Push notification failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * One `send` per device, in parallel, to the user's NOTIFICATION_DEVICE_TOKENS_MAX most
   * recent tokens (a token stored more than once counts once, at its latest
   * place: rows written by the old read-then-push registration can hold
   * copies), with each device's answer. FCM's sendEachForMulticast is
   * one request per token as well; separate sends keep every caller's stub of
   * `getMessaging().send` valid. Dead tokens are pruned without touching the
   * results of the devices that accepted. Rejects only before anything is
   * sent (Firebase not set up, the tokens unreadable), so a rejection always
   * means "not sent". `onlyTokenHashes` narrows the devices to the caller's
   * choice; `timeoutMs` bounds each device's wait (see PushDispatchOptions).
   */
  async dispatch(
    target: NotificationTarget,
    payload: NotificationPayload,
    options: PushDispatchOptions = {},
  ): Promise<DeviceDispatchResult[]> {
    this.ensureFirebaseInitialized();
    const { onlyTokenHashes, timeoutMs } = options;
    const tokens = latestUnique(await this.getDeviceTokens(target))
      .slice(-NOTIFICATION_DEVICE_TOKENS_MAX)
      .filter(token => onlyTokenHashes?.has(hashToken(token)) ?? true);
    const answers = await Promise.allSettled(
      tokens.map(async token => {
        // async so that nothing thrown while building one device's message can
        // escape the map after other devices' sends are already in flight.
        const sending = this.sendFirebaseMessage(
          this.buildFirebaseMessage(payload, token, options),
        );
        const messageId = await (timeoutMs === undefined
          ? sending
          : answeredWithin(sending, timeoutMs));
        return messageId;
      }),
    );
    const devices = answers.map((answer, i): DeviceDispatchResult => {
      const tokenHash = hashToken(tokens[i] ?? '');
      if (answer.status === 'fulfilled') {
        return { tokenHash, result: 'accepted', fcmMessageId: answer.value };
      }
      const error = answer.reason as { code?: unknown; message?: unknown } | undefined;
      const device: DeviceDispatchResult = {
        tokenHash,
        result: classifyFcmError(answer.reason),
        ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}),
        ...(typeof error?.message === 'string' ? { errorMessage: error.message } : {}),
      };
      this.logger.warn(
        `Push to device ${tokenHash.slice(0, 12)} ${device.result}: ${device.errorCode ?? device.errorMessage ?? ''}`,
      );
      return device;
    });
    const dead = tokens.filter((_, i) => devices[i]?.result === 'invalid');
    if (dead.length > 0) {
      void this.removeStaleTokens(dead);
    }
    return devices;
  }

  async sendBulk(
    payload: NotificationPayload,
    targets: NotificationTarget[],
  ): Promise<NotificationResult[]> {
    this.ensureFirebaseInitialized();
    const allTokens = new Set<string>();

    for (const target of targets) {
      const tokens = await this.getDeviceTokens(target);
      tokens.forEach(token => allTokens.add(token));
    }

    if (allTokens.size === 0) {
      return [{ success: false, error: 'No device tokens found' }];
    }

    try {
      const message = this.buildMulticastMessage(payload, Array.from(allTokens));
      const response = await this.sendMulticastMessage(message);

      return this.processBulkResponse(response, Array.from(allTokens));
    } catch (error) {
      this.logger.error(
        `Bulk push notification failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return Array.from(allTokens).map(() => ({
        success: false,
        error: (error as Error).message,
      }));
    }
  }

  async sendToTopic(payload: NotificationPayload, topic: string): Promise<NotificationResult> {
    try {
      this.ensureFirebaseInitialized();
      const message = this.buildTopicMessage(payload, topic);
      const messageId = await this.sendFirebaseMessage(message);

      return {
        success: true,
        messageId,
        deliveryStatus: 'sent',
      };
    } catch (error) {
      this.logger.error(
        `Topic push notification failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return {
        success: false,
        error: (error as Error).message,
      };
    }
  }

  async subscribeToTopic(deviceTokens: string[], topic: string): Promise<void> {
    try {
      this.ensureFirebaseInitialized();
      await getMessaging().subscribeToTopic(deviceTokens, topic);
      this.logger.log(`Subscribed ${deviceTokens.length} devices to topic: ${topic}`);
    } catch (error) {
      this.logger.error(
        `Failed to subscribe to topic: ${(error as Error).message}`,
        (error as Error).stack,
      );
    }
  }

  async unsubscribeFromTopic(deviceTokens: string[], topic: string): Promise<void> {
    try {
      this.ensureFirebaseInitialized();
      await getMessaging().unsubscribeFromTopic(deviceTokens, topic);
      this.logger.log(`Unsubscribed ${deviceTokens.length} devices from topic: ${topic}`);
    } catch (error) {
      this.logger.error(
        `Failed to unsubscribe from topic: ${(error as Error).message}`,
        (error as Error).stack,
      );
    }
  }

  /**
   * The user's registered devices.
   *
   * `userId` is cast here: `@Prop({ type: Types.ObjectId })` compiles to a
   * Mixed path under `@nestjs/mongoose` (the bson class is not a Mongoose
   * SchemaType), so Mongoose does not cast a string id, and preferences store
   * it as an ObjectId (`NotificationPreferencesService`). The raw string
   * matched no row, so every push to a user answered "no device".
   */
  private async getDeviceTokens(target: NotificationTarget): Promise<string[]> {
    if (target.userId && Types.ObjectId.isValid(target.userId)) {
      const preferences = await this.preferencesModel
        .findOne({ userId: new Types.ObjectId(target.userId) })
        .select('deviceTokens')
        .exec();

      return preferences?.deviceTokens ?? [];
    }

    return [];
  }

  private buildFirebaseMessage(
    payload: NotificationPayload,
    token: string,
    options: PushDispatchOptions = {},
  ): TokenMessage {
    return {
      token,
      notification: {
        title: payload.title,
        body: payload.body,
        ...(payload.image !== undefined ? { imageUrl: payload.image } : {}),
      },
      data: this.sanitizeData(payload.data ?? {}),
      android: {
        notification: {
          sound: payload.sound ?? 'default',
          channelId: options.channelId ?? 'food_waste_notifications',
          ...(options.tag !== undefined ? { tag: options.tag } : {}),
          priority: 'high',
          defaultSound: true,
          defaultVibrateTimings: true,
          defaultLightSettings: true,
        },
        data: this.sanitizeData(payload.data ?? {}),
      },
      apns: {
        ...(options.tag !== undefined ? { headers: { 'apns-collapse-id': options.tag } } : {}),
        payload: {
          aps: {
            alert: {
              title: payload.title,
              body: payload.body,
            },
            sound: payload.sound ?? 'default',
            ...(payload.badge !== undefined ? { badge: payload.badge } : {}),
            ...(payload.clickAction !== undefined ? { category: payload.clickAction } : {}),
          },
        },
        fcmOptions: {
          ...(payload.image !== undefined ? { imageUrl: payload.image } : {}),
        },
      },
      webpush: {
        notification: {
          title: payload.title,
          body: payload.body,
          icon: '/icon-192x192.png',
          ...(payload.image !== undefined ? { image: payload.image } : {}),
          badge: '/badge-72x72.png',
          tag: 'food-waste-notification',
          requireInteraction: false,
        },
        fcmOptions: {
          ...(payload.clickAction !== undefined ? { link: payload.clickAction } : {}),
        },
      },
    };
  }

  private buildMulticastMessage(payload: NotificationPayload, tokens: string[]): MulticastMessage {
    const { token: _, ...base } = this.buildFirebaseMessage(payload, '');
    return { ...base, tokens };
  }

  private buildTopicMessage(payload: NotificationPayload, topic: string): TopicMessage {
    const { token: _, ...base } = this.buildFirebaseMessage(payload, '');
    return { ...base, topic };
  }

  private async sendFirebaseMessage(message: Message): Promise<string> {
    const response = await getMessaging().send(message);
    return response;
  }

  private async sendMulticastMessage(message: MulticastMessage): Promise<BatchResponse> {
    const response = await getMessaging().sendEachForMulticast(message);
    return response;
  }

  private processBulkResponse(response: BatchResponse, tokens: string[]): NotificationResult[] {
    // Collect stale tokens for cleanup
    const staleTokens: string[] = [];

    const results = response.responses.map(
      (result: SendResponse, index: number): NotificationResult => {
        const token = tokens[index];
        if (!result.success && token && this.isStaleTokenError(result.error)) {
          staleTokens.push(token);
        }

        return {
          success: result.success,
          ...(result.messageId !== undefined ? { messageId: result.messageId } : {}),
          ...(result.error?.message !== undefined ? { error: result.error.message } : {}),
          deliveryStatus: result.success ? 'sent' : 'failed',
          ...(token !== undefined ? { metadata: { deviceToken: token } } : {}),
        };
      },
    );

    // Fire-and-forget cleanup of stale tokens
    if (staleTokens.length > 0) {
      void this.removeStaleTokens(staleTokens);
    }

    return results;
  }

  /**
   * Check if a Firebase messaging error indicates a stale/unregistered token.
   * Ref: https://firebase.google.com/docs/cloud-messaging/manage-tokens
   */
  private isStaleTokenError(error: FirebaseError | undefined): boolean {
    return classifyFcmError(error) === 'invalid';
  }

  /**
   * Remove stale FCM tokens from all notification preferences that contain them.
   * Prevents quota waste and latency from sending to dead tokens.
   */
  private async removeStaleTokens(staleTokens: string[]): Promise<void> {
    try {
      // Each token's state leaves with it, in the same write: an orphan state would hold one of the NOTIFICATION_DEVICE_TOKENS_MAX places.
      const result = await this.preferencesModel.updateMany(
        { deviceTokens: { $in: staleTokens } },
        {
          $pull: {
            deviceTokens: { $in: staleTokens },
            deviceState: { tokenHash: { $in: staleTokens.map(hashToken) } },
          },
        },
      );
      this.logger.log(
        `Cleaned ${staleTokens.length} stale FCM token(s) from ${result.modifiedCount} preference doc(s)`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to clean stale FCM tokens: ${(error as Error).message}`,
        (error as Error).stack,
      );
    }
  }

  private sanitizeData(data: Record<string, unknown>): Record<string, string> {
    const sanitized: Record<string, string> = {};

    Object.entries(data).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        sanitized[key] = String(value);
      }
    });

    return sanitized;
  }
}
