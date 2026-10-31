/**
 * The Offers notification channel (Android), read and opened the same way by
 * the server report (NotificationService), Settings (FavoriteBackSettingRow)
 * and the consent sheet (FavoriteBackConsentHost).
 */

import { Linking } from 'react-native';

import { NotificationAndroidChannel } from '@foodwaste/shared';

import {
  openChannelSettings,
  readChannelState,
  type ChannelReading,
} from '@/native/NotificationChannels';
import { Logger } from '@/utils/logger';

/** What the phone does with the Offers channel now; null on iOS or when it cannot be read. */
export const readOffersChannel = (): Promise<ChannelReading | null> =>
  readChannelState(NotificationAndroidChannel.OFFERS);

/**
 * Whether to tell the user that only the Offers channel stops the alerts:
 * the channel (or its group) is off while the app's notifications are on. An
 * app-wide block is the app notice's to say, and a reading that cannot be
 * trusted (null) says nothing.
 */
export const isOffersChannelOff = (reading: ChannelReading | null): boolean =>
  reading !== null && reading.appEnabled && reading.state === 'disabled';

/** The Offers channel's page, or the app's settings when no channel page opened. */
export function openOffersChannelSettings(): Promise<void> {
  return openChannelSettings(NotificationAndroidChannel.OFFERS).then(async opened => {
    if (opened) return;
    try {
      await Linking.openSettings();
    } catch (error) {
      Logger.warn('Could not open the phone settings', {}, error as Error);
    }
  });
}
