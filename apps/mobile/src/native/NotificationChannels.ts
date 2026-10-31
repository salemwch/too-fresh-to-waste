/**
 * The app's Android module for notification channels (NotificationChannelsModule.kt).
 * Reads only: it never changes a setting, and the notification permission
 * itself stays with notificationPermission.ts.
 *
 * Every answer it cannot trust - iOS (no module), an older build, a throw, an
 * answer of another shape - comes back as `null`, which callers read as
 * "cannot tell", never as "off".
 */

import { NativeModules, Platform } from 'react-native';

import type { ApiSchemas, NotificationAndroidChannelId } from '@foodwaste/shared';

/** What the server takes for a channel (`AddDeviceTokenDto.offersChannel`). */
export type ChannelState = NonNullable<ApiSchemas['AddDeviceTokenDto']['offersChannel']>;

/** Why a channel is `disabled` (`channel`, `group`) or `unknown` (`missing`). */
export type ChannelStateReason = 'channel' | 'group' | 'missing';

export interface ChannelReading {
  /** The channel's own state; an app-wide block never shows here (see `appEnabled`). */
  readonly state: ChannelState;
  readonly reason?: ChannelStateReason;
  /** Notifications on for the whole app (Android's app-wide switch). */
  readonly appEnabled: boolean;
}

/** The keys of the module's answer map (androidNotificationChannelsModule.test.ts checks the Kotlin writes them). */
export const CHANNEL_READING_KEYS = Object.freeze({
  state: 'state',
  reason: 'reason',
  appEnabled: 'appEnabled',
} as const satisfies Record<keyof ChannelReading, string>);

/** Exhaustive by type: a state the server adds must be added here. */
const STATE_KEYS = {
  enabled: true,
  disabled: true,
  unknown: true,
  unsupported: true,
} as const satisfies Record<ChannelState, true>;
const REASON_KEYS = {
  channel: true,
  group: true,
  missing: true,
} as const satisfies Record<ChannelStateReason, true>;

/** Every state and reason the module may answer (androidNotificationChannelsModule.test.ts reads the Kotlin against them). */
export const CHANNEL_STATES = Object.freeze(Object.keys(STATE_KEYS) as ChannelState[]);
export const CHANNEL_STATE_REASONS = Object.freeze(
  Object.keys(REASON_KEYS) as ChannelStateReason[],
);

const STATES: ReadonlySet<unknown> = new Set(CHANNEL_STATES);
const REASONS: ReadonlySet<unknown> = new Set(CHANNEL_STATE_REASONS);

const isState = (value: unknown): value is ChannelState => STATES.has(value);
const isReason = (value: unknown): value is ChannelStateReason => REASONS.has(value);

const { NotificationChannels } = NativeModules;

/** The module on Android, or null (iOS, or a build without it). */
function nativeModule(): Record<string, unknown> | null {
  if (Platform.OS !== 'android' || NotificationChannels == null) return null;
  return NotificationChannels as Record<string, unknown>;
}

/** What the phone does with `channelId` now, or null when it cannot be told. */
export async function readChannelState(
  channelId: NotificationAndroidChannelId,
): Promise<ChannelReading | null> {
  const read = nativeModule()?.['getChannelState'];
  if (typeof read !== 'function') return null;
  try {
    const answer: unknown = await read(channelId);
    if (answer == null || typeof answer !== 'object') return null;
    const state: unknown = Reflect.get(answer, CHANNEL_READING_KEYS.state);
    const reason: unknown = Reflect.get(answer, CHANNEL_READING_KEYS.reason);
    const appEnabled: unknown = Reflect.get(answer, CHANNEL_READING_KEYS.appEnabled);
    if (!isState(state) || typeof appEnabled !== 'boolean') return null;
    if (reason == null) return { state, appEnabled };
    return isReason(reason) ? { state, reason, appEnabled } : null;
  } catch {
    return null;
  }
}

/**
 * Opens the phone's settings page for `channelId` (the app's notification
 * page when the channel page cannot help). Resolves whether a page opened;
 * false on iOS, without the module, or when it failed.
 */
export async function openChannelSettings(
  channelId: NotificationAndroidChannelId,
): Promise<boolean> {
  const open = nativeModule()?.['openChannelSettings'];
  if (typeof open !== 'function') return false;
  try {
    const opened: unknown = await open(channelId);
    return opened === true;
  } catch {
    return false;
  }
}
