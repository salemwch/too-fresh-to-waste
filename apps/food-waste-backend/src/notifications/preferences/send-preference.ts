import {
  NotificationChannel,
  NotificationTrigger,
  type NotificationType,
} from '../types/notification.types';

import { channelSwitchOf, type SwitchedType } from './channel-switch';

/**
 * The one preference check every send goes through: the legacy
 * `NotificationService` path, the admin routes that reach it, and the
 * notification engine. In order: the type's master switch, then the switch of
 * the trigger's category for that type. Owner decisions of 2026-11-18 and
 * 2026-11-22 in `.claude/work/notification-preference-gate.md`.
 */

export type ChannelSwitches = Readonly<Record<SwitchedType, boolean>>;

/**
 * The categories a person can switch. `security` is not one (owner,
 * 2026-11-22): it files account notices only, and those obey the master push
 * switch alone, so a stored security switch would be read by nothing.
 */
export type SettableChannel = Exclude<NotificationChannel, NotificationChannel.SECURITY>;

/** Each category's switches when the person never set them: new rows start here, and a missing value reads as this. */
export const CHANNEL_DEFAULTS: Readonly<Record<SettableChannel, ChannelSwitches>> = {
  [NotificationChannel.ORDER_UPDATES]: { push: true, email: true, sms: false },
  [NotificationChannel.PICKUP_REMINDERS]: { push: true, email: true, sms: true },
  [NotificationChannel.OFFERS]: { push: true, email: false, sms: false },
  [NotificationChannel.MARKETING]: { push: false, email: true, sms: false },
  [NotificationChannel.ADMIN]: { push: true, email: true, sms: false },
  // What leaderboard notices got before any category was read for them.
  [NotificationChannel.LEADERBOARD]: { push: true, email: true, sms: false },
  [NotificationChannel.DRIVER_JOBS]: { push: true, email: false, sms: false },
};

/** Every settable category, in the defaults table's order. */
export const SETTABLE_CHANNELS = Object.keys(CHANNEL_DEFAULTS) as readonly SettableChannel[];

/** Own keys only, so `constructor` is not a category. */
export const isSettableChannel = (key: string): key is SettableChannel =>
  Object.prototype.hasOwnProperty.call(CHANNEL_DEFAULTS, key);

/**
 * A category's switches as the person has them: each stored boolean, and the
 * category's default for any value never set (or not a boolean). The send
 * check (lean) and GET (hydrated) read through here, so what the settings show
 * is what decides. Every switch the app writes goes through Mongoose's Boolean
 * cast, so both see the same booleans; only a row edited by hand to hold
 * `"false"` or `0` would read as the default in the check and as false in GET.
 */
export function channelSwitchesOf(channels: unknown, channel: SettableChannel): ChannelSwitches {
  const defaults = CHANNEL_DEFAULTS[channel];
  return {
    push: channelSwitchOf(channels, channel, 'push') ?? defaults.push,
    email: channelSwitchOf(channels, channel, 'email') ?? defaults.email,
    sms: channelSwitchOf(channels, channel, 'sms') ?? defaults.sms,
  };
}

/** Every settable category as the person has it (GET). */
export function settableChannelsOf(channels: unknown): Record<SettableChannel, ChannelSwitches> {
  return Object.fromEntries(
    SETTABLE_CHANNELS.map(channel => [channel, channelSwitchesOf(channels, channel)]),
  ) as Record<SettableChannel, ChannelSwitches>;
}

/** The master switches a new preference row starts with, and what a person with no row reads as. */
export const NEW_ROW_MASTER_SWITCHES: ChannelSwitches = { push: true, email: true, sms: false };

/**
 * The master switches a stored row reads as when the field is missing: the
 * schema's defaults. Push is on only when stored as exactly `true`, the rule
 * `masterPushOn` applies for the consent read.
 */
export const STORED_MASTER_DEFAULTS: ChannelSwitches = { push: false, email: true, sms: false };

const MASTER_FIELD: Readonly<Record<SwitchedType, keyof PreferenceReadable>> = {
  push: 'globalPushEnabled',
  email: 'globalEmailEnabled',
  sms: 'globalSmsEnabled',
};

/**
 * The category of every trigger, one entry each: the switch that decides it
 * and the channel its stored notification is filed under. A trigger missing
 * here does not compile; a value outside the enum has no category and is
 * refused (`channelOfTrigger`), never filed under a guess.
 */
export const TRIGGER_CHANNEL: Readonly<Record<NotificationTrigger, NotificationChannel>> = {
  [NotificationTrigger.ORDER_CONFIRMED]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.PICKUP_READY]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.ORDER_COMPLETED]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.ORDER_CANCELLED]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.ORDER_DRIVER_ASSIGNED]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.ORDER_PICKED_UP_BY_DRIVER]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.ORDER_DELIVERED]: NotificationChannel.ORDER_UPDATES,
  // The shop's side of an order: the switch its new-order push always had (it was sent as ORDER_CONFIRMED).
  [NotificationTrigger.MERCHANT_NEW_ORDER]: NotificationChannel.ORDER_UPDATES,
  // The answer to something the customer sent, about their order: never muted with marketing.
  [NotificationTrigger.SOCIAL_POST_DECIDED]: NotificationChannel.ORDER_UPDATES,
  // A delivery the driver accepted is off: an order update, not a new job.
  [NotificationTrigger.DRIVER_ORDER_CANCELLED]: NotificationChannel.ORDER_UPDATES,
  [NotificationTrigger.PICKUP_REMINDER_2H]: NotificationChannel.PICKUP_REMINDERS,
  [NotificationTrigger.NEW_OFFER_NEARBY]: NotificationChannel.OFFERS,
  [NotificationTrigger.FAVORITE_BACK]: NotificationChannel.OFFERS,
  [NotificationTrigger.PRICE_REDUCED]: NotificationChannel.OFFERS,
  [NotificationTrigger.PERSONALIZED_PROMOTION]: NotificationChannel.MARKETING,
  [NotificationTrigger.WEEKLY_NEWSLETTER]: NotificationChannel.MARKETING,
  [NotificationTrigger.SECURITY_ALERT]: NotificationChannel.SECURITY,
  [NotificationTrigger.USER_STATUS_ACTIVE]: NotificationChannel.SECURITY,
  [NotificationTrigger.USER_STATUS_PENDING]: NotificationChannel.SECURITY,
  [NotificationTrigger.USER_STATUS_SUSPENDED]: NotificationChannel.SECURITY,
  [NotificationTrigger.USER_STATUS_BLOCKED]: NotificationChannel.SECURITY,
  [NotificationTrigger.USER_STATUS_SUSPENDED_CRITICAL]: NotificationChannel.SECURITY,
  [NotificationTrigger.USER_STATUS_BLOCKED_CRITICAL]: NotificationChannel.SECURITY,
  [NotificationTrigger.ESTABLISHMENT_APPROVED]: NotificationChannel.ADMIN,
  [NotificationTrigger.ESTABLISHMENT_REJECTED]: NotificationChannel.ADMIN,
  [NotificationTrigger.ESTABLISHMENT_STATUS_CHANGED]: NotificationChannel.ADMIN,
  [NotificationTrigger.ESTABLISHMENT_TRIAL_EXPIRING_SOON]: NotificationChannel.ADMIN,
  [NotificationTrigger.ESTABLISHMENT_TRIAL_EXPIRED]: NotificationChannel.ADMIN,
  [NotificationTrigger.ESTABLISHMENT_TRIAL_EXTENDED]: NotificationChannel.ADMIN,
  [NotificationTrigger.ESTABLISHMENT_SUBSCRIPTION_EXPIRED]: NotificationChannel.ADMIN,
  [NotificationTrigger.ADMIN_BROADCAST]: NotificationChannel.ADMIN,
  [NotificationTrigger.NEW_REVIEW]: NotificationChannel.ADMIN,
  // A shop's own Surprise Bags: merchant notices it can switch off, not account notices.
  [NotificationTrigger.DAILY_BAG_PUBLISH_PROMPT]: NotificationChannel.ADMIN,
  [NotificationTrigger.DAILY_BAG_AUTO_NOTICE]: NotificationChannel.ADMIN,
  [NotificationTrigger.LEADERBOARD_UNDER_ATTACK]: NotificationChannel.LEADERBOARD,
  [NotificationTrigger.LEADERBOARD_DETHRONED]: NotificationChannel.LEADERBOARD,
  [NotificationTrigger.SEASON_PRIZE_WON]: NotificationChannel.LEADERBOARD,
  [NotificationTrigger.SEASON_QUALIFY_REMINDER]: NotificationChannel.LEADERBOARD,
  [NotificationTrigger.PRIZE_CLAIMED]: NotificationChannel.LEADERBOARD,
  // A driver's jobs: a consumer-side answer about offers must not silence them.
  [NotificationTrigger.DRIVER_NEW_ORDER_NEARBY]: NotificationChannel.DRIVER_JOBS,
};

/**
 * Notices about the account itself: its security, a suspension, an approval or
 * rejection, the end of a trial or of a paid period, a delivery called off
 * under a driver. Their email and SMS ignore every switch, as for any
 * transactional message: someone who turned email off must still learn that
 * their account was suspended. Their push obeys the master push switch only
 * (owner, 2026-11-18), never a category switch (owner, 2026-11-22).
 */
export const ACCOUNT_NOTICE_TRIGGERS: ReadonlySet<NotificationTrigger> = new Set([
  NotificationTrigger.SECURITY_ALERT,
  NotificationTrigger.ESTABLISHMENT_APPROVED,
  NotificationTrigger.ESTABLISHMENT_REJECTED,
  NotificationTrigger.ESTABLISHMENT_STATUS_CHANGED,
  NotificationTrigger.ESTABLISHMENT_TRIAL_EXPIRING_SOON,
  NotificationTrigger.ESTABLISHMENT_TRIAL_EXPIRED,
  NotificationTrigger.ESTABLISHMENT_TRIAL_EXTENDED,
  NotificationTrigger.ESTABLISHMENT_SUBSCRIPTION_EXPIRED,
  // A delivery the driver accepted was called off because its store stopped:
  // a driver who muted order updates must still not go to collect it.
  NotificationTrigger.DRIVER_ORDER_CANCELLED,
  NotificationTrigger.USER_STATUS_ACTIVE,
  NotificationTrigger.USER_STATUS_PENDING,
  NotificationTrigger.USER_STATUS_SUSPENDED,
  NotificationTrigger.USER_STATUS_BLOCKED,
  NotificationTrigger.USER_STATUS_SUSPENDED_CRITICAL,
  NotificationTrigger.USER_STATUS_BLOCKED_CRITICAL,
]);

/** The category of a trigger that may come from outside the type system (a route, a queued job); undefined when it has none. */
export function channelOfTrigger(trigger: string): NotificationChannel | undefined {
  return Object.prototype.hasOwnProperty.call(TRIGGER_CHANNEL, trigger)
    ? TRIGGER_CHANNEL[trigger as NotificationTrigger]
    : undefined;
}

/** A preference row, lean or hydrated. Anything in it may be missing or malformed. */
export interface PreferenceReadable {
  channels?: unknown;
  globalPushEnabled?: unknown;
  globalEmailEnabled?: unknown;
  globalSmsEnabled?: unknown;
}

/** The fields the check reads, for a projection (narrows the read only: the check sees the same values without it). */
export const SEND_PREFERENCE_FIELDS =
  'channels globalPushEnabled globalEmailEnabled globalSmsEnabled';

export type SendPreferenceBlock = 'master_off' | 'category_off';

/** Own keys only: a type such as `constructor` must not read a prototype member as a switch. */
const isSwitchedType = (type: string): type is SwitchedType =>
  Object.prototype.hasOwnProperty.call(MASTER_FIELD, type);

function masterOn(prefs: PreferenceReadable | null | undefined, type: SwitchedType): boolean {
  if (prefs === null || prefs === undefined) {
    return NEW_ROW_MASTER_SWITCHES[type];
  }
  const stored = prefs[MASTER_FIELD[type]];
  return typeof stored === 'boolean' ? stored : STORED_MASTER_DEFAULTS[type];
}

/**
 * Which of the person's switches stops this send, or null when none does.
 * An account notice's email and SMS always go; its push stops only at the
 * master switch.
 */
export function sendPreferenceBlockOf(
  prefs: PreferenceReadable | null | undefined,
  trigger: NotificationTrigger,
  type: NotificationType | `${NotificationType}`,
): SendPreferenceBlock | null {
  // In-app notices are not switched; a type outside the enum is not either,
  // and dispatch refuses it ("Unsupported notification type"), as before.
  if (!isSwitchedType(type)) {
    return null;
  }
  const accountNotice = ACCOUNT_NOTICE_TRIGGERS.has(trigger);
  if (accountNotice && type !== 'push') {
    return null;
  }
  if (!masterOn(prefs, type)) {
    return 'master_off';
  }
  if (accountNotice) {
    return null;
  }
  const channel = TRIGGER_CHANNEL[trigger];
  // Unreachable: every trigger filed under a channel that is not a switch is
  // an account notice, returned above (send-preference.spec.ts holds it).
  if (!isSettableChannel(channel)) {
    return null;
  }
  return channelSwitchesOf(prefs?.channels, channel)[type] ? null : 'category_off';
}
