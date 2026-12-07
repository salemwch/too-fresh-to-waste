/**
 * The one preference check (`sendPreferenceBlockOf`) and the tables it reads:
 * every trigger's category, every category's defaults. The trigger list below
 * is written out by hand, one line per trigger (owner, 2026-11-22): a trigger
 * added to the enum fails here until its category is chosen.
 */
import {
  NotificationChannel,
  NotificationTrigger,
  NotificationType,
} from '../../types/notification.types';
import {
  ACCOUNT_NOTICE_TRIGGERS,
  CHANNEL_DEFAULTS,
  channelOfTrigger,
  channelSwitchesOf,
  isSettableChannel,
  sendPreferenceBlockOf,
  SETTABLE_CHANNELS,
  settableChannelsOf,
  TRIGGER_CHANNEL,
  type PreferenceReadable,
} from '../send-preference';

const T = NotificationTrigger;
const C = NotificationChannel;
const on = { globalPushEnabled: true, globalEmailEnabled: true, globalSmsEnabled: true };

const EXPECTED_CATEGORY: ReadonlyArray<[NotificationTrigger, NotificationChannel]> = [
  [T.ORDER_CONFIRMED, C.ORDER_UPDATES],
  [T.PICKUP_READY, C.ORDER_UPDATES],
  [T.ORDER_COMPLETED, C.ORDER_UPDATES],
  [T.ORDER_CANCELLED, C.ORDER_UPDATES],
  [T.ORDER_DRIVER_ASSIGNED, C.ORDER_UPDATES],
  [T.ORDER_PICKED_UP_BY_DRIVER, C.ORDER_UPDATES],
  [T.ORDER_DELIVERED, C.ORDER_UPDATES],
  [T.MERCHANT_NEW_ORDER, C.ORDER_UPDATES],
  [T.SOCIAL_POST_DECIDED, C.ORDER_UPDATES],
  [T.DRIVER_ORDER_CANCELLED, C.ORDER_UPDATES],
  [T.PICKUP_REMINDER_2H, C.PICKUP_REMINDERS],
  [T.NEW_OFFER_NEARBY, C.OFFERS],
  [T.FAVORITE_BACK, C.OFFERS],
  [T.PRICE_REDUCED, C.OFFERS],
  [T.PERSONALIZED_PROMOTION, C.MARKETING],
  [T.WEEKLY_NEWSLETTER, C.MARKETING],
  [T.SECURITY_ALERT, C.SECURITY],
  [T.USER_STATUS_ACTIVE, C.SECURITY],
  [T.USER_STATUS_PENDING, C.SECURITY],
  [T.USER_STATUS_SUSPENDED, C.SECURITY],
  [T.USER_STATUS_BLOCKED, C.SECURITY],
  [T.USER_STATUS_SUSPENDED_CRITICAL, C.SECURITY],
  [T.USER_STATUS_BLOCKED_CRITICAL, C.SECURITY],
  [T.ESTABLISHMENT_APPROVED, C.ADMIN],
  [T.ESTABLISHMENT_REJECTED, C.ADMIN],
  [T.ESTABLISHMENT_STATUS_CHANGED, C.ADMIN],
  [T.ESTABLISHMENT_TRIAL_EXPIRING_SOON, C.ADMIN],
  [T.ESTABLISHMENT_TRIAL_EXPIRED, C.ADMIN],
  [T.ESTABLISHMENT_TRIAL_EXTENDED, C.ADMIN],
  [T.ESTABLISHMENT_SUBSCRIPTION_EXPIRED, C.ADMIN],
  [T.ADMIN_BROADCAST, C.ADMIN],
  [T.NEW_REVIEW, C.ADMIN],
  [T.DAILY_BAG_PUBLISH_PROMPT, C.ADMIN],
  [T.DAILY_BAG_AUTO_NOTICE, C.ADMIN],
  [T.LEADERBOARD_UNDER_ATTACK, C.LEADERBOARD],
  [T.LEADERBOARD_DETHRONED, C.LEADERBOARD],
  [T.SEASON_PRIZE_WON, C.LEADERBOARD],
  [T.SEASON_QUALIFY_REMINDER, C.LEADERBOARD],
  [T.PRIZE_CLAIMED, C.LEADERBOARD],
  [T.DRIVER_NEW_ORDER_NEARBY, C.DRIVER_JOBS],
];

describe('every trigger has exactly one category', () => {
  it('lists every registered trigger exactly once', () => {
    const listed = EXPECTED_CATEGORY.map(([trigger]) => trigger);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...Object.values(NotificationTrigger)].sort());
  });

  it('the table holds those triggers and no others', () => {
    expect(Object.keys(TRIGGER_CHANNEL).sort()).toEqual(
      [...Object.values(NotificationTrigger)].sort(),
    );
  });

  it.each(EXPECTED_CATEGORY)('%s is filed and switched under %s', (trigger, channel) => {
    expect(Object.values(NotificationChannel)).toContain(channel);
    expect(TRIGGER_CHANNEL[trigger]).toBe(channel);
    expect(channelOfTrigger(trigger)).toBe(channel);
  });

  it.each(['not_a_trigger', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'a value outside the enum (%p) has no category, never a fallback',
    value => {
      expect(channelOfTrigger(value)).toBeUndefined();
    },
  );
});

describe('every settable category has explicit defaults', () => {
  it('every channel is settable except security (owner, 2026-11-22)', () => {
    expect([...SETTABLE_CHANNELS].sort()).toEqual(
      Object.values(NotificationChannel)
        .filter(channel => channel !== C.SECURITY)
        .sort(),
    );
    expect(isSettableChannel(C.SECURITY)).toBe(false);
    expect(isSettableChannel('constructor')).toBe(false);
  });

  // A trigger filed under a channel nobody can switch must not read a switch:
  // the account notices are the only ones that skip the category.
  it('every trigger filed under a channel that is not a switch is an account notice', () => {
    const unswitched = Object.values(NotificationTrigger).filter(
      trigger => !isSettableChannel(TRIGGER_CHANNEL[trigger]),
    );
    expect(unswitched.length).toBeGreaterThan(0);
    expect(unswitched.filter(trigger => !ACCOUNT_NOTICE_TRIGGERS.has(trigger))).toEqual([]);
  });

  it.each(SETTABLE_CHANNELS)('%s states push, email and SMS', channel => {
    const defaults = CHANNEL_DEFAULTS[channel];
    expect(Object.keys(defaults).sort()).toEqual(['email', 'push', 'sms']);
    expect(Object.values(defaults).every(value => typeof value === 'boolean')).toBe(true);
  });

  // The five settable rows new rows have always started with, and the two the
  // owner chose on 2026-11-22; security is not a switch.
  it('holds exactly these defaults', () => {
    expect(CHANNEL_DEFAULTS).toEqual({
      [C.ORDER_UPDATES]: { push: true, email: true, sms: false },
      [C.PICKUP_REMINDERS]: { push: true, email: true, sms: true },
      [C.OFFERS]: { push: true, email: false, sms: false },
      [C.MARKETING]: { push: false, email: true, sms: false },
      [C.ADMIN]: { push: true, email: true, sms: false },
      [C.LEADERBOARD]: { push: true, email: true, sms: false },
      [C.DRIVER_JOBS]: { push: true, email: false, sms: false },
    });
  });
});

describe('a category as the person has it', () => {
  it('stored booleans win, anything else reads as the default', () => {
    const channels = { offers: { push: false, email: 'yes' } };
    expect(channelSwitchesOf(channels, C.OFFERS)).toEqual({
      push: false,
      email: false,
      sms: false,
    });
    expect(channelSwitchesOf(new Map([[C.MARKETING, { push: true }]]), C.MARKETING)).toEqual({
      push: true,
      email: true,
      sms: false,
    });
    expect(channelSwitchesOf(undefined, C.DRIVER_JOBS)).toEqual(CHANNEL_DEFAULTS[C.DRIVER_JOBS]);
  });

  it('lists every settable category and never security', () => {
    const listed = settableChannelsOf({ security: { push: false }, offers: { push: false } });
    expect(Object.keys(listed).sort()).toEqual([...SETTABLE_CHANNELS].sort());
    expect(listed[C.OFFERS]).toEqual({ push: false, email: false, sms: false });
  });

  // What GET shows is what the check reads, for every category and type.
  it.each(SETTABLE_CHANNELS)('the check reads %s as GET shows it', channel => {
    const channels = { [channel]: { push: false, sms: true } };
    const shown = settableChannelsOf(channels)[channel];
    const trigger = EXPECTED_CATEGORY.find(
      ([t, c]) => c === channel && !ACCOUNT_NOTICE_TRIGGERS.has(t),
    )?.[0];
    if (trigger === undefined) {
      throw new Error(`no trigger reads the ${channel} switches`);
    }
    for (const type of ['push', 'email', 'sms'] as const) {
      const prefs = { ...on, channels };
      expect(sendPreferenceBlockOf(prefs, trigger, type) === null).toBe(shown[type]);
    }
  });
});
const withChannel = (
  channel: NotificationChannel,
  switches: Record<string, unknown>,
  master: PreferenceReadable = on,
): PreferenceReadable => ({ ...master, channels: { [channel]: switches } });

type Case = [
  string,
  PreferenceReadable | null,
  NotificationTrigger,
  `${NotificationType}`,
  'master_off' | 'category_off' | null,
];

describe('sendPreferenceBlockOf', () => {
  it.each<Case>([
    ['no row: new-row defaults, push on', null, T.ORDER_CONFIRMED, 'push', null],
    [
      'no row: marketing push is off by default',
      null,
      T.PERSONALIZED_PROMOTION,
      'push',
      'category_off',
    ],
    ['no row: offers email is off by default', null, T.NEW_OFFER_NEARBY, 'email', 'category_off'],
    ['no row: SMS master is off', null, T.PICKUP_REMINDER_2H, 'sms', 'master_off'],
    ['stored row without the master field: push off', {}, T.ORDER_CONFIRMED, 'push', 'master_off'],
    ['stored row without the master field: email on', {}, T.ORDER_CONFIRMED, 'email', null],
    ['stored row without the master field: SMS off', {}, T.PICKUP_REMINDER_2H, 'sms', 'master_off'],
    [
      'master push not exactly true is off',
      { globalPushEnabled: 'true' },
      T.ORDER_CONFIRMED,
      'push',
      'master_off',
    ],
    [
      'master push off',
      { ...on, globalPushEnabled: false },
      T.ORDER_CONFIRMED,
      'push',
      'master_off',
    ],
    [
      'master email off',
      { ...on, globalEmailEnabled: false },
      T.ORDER_CONFIRMED,
      'email',
      'master_off',
    ],
    [
      'master SMS off',
      { ...on, globalSmsEnabled: false },
      T.PICKUP_REMINDER_2H,
      'sms',
      'master_off',
    ],
    [
      'category push off',
      withChannel(C.ORDER_UPDATES, { push: false }),
      T.ORDER_CONFIRMED,
      'push',
      'category_off',
    ],
    [
      'category email off',
      withChannel(C.ORDER_UPDATES, { email: false }),
      T.ORDER_CONFIRMED,
      'email',
      'category_off',
    ],
    [
      'category push on overrides an off default',
      withChannel(C.MARKETING, { push: true }),
      T.PERSONALIZED_PROMOTION,
      'push',
      null,
    ],
    [
      'a malformed category value reads as the default',
      withChannel(C.MARKETING, { push: 'yes' }),
      T.PERSONALIZED_PROMOTION,
      'push',
      'category_off',
    ],
    [
      'a category missing from the row reads as its default',
      on,
      T.LEADERBOARD_DETHRONED,
      'push',
      null,
    ],
    [
      'channels stored as a Map',
      { ...on, channels: new Map([[C.OFFERS, { push: false }]]) },
      T.FAVORITE_BACK,
      'push',
      'category_off',
    ],
    [
      'a driver who turned offers off still gets jobs',
      withChannel(C.OFFERS, { push: false }),
      T.DRIVER_NEW_ORDER_NEARBY,
      'push',
      null,
    ],
    [
      'a driver who turned jobs off gets none',
      withChannel(C.DRIVER_JOBS, { push: false }),
      T.DRIVER_NEW_ORDER_NEARBY,
      'push',
      'category_off',
    ],
    [
      'account notice: master push off silences its push',
      { ...on, globalPushEnabled: false },
      T.USER_STATUS_SUSPENDED,
      'push',
      'master_off',
    ],
    [
      'account notice: a category switch does not',
      withChannel(C.SECURITY, { push: false }),
      T.SECURITY_ALERT,
      'push',
      null,
    ],
    [
      'account notice: email goes whatever the switches',
      { globalEmailEnabled: false, channels: { security: { email: false } } },
      T.USER_STATUS_SUSPENDED,
      'email',
      null,
    ],
    [
      'account notice: SMS goes whatever the switches',
      { globalSmsEnabled: false },
      T.SECURITY_ALERT,
      'sms',
      null,
    ],
    [
      'in-app is never switched',
      { ...on, globalPushEnabled: false, globalEmailEnabled: false },
      T.ORDER_CONFIRMED,
      'in_app',
      null,
    ],
  ])('%s', (_name, prefs, trigger, type, expected) => {
    expect(sendPreferenceBlockOf(prefs, trigger, type)).toBe(expected);
  });

  // An old queued job or a route override can carry any string: no switch is
  // read for it (no prototype member either), and dispatch refuses it.
  it.each(['fax', 'constructor', '__proto__', 'toString'])(
    'a type outside the enum (%p) reads no switch',
    type => {
      const allOff = {
        globalPushEnabled: false,
        globalEmailEnabled: false,
        globalSmsEnabled: false,
      };
      expect(
        sendPreferenceBlockOf(allOff, T.ORDER_CONFIRMED, type as `${NotificationType}`),
      ).toBeNull();
    },
  );

  it.each([...ACCOUNT_NOTICE_TRIGGERS])(
    '%s is an account notice: master off stops its push only',
    trigger => {
      const masterOff = {
        globalPushEnabled: false,
        globalEmailEnabled: false,
        globalSmsEnabled: false,
      };
      expect(sendPreferenceBlockOf(masterOff, trigger, 'push')).toBe('master_off');
      expect(sendPreferenceBlockOf(masterOff, trigger, 'email')).toBeNull();
      expect(sendPreferenceBlockOf(masterOff, trigger, 'sms')).toBeNull();
    },
  );
});
