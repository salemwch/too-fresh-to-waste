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
  FidMessage,
  FidMulticastMessage,
  Message,
  MulticastMessage,
  SendResponse,
  TokenMessage,
  TopicMessage,
  WebpushConfig,
} from 'firebase-admin/messaging';

/** The platform a browser registers its Installation ID (FID) with (`DEVICE_PLATFORMS`). */
const WEB_PLATFORM = 'web';

/** The merchant dashboard's notification icon (`apps/web/public/icon-192.png`). */
const WEB_NOTIFICATION_ICON = '/icon-192.png';

/**
 * An urgent browser alert's vibration, in ms (vibrate, pause, ...): three
 * long pulses and a longer last one, so a phone in a pocket is felt.
 */
const URGENT_VIBRATE_PATTERN: readonly number[] = [400, 150, 400, 150, 400, 150, 800];

/**
 * A user's registered devices, in their stored order, and which of them are
 * web browsers (by token hash): one list, the platform each device reported
 * deciding how it is addressed.
 */
interface UserDevices {
  tokens: string[];
  webHashes: ReadonlySet<string>;
}

const NO_DEVICES: UserDevices = { tokens: [], webHashes: new Set() };

/** `url` when it is an absolute https URL, the only link a web push may carry; otherwise none. */
function absoluteHttpsLink(url: string | undefined): string | undefined {
  if (url === undefined) {
    return undefined;
  }
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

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
   * copies), with each device's answer. A device stored with platform `web` is
   * a browser's Installation ID and gets `{ fid, data, webpush }`; every other
   * device gets the token message. FCM's sendEachForMulticast is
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
    const { tokens: stored, webHashes } = await this.getDevices(target);
    const tokens = latestUnique(stored)
      .slice(-NOTIFICATION_DEVICE_TOKENS_MAX)
      .filter(token => onlyTokenHashes?.has(hashToken(token)) ?? true);
    const answers = await Promise.allSettled(
      tokens.map(async token => {
        // async so that nothing thrown while building one device's message can
        // escape the map after other devices' sends are already in flight.
        const sending = this.sendFirebaseMessage(
          webHashes.has(hashToken(token))
            ? this.buildWebMessage(payload, token, options)
            : this.buildFirebaseMessage(payload, token, options),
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

  /**
   * Every device of every target, once each: phones by token, browsers by
   * Installation ID (a browser's ID is never sent as a token), one multicast
   * each. Results: the phones' in order, then the browsers'.
   */
  async sendBulk(
    payload: NotificationPayload,
    targets: NotificationTarget[],
  ): Promise<NotificationResult[]> {
    this.ensureFirebaseInitialized();
    const phones = new Set<string>();
    const browsers = new Set<string>();

    for (const target of targets) {
      const { tokens, webHashes } = await this.getDevices(target);
      tokens.forEach(token => (webHashes.has(hashToken(token)) ? browsers : phones).add(token));
    }

    if (phones.size === 0 && browsers.size === 0) {
      return [{ success: false, error: 'No device tokens found' }];
    }

    const results: NotificationResult[] = [];
    if (phones.size > 0) {
      const tokens = Array.from(phones);
      results.push(
        ...(await this.sendBulkPart(tokens, async () => {
          const response = await this.sendMulticastMessage(
            this.buildMulticastMessage(payload, tokens),
          );
          return response;
        })),
      );
    }
    if (browsers.size > 0) {
      const fids = Array.from(browsers);
      results.push(
        ...(await this.sendBulkPart(fids, async () => {
          const response = await this.sendFidMulticastMessage(
            this.buildWebMulticastMessage(payload, fids),
          );
          return response;
        })),
      );
    }
    return results;
  }

  /** One multicast and its answer per address; a rejected multicast fails each of them. */
  private async sendBulkPart(
    addresses: string[],
    send: () => Promise<BatchResponse>,
  ): Promise<NotificationResult[]> {
    try {
      const response = await send();
      return this.processBulkResponse(response, addresses);
    } catch (error) {
      this.logger.error(
        `Bulk push notification failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
      return addresses.map(() => ({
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
   * The user's registered devices, and which are browsers: the platform each
   * one reported is kept in `deviceState` under its token's hash.
   *
   * `userId` is cast here: `@Prop({ type: Types.ObjectId })` compiles to a
   * Mixed path under `@nestjs/mongoose` (the bson class is not a Mongoose
   * SchemaType), so Mongoose does not cast a string id, and preferences store
   * it as an ObjectId (`NotificationPreferencesService`). The raw string
   * matched no row, so every push to a user answered "no device".
   */
  private async getDevices(target: NotificationTarget): Promise<UserDevices> {
    if (target.userId && Types.ObjectId.isValid(target.userId)) {
      const preferences = await this.preferencesModel
        .findOne({ userId: new Types.ObjectId(target.userId) })
        .select('deviceTokens deviceState.tokenHash deviceState.platform')
        .exec();

      return {
        tokens: preferences?.deviceTokens ?? [],
        webHashes: new Set(
          (preferences?.deviceState ?? [])
            .filter(state => state.platform === WEB_PLATFORM)
            .map(state => state.tokenHash),
        ),
      };
    }

    return NO_DEVICES;
  }

  /**
   * A browser's message: its Installation ID, the data and the web block
   * only. The phone blocks and a top-level notification are not sent to it.
   */
  private buildWebMessage(
    payload: NotificationPayload,
    fid: string,
    options: PushDispatchOptions = {},
  ): FidMessage {
    return {
      fid,
      data: this.sanitizeData(payload.data ?? {}),
      webpush: this.buildWebpushConfig(payload, options),
    };
  }

  private buildWebMulticastMessage(
    payload: NotificationPayload,
    fids: string[],
  ): FidMulticastMessage {
    const { fid: _, ...base } = this.buildWebMessage(payload, '');
    return { ...base, fids };
  }

  /**
   * The browser notification. Tagged by the payload, else by the caller, else
   * not at all, so two alerts never replace each other by accident. Urgent:
   * kept on screen until dismissed, a strong vibration, and `Urgency: high`
   * (RFC 8030 section 5.3) so the push service delivers it at once. The link
   * opens on tap and must be an absolute https URL (FCM refuses any other).
   */
  private buildWebpushConfig(
    payload: NotificationPayload,
    options: PushDispatchOptions,
  ): WebpushConfig {
    const tag = payload.tag ?? options.tag;
    const urgent = payload.urgent === true;
    const link = absoluteHttpsLink(payload.clickAction);
    return {
      ...(urgent ? { headers: { Urgency: 'high' } } : {}),
      notification: {
        title: payload.title,
        body: payload.body,
        icon: WEB_NOTIFICATION_ICON,
        ...(payload.image !== undefined ? { image: payload.image } : {}),
        ...(tag !== undefined ? { tag } : {}),
        ...(urgent ? { requireInteraction: true, vibrate: [...URGENT_VIBRATE_PATTERN] } : {}),
      },
      ...(link !== undefined ? { fcmOptions: { link } } : {}),
    };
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

  private async sendFidMulticastMessage(message: FidMulticastMessage): Promise<BatchResponse> {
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
