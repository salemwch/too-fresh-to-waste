/**
 * Android notification channels. DEFAULT is the manifest's
 * `default_notification_channel_id`; OFFERS carries promotional pushes, so a
 * user can mute offers in Android settings without muting their orders. The
 * app creates every channel here in MainActivity.createNotificationChannel
 * (mobile androidNotificationChannels.test.ts); a channel it did not create
 * would fall back to the default one.
 */
export const NotificationAndroidChannel = {
  DEFAULT: 'tftw_default',
  OFFERS: 'tftw_offers',
} as const;

export type NotificationAndroidChannelId =
  (typeof NotificationAndroidChannel)[keyof typeof NotificationAndroidChannel];
