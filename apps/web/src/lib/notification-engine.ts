import {
  apiErrorCode,
  ENGINE_NUMERIC_SETTING_BOUNDS,
  ENGINE_NUMERIC_SETTINGS,
  ENGINE_STATS_MAX_RANGE_DAYS,
  engineQuietHoursIssue,
  readApiError,
  FAVORITE_BACK_COPY_SLOTS,
  FAVORITE_BACK_FRAME_SLOTS,
  type EngineNumericSetting,
  type FavoriteBackCopySlot,
  NOTIFICATION_RENDER_RULES,
  type NotificationPreviewErrorCode,
  type NotificationRenderRule,
} from '@foodwaste/shared';

import { locales, type Locale } from '@/i18n/config';
import type { CopyViolation, EngineSettings } from '@/types/notification-engine';

/** Below this many sent pushes a rate says nothing yet (spec, "A/B and holdout"). */
export const MIN_SENT_FOR_RATES = 100;

/** The ranges the Performance tab offers, in Tunis days ending today. */
export const STATS_RANGE_DAYS = Object.freeze([7, 30, 90] as const);
export type StatsRangeDays = (typeof STATS_RANGE_DAYS)[number];

const TUNIS_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Africa/Tunis',
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/**
 * The Tunis calendar date of `now`, as numbers. Read from the parts, never
 * from the formatted string: its order and separators come from the runtime's
 * ICU data.
 */
function tunisDateOf(now: Date): { year: number; month: number; day: number } {
  const parts = TUNIS_DAY.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find(p => p.type === type)?.value);
  return { year: part('year'), month: part('month'), day: part('day') };
}

/** `YYYY-MM-DD` of a UTC midnight; `Date.UTC` carries an out-of-range day into the month before. */
const isoDay = (year: number, month: number, day: number): string =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);

/** Today on the Tunis calendar, `YYYY-MM-DD`: the day the backend's stats rows are keyed by. */
export function tunisDay(now: Date): string {
  const { year, month, day } = tunisDateOf(now);
  return isoDay(year, month, day);
}

/** The last `days` Tunis days, both ends included, as the stats route takes them. */
export function tunisDayRange(days: number, now: Date): { from: string; to: string } {
  const span = Math.min(Math.max(Math.trunc(days), 1), ENGINE_STATS_MAX_RANGE_DAYS);
  const { year, month, day } = tunisDateOf(now);
  return { from: isoDay(year, month, day - (span - 1)), to: isoDay(year, month, day) };
}

/** A rate to show, or null while fewer than `MIN_SENT_FOR_RATES` pushes were sent. */
export function shownRate(rate: number, sent: number): number | null {
  return sent >= MIN_SENT_FOR_RATES && Number.isFinite(rate) ? rate : null;
}

export type SettingsProblem =
  | { field: EngineNumericSetting; kind: 'range'; min: number; max: number }
  | { field: 'quietHours'; kind: 'quietRange' | 'quietShort' };

/**
 * What would stop this draft saving, field by field, from the bounds the
 * backend enforces. The server stays the judge; this only spares a round trip.
 */
export function settingsProblems(settings: EngineSettings): SettingsProblem[] {
  const problems: SettingsProblem[] = [];
  for (const field of ENGINE_NUMERIC_SETTINGS) {
    const { min, max } = ENGINE_NUMERIC_SETTING_BOUNDS[field];
    const value = settings[field];
    if (!Number.isInteger(value) || value < min || value > max) {
      problems.push({ field, kind: 'range', min, max });
    }
  }
  const quiet = engineQuietHoursIssue(settings.quietHours);
  if (quiet !== null) {
    problems.push({ field: 'quietHours', kind: quiet === 'range' ? 'quietRange' : 'quietShort' });
  }
  return problems;
}

/** Two drafts that would save the same settings. */
export function sameSettings(a: EngineSettings, b: EngineSettings): boolean {
  return (
    a.types.favorite_back.enabled === b.types.favorite_back.enabled &&
    a.quietHours.start === b.quietHours.start &&
    a.quietHours.end === b.quietHours.end &&
    ENGINE_NUMERIC_SETTINGS.every(field => a[field] === b[field])
  );
}

/** Each locale's wording as slot -> text. A slot absent from an override is the code default. */
export type CopyByLocale = Record<Locale, Partial<Record<FavoriteBackCopySlot, string>>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFrameSlot = (slot: FavoriteBackCopySlot): boolean =>
  (FAVORITE_BACK_FRAME_SLOTS as readonly string[]).includes(slot);

/**
 * Reads `{ en: { title, body, phrases: { … } } }` (the defaults or the
 * override the API sends as free-form objects) into slot texts per locale.
 * Anything that is not a string on a known slot is left out.
 */
export function readCopy(value: unknown): CopyByLocale {
  const source = isRecord(value) ? value : {};
  const out = { en: {}, fr: {}, ar: {} } as CopyByLocale;
  for (const locale of locales) {
    const local = source[locale];
    if (!isRecord(local)) continue;
    const phrases = isRecord(local['phrases']) ? local['phrases'] : {};
    for (const slot of FAVORITE_BACK_COPY_SLOTS) {
      const text = isFrameSlot(slot) ? local[slot] : phrases[slot];
      if (typeof text === 'string') out[locale][slot] = text;
    }
  }
  return out;
}

/**
 * The override in the API's shape; a locale with no slot is left out. Each
 * text is trimmed, as the server stores it, so a change of surrounding spaces
 * alone is no change.
 */
export function toCopyPayload(copy: CopyByLocale): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const locale of locales) {
    const local: Record<string, unknown> = {};
    const phrases: Record<string, string> = {};
    for (const slot of FAVORITE_BACK_COPY_SLOTS) {
      const typed = copy[locale][slot];
      if (typed === undefined) continue;
      const text = typed.trim();
      if (isFrameSlot(slot)) local[slot] = text;
      else phrases[slot] = text;
    }
    if (Object.keys(phrases).length > 0) local['phrases'] = phrases;
    if (Object.keys(local).length > 0) payload[locale] = local;
  }
  return payload;
}

/**
 * How many slots, over every locale, the override sets to a text other than
 * the code default (both trimmed). A slot overridden with the default's own
 * text is not counted: it reads the same as no override.
 */
export function changedSlotCount(copy: CopyByLocale, defaults: CopyByLocale): number {
  return locales.reduce(
    (sum, locale) =>
      sum +
      FAVORITE_BACK_COPY_SLOTS.filter(slot => {
        const text = copy[locale][slot];
        return text !== undefined && text.trim() !== (defaults[locale][slot] ?? '').trim();
      }).length,
    0,
  );
}

/**
 * Saving `draft` would change the stored wording (DESIGN.md §15.6): a slot
 * would send another push (its text, or its default when it has none, differs
 * once trimmed), or a stored override is reset. An override typed back to its
 * default text, or changed by spaces only, is no change. Resetting one that
 * holds the default's own text is: saving removes it, so the slot follows the
 * default again.
 */
export function wordingChanged(
  draft: CopyByLocale,
  saved: CopyByLocale,
  defaults: CopyByLocale,
): boolean {
  return locales.some(locale =>
    FAVORITE_BACK_COPY_SLOTS.some(slot => {
      const typed = draft[locale][slot];
      const stored = saved[locale][slot];
      if (typed === undefined && stored !== undefined) return true;
      const fallback = defaults[locale][slot] ?? '';
      return (typed ?? fallback).trim() !== (stored ?? fallback).trim();
    }),
  );
}

/**
 * A failure the preview labels (`wording.preview.failures.<rule>`): the shared
 * render rules, the only ones `checkNotification` returns. Anything else reads
 * as `other`.
 */
export const isPreviewFailureRule = (value: string): value is NotificationRenderRule =>
  (NOTIFICATION_RENDER_RULES as readonly string[]).includes(value);

/** `${locale}.${slot}`: where a violation is shown. */
export type SlotKey = `${Locale}.${FavoriteBackCopySlot}`;

/**
 * The violations of a draft by the slot they name (`copy.fr.phrases.stockScarce`
 * -> `fr.stockScarce`). A violation on no known slot goes under `form`, shown
 * above the slots.
 */
export function violationsBySlot(
  violations: readonly CopyViolation[],
): Map<SlotKey | 'form', CopyViolation[]> {
  const out = new Map<SlotKey | 'form', CopyViolation[]>();
  for (const violation of violations) {
    const parts = violation.field.split('.');
    const locale = locales.find(known => known === parts[1]);
    const slotName = parts[parts.length - 1];
    const slot = FAVORITE_BACK_COPY_SLOTS.find(known => known === slotName);
    const key: SlotKey | 'form' =
      parts[0] === 'copy' && locale !== undefined && slot !== undefined
        ? `${locale}.${slot}`
        : 'form';
    out.set(key, [...(out.get(key) ?? []), violation]);
  }
  return out;
}

const OBJECT_ID = /^[a-f\d]{24}$/i;

/** An offer id the preview route will accept (it answers 400 on anything else). */
export function isOfferId(value: string): boolean {
  return OBJECT_ID.test(value.trim());
}

/** The field errors of a refused save (`errors[]`, each translated), in the preview's violation shape. */
export function responseViolations(error: unknown): CopyViolation[] {
  const response = isRecord(error) ? error['response'] : undefined;
  const body = isRecord(response) ? response['data'] : undefined;
  const errors = isRecord(body) && Array.isArray(body['errors']) ? body['errors'] : [];
  return errors.flatMap((entry: unknown): CopyViolation[] => {
    if (!isRecord(entry)) return [];
    const { field, code, message } = entry;
    if (typeof field !== 'string' || typeof code !== 'string' || typeof message !== 'string') {
      return [];
    }
    return [{ field, code, message, params: isRecord(entry['params']) ? entry['params'] : {} }];
  });
}

/** The HTTP status of a failed request, or undefined when it never got an answer. */
export function apiStatus(error: unknown): number | undefined {
  const response = isRecord(error) ? error['response'] : undefined;
  const status = isRecord(response) ? response['status'] : undefined;
  return typeof status === 'number' ? status : undefined;
}

/** The translated field errors of a refused request, by field path. */
export function apiFieldErrors(error: unknown): Record<string, string> {
  const response = isRecord(error) ? error['response'] : undefined;
  return readApiError(isRecord(response) ? response['data'] : undefined).fieldErrors;
}

/** Typed to the shared list, so a renamed code fails type-check here. */
const OFFER_NOT_FOUND: NotificationPreviewErrorCode = 'OFFER_NOT_FOUND';

/**
 * The offer preview's "no such offer": `POST copy/favorite-back/preview/:offerId`
 * answers 404 `OFFER_NOT_FOUND` for an unknown or a deleted offer. Any other 404, such as an API that does not
 * have the route yet, is a failed preview, not a missing offer.
 */
export function isOfferNotFound(error: unknown): boolean {
  return apiErrorCode(error) === OFFER_NOT_FOUND;
}

/** Another admin saved since this draft was loaded (the API's 409 on a stale `baseVersion`). */
export function isStaleVersion(error: unknown): boolean {
  return apiStatus(error) === 409;
}
