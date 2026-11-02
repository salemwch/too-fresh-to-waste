/**
 * The notification engine's admin contract, read by the backend (DTO bounds,
 * the read clamp, the stats route, the wording guard) and by the web admin
 * (field hints, client checks, the wording editor). One table, so the two
 * cannot drift.
 */

/** Whole numbers only. `fallback` is the code default and the clamp's answer to a non-integer. */
export const ENGINE_NUMERIC_SETTING_BOUNDS = Object.freeze({
  maxPromotionalPerDay: Object.freeze({ min: 1, max: 5, fallback: 3 }),
  peoplePerBag: Object.freeze({ min: 1, max: 10, fallback: 3 }),
  waveIntervalMinutes: Object.freeze({ min: 5, max: 60, fallback: 10 }),
  maxWaves: Object.freeze({ min: 1, max: 5, fallback: 3 }),
  settleMinutes: Object.freeze({ min: 1, max: 15, fallback: 2 }),
  minMinutesBeforePickupEnds: Object.freeze({ min: 15, max: 120, fallback: 30 }),
  scarcityMaxLeft: Object.freeze({ min: 1, max: 10, fallback: 5 }),
} as const);

export type EngineNumericSetting = keyof typeof ENGINE_NUMERIC_SETTING_BOUNDS;

export const ENGINE_NUMERIC_SETTINGS = Object.freeze(
  Object.keys(ENGINE_NUMERIC_SETTING_BOUNDS) as EngineNumericSetting[],
);

/** Promotional pushes always have quiet hours: the window moves, it never turns off. "HH:mm", Tunis. */
export const ENGINE_QUIET_HOURS_BOUNDS = Object.freeze({
  startMin: '20:00',
  startMax: '23:59',
  endMin: '06:00',
  endMax: '10:00',
  minMinutes: 8 * 60,
} as const);

/** `GET /admin/notifications/engine/stats` reads at most this many Tunis days, both ends included. */
export const ENGINE_STATS_MAX_RANGE_DAYS = 92;

/** One wording per locale: the frame (title, body) and the fact phrases the code picks from. */
export const FAVORITE_BACK_FRAME_SLOTS = Object.freeze(['title', 'body'] as const);
export const FAVORITE_BACK_PHRASE_SLOTS = Object.freeze([
  'priceDiscount',
  'priceOnly',
  'stockScarce',
  'stockPlenty',
  'pickupToday',
  'pickupTomorrow',
  'pickupDate',
] as const);
export type FavoriteBackFrameSlot = (typeof FAVORITE_BACK_FRAME_SLOTS)[number];
export type FavoriteBackPhraseSlot = (typeof FAVORITE_BACK_PHRASE_SLOTS)[number];
export type FavoriteBackCopySlot = FavoriteBackFrameSlot | FavoriteBackPhraseSlot;
export const FAVORITE_BACK_COPY_SLOTS: readonly FavoriteBackCopySlot[] = Object.freeze([
  ...FAVORITE_BACK_FRAME_SLOTS,
  ...FAVORITE_BACK_PHRASE_SLOTS,
]);

/** Longest text one slot may be saved as (raw characters), before any rendering. */
export const COPY_TEXT_MAX = 300;

/**
 * The refusals of an admin wording, one per slot, locale and rule. The web
 * shows each on its slot in its own words (the server's message names the slot
 * by its code name), so `shared-error-codes.spec.ts` holds every one to the
 * catalogs and to the guard's own table.
 */
export const NOTIFICATION_COPY_ERROR_CODES = Object.freeze([
  'NOTIFICATION_COPY_LOCALE_MISSING',
  'NOTIFICATION_COPY_EMPTY',
  'NOTIFICATION_COPY_TOO_LONG',
  'NOTIFICATION_COPY_LEAD_POSITION',
  'NOTIFICATION_COPY_HIDDEN_CHARACTERS',
  'NOTIFICATION_COPY_TOKEN_NOT_ALLOWED',
  'NOTIFICATION_COPY_TOKEN_REQUIRED',
  'NOTIFICATION_COPY_URGENCY_WORD',
  'NOTIFICATION_COPY_FREE_WORD',
  'NOTIFICATION_COPY_CAPITALS',
  'NOTIFICATION_COPY_EMOJI',
  'NOTIFICATION_COPY_EXCLAMATION',
  'NOTIFICATION_COPY_LINK',
] as const);
export type NotificationCopyErrorCode = (typeof NOTIFICATION_COPY_ERROR_CODES)[number];
