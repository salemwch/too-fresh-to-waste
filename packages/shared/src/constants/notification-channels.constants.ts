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

/** How often an Android phone reports its Offers channel state again when it has not changed (24 h). */
export const OFFERS_CHANNEL_REPORT_INTERVAL_MS = 24 * 60 * 60 * 1000;
