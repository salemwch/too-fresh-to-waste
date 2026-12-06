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
 * by its code name). The backend `shared-error-codes.spec.ts` holds every one to
 * the catalogs, and `copy-guard.spec.ts` to the guard's own table.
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

/**
 * Every rule the push-wording guard (backend `copy/copy-guard.ts`) names. The
 * guard's rule type is this list, and its `GUARD_ERROR_CODES` maps each one to
 * a `NOTIFICATION_COPY_*` code, so a rule added here does not compile there
 * until it has its code.
 */
export const NOTIFICATION_COPY_RULES = Object.freeze([
  'empty',
  'too_long',
  'lead_position',
  'hidden_characters',
  'token_not_allowed',
  'token_required',
  'urgency_word',
  'free_word',
  'capitals',
  'emoji',
  'exclamation',
  'link',
] as const);
export type NotificationCopyRule = (typeof NOTIFICATION_COPY_RULES)[number];

/**
 * The rules a rendered push can break: the backend's `checkNotification`
 * returns only these (its result type), and the preview sends them as a
 * form's `failures`. The web labels each one.
 */
export const NOTIFICATION_RENDER_RULES = Object.freeze([
  'empty',
  'hidden_characters',
  'too_long',
  'token_not_allowed',
  'lead_position',
  'emoji',
  'exclamation',
] as const satisfies readonly NotificationCopyRule[]);
export type NotificationRenderRule = (typeof NOTIFICATION_RENDER_RULES)[number];

/**
 * Refusals of a wording preview the web words itself: `OFFER_NOT_FOUND` (no
 * offer has this id, or it was deleted) is said next to the id field, not as a
 * generic failure.
 */
export const NOTIFICATION_PREVIEW_ERROR_CODES = Object.freeze(['OFFER_NOT_FOUND'] as const);
export type NotificationPreviewErrorCode = (typeof NOTIFICATION_PREVIEW_ERROR_CODES)[number];

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Why a quiet-hours window cannot be saved, or null: `range` when either end
 * is malformed or outside its bounds, `too_short` when it lasts under
 * `minMinutes`. The backend maps each to its error code; the web admin checks
 * a draft with it before saving.
 */
export function engineQuietHoursIssue(quiet: {
  start: string;
  end: string;
}): 'range' | 'too_short' | null {
  const { startMin, startMax, endMin, endMax, minMinutes } = ENGINE_QUIET_HOURS_BOUNDS;
  if (
    !HH_MM.test(quiet.start) ||
    !HH_MM.test(quiet.end) ||
    quiet.start < startMin ||
    quiet.start > startMax ||
    quiet.end < endMin ||
    quiet.end > endMax
  ) {
    return 'range';
  }
  return 24 * 60 - minutesOf(quiet.start) + minutesOf(quiet.end) < minMinutes ? 'too_short' : null;
}

/** Why an offer's facts stop a send (re-read at dispatch). */
export const ENGINE_FACTS_REASONS = Object.freeze([
  'offer_gone',
  'shop_inactive',
  'invalid_facts',
  'not_orderable',
] as const);

/**
 * Why the offer itself cannot be announced now: the admin offer preview's
 * `reason`. `price_not_reduced` is `price_reduced` only: the offer's price is
 * no longer below the day's starting price.
 */
export const ENGINE_OFFER_CHECK_REASONS = Object.freeze([
  'type_disabled',
  ...ENGINE_FACTS_REASONS,
  'pickup_ending',
  'price_not_reduced',
] as const);
export type EngineOfferCheckReason = (typeof ENGINE_OFFER_CHECK_REASONS)[number];

/** Why one person is not told. */
export const ENGINE_RECIPIENT_REASONS = Object.freeze([
  'user_ineligible',
  'not_favourite',
  'offer_muted',
  'owner',
  'open_order',
] as const);

export const ENGINE_SKIP_REASONS = Object.freeze([
  ...ENGINE_OFFER_CHECK_REASONS,
  ...ENGINE_RECIPIENT_REASONS,
  'no_consent',
  'push_disabled',
  'category_off',
  'os_denied',
  'channel_off',
  'invalid_copy',
  'cap_reached',
] as const);
export const ENGINE_FAIL_REASONS = Object.freeze([
  'no_device',
  'rejected',
  'transient_exhausted',
  'claims_exhausted',
] as const);
/** FCM may have shown it: never sent again. */
export const ENGINE_UNKNOWN_REASONS = Object.freeze(['ambiguous', 'lease_expired'] as const);

/** Every reason a send row can end on; the stats split skipped / failed / unknown by these. */
export const ENGINE_SEND_REASONS = Object.freeze([
  ...ENGINE_SKIP_REASONS,
  ...ENGINE_FAIL_REASONS,
  ...ENGINE_UNKNOWN_REASONS,
] as const);
export type EngineSendReason = (typeof ENGINE_SEND_REASONS)[number];
