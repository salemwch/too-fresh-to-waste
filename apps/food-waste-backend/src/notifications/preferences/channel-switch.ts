import { isRecord } from '../../common/utils/is-record.util';
import type { NotificationChannel } from '../types/notification.types';

/** The ways a notification can be delivered that a category switch controls. */
export type SwitchedType = 'push' | 'email' | 'sms';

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
  const entry: unknown =
    channels instanceof Map
      ? channels.get(channel)
      : isRecord(channels)
        ? channels[channel]
        : undefined;
  const value = isRecord(entry) ? entry[type] : undefined;
  return typeof value === 'boolean' ? value : undefined;
}
