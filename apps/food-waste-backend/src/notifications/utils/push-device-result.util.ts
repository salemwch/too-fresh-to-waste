import { createHash } from 'node:crypto';

import { NotificationFailure } from '../notifications.constants';

import type { NotificationResult } from '../interfaces/notification.interfaces';

/** One device's answer to one send: the list the ledger schema stores, and the type. */
export const DEVICE_RESULT_KINDS = [
  'accepted',
  'invalid',
  'transient',
  'error',
  'ambiguous',
] as const;
export type DeviceResultKind = (typeof DEVICE_RESULT_KINDS)[number];

export interface DeviceDispatchResult {
  /** sha256 hex of the FCM token: the token itself is never stored or logged. */
  tokenHash: string;
  result: DeviceResultKind;
  fcmMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface PushDispatchOptions {
  /**
   * Android `notification.tag` and APNs `apns-collapse-id`: a repeat replaces,
   * never stacks. Wins over `NotificationPayload.tag` on a phone; a browser
   * reads the payload's first.
   */
  tag?: string;
  /** Android channel; the legacy one when absent. */
  channelId?: string;
  /**
   * The only devices to send to, by token hash: the caller's own choice (the
   * engine's targets). Intersected with the user's devices as `dispatch` reads
   * them, so a device registered since is not added and one removed since is
   * not sent to. Absent: every device.
   */
  onlyTokenHashes?: ReadonlySet<string>;
  /**
   * Per device: a send FCM has not answered within this many ms is reported
   * `ambiguous` (it may still reach the phone). Absent: no limit.
   */
  timeoutMs?: number;
}

/**
 * Devices FCM says are dead (https://firebase.google.com/docs/cloud-messaging/manage-tokens).
 * A web browser's Installation ID that FCM no longer knows answers
 * `installation-id-not-registered`: firebase-admin 14.5.1 turns FCM's
 * UNREGISTERED for a `fid` message into it (messaging-errors-internal.js).
 */
const INVALID = new Set([
  'messaging/registration-token-not-registered',
  'messaging/installation-id-not-registered',
  'messaging/invalid-registration-token',
  'messaging/mismatched-credential',
]);

/** FCM answered "not now": safe to try again later. */
const TRANSIENT = new Set([
  'messaging/server-unavailable',
  'messaging/internal-error',
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
]);

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * What a rejected `send` means for one device. Only a `messaging/` code is an
 * answer from FCM; anything else may have reached FCM and been delivered.
 */
export function classifyFcmError(error: unknown): Exclude<DeviceResultKind, 'accepted'> {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== 'string' || !code.startsWith('messaging/')) {
    return 'ambiguous';
  }
  if (INVALID.has(code)) {
    return 'invalid';
  }
  return TRANSIENT.has(code) ? 'transient' : 'error';
}

/**
 * The legacy result of a push to every device: a success when any device
 * accepted it, so one dead phone beside a live one is not retried; a failure
 * only when none did, so a total failure still reaches the Bull retry.
 */
export function legacyResultOf(devices: readonly DeviceDispatchResult[]): NotificationResult {
  if (devices.length === 0) {
    return { success: false, error: NotificationFailure.NO_DEVICE_TOKENS };
  }
  const accepted = devices.find(device => device.result === 'accepted');
  if (accepted) {
    return {
      success: true,
      ...(accepted.fcmMessageId !== undefined ? { messageId: accepted.fcmMessageId } : {}),
      deliveryStatus: 'sent',
    };
  }
  const firstError = devices.find(device => device.errorMessage !== undefined)?.errorMessage;
  return { success: false, error: firstError ?? 'Push notification failed' };
}

/** The phone's notification permission for the app, as the app reports it per device. */
export const DEVICE_OS_PERMISSIONS = ['granted', 'denied', 'unknown'] as const;
export type DeviceOsPermission = (typeof DEVICE_OS_PERMISSIONS)[number];

/**
 * The Android Offers notification channel on a phone, as the app reports it:
 * `disabled` when the channel or its group is off (the whole app off is
 * `osPermission: denied`); `unknown` when the channel does not exist on the
 * phone yet (a failed read sends no value); `unsupported` below Android 8
 * (no channels). iOS reports none.
 */
export const OFFERS_CHANNEL_STATES = ['enabled', 'disabled', 'unknown', 'unsupported'] as const;
export type OffersChannelState = (typeof OFFERS_CHANNEL_STATES)[number];

/** The platforms a device state records; any other reported value is not stored. */
export const DEVICE_PLATFORMS = ['android', 'ios', 'web'] as const;

/** What the app says about a device when it registers its token. */
export interface DeviceReport {
  platform?: string;
  osPermission?: DeviceOsPermission;
  /**
   * Stored only from an Android phone, the only phones with channels: `platform`
   * is `android`, or names no known platform and the device is stored as `android`.
   */
  offersChannel?: OffersChannelState;
}

/**
 * The tokens once each, in the order of their last occurrence: the most
 * recent registration is the one that counts. The engine and `dispatch`
 * select devices with it, so both see the same ten.
 */
export function latestUnique(tokens: readonly string[]): string[] {
  return [...new Set([...tokens].reverse())].reverse();
}
