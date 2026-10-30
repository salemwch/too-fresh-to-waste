/**
 * Android notification channels. DEFAULT is the manifest's
 * `default_notification_channel_id`; OFFERS carries promotional pushes, so a
 * user can mute offers in Android settings without muting their orders. Until
 * the app creates OFFERS (plan 2), Android shows those pushes on the default
 * channel.
 */
export const NotificationAndroidChannel = {
  DEFAULT: 'tftw_default',
  OFFERS: 'tftw_offers',
} as const;

export type NotificationAndroidChannelId =
  (typeof NotificationAndroidChannel)[keyof typeof NotificationAndroidChannel];
