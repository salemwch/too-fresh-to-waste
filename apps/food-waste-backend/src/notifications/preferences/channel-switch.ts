import { isRecord } from '../../common/utils/is-record.util';
import type { NotificationChannel } from '../types/notification.types';

/** The ways a notification can be delivered that a category switch controls. */
export type SwitchedType = 'push' | 'email' | 'sms';

/** One category's stored entry (`channels.<channel>`) from a lean object or a hydrated Map. */
export function channelEntryOf(channels: unknown, channel: NotificationChannel): unknown {
  if (channels instanceof Map) {
    return channels.get(channel);
  }
  return isRecord(channels) ? channels[channel] : undefined;
}

/**
 * One category switch (`channels.<channel>.<type>`) from a lean object or a
 * hydrated Map; undefined when it is not a boolean, so the caller applies the
 * category's default.
 */
export function channelSwitchOf(
  channels: unknown,
  channel: NotificationChannel,
  type: SwitchedType,
): boolean | undefined {
  const entry = channelEntryOf(channels, channel);
  const value = isRecord(entry) ? entry[type] : undefined;
  return typeof value === 'boolean' ? value : undefined;
}
