/**
 * How a signed-in device reads in the Security screen's list. Pure, so it is
 * tested without the screen, and total: nothing here throws or renders
 * "Invalid Date" / "undefined".
 *
 * `describeDevice` matches the web's (`components/dashboard/security/
 * session-display.ts`): the same device reads the same on both.
 */

import { FALLBACK_LANGUAGE } from '@/i18n/fallbackLanguage';
import { pickupDateLabel } from '@/utils/pickupDay';
import { TUNIS_TIME_ZONE } from '@/utils/tunisCalendar';

import type { ActiveSession, SessionDeviceInfo } from '../services/sessionsService';

/** Name, platform and browser, without repeats: "Windows · Chrome". Null when none is known. */
export function describeDevice(device: SessionDeviceInfo | undefined): string | null {
  const parts = [device?.deviceName, device?.platform, device?.browser].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0,
  );
  // Some clients report the same string as both name and platform.
  const unique = [...new Set(parts.map(part => part.trim()))];
  return unique.length > 0 ? unique.join(' · ') : null;
}

const PHONE_PLATFORMS: ReadonlySet<string> = new Set(['android', 'ios']);

/** The Ionicons glyph for the device: a phone, a browser, or a computer. */
export function deviceIconName(device: SessionDeviceInfo | undefined): string {
  if (PHONE_PLATFORMS.has(device?.platform?.toLowerCase() ?? '')) return 'phone-portrait-outline';
  if (device?.browser !== undefined && device.browser !== '') return 'globe-outline';
  return 'laptop-outline';
}

const parsed = (iso: string | undefined): Date | null => {
  const time = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isNaN(time) ? null : new Date(time);
};

/** When the device was last active: its last refresh, else when it signed in; null when neither reads. */
export function lastActiveAt(
  session: Pick<ActiveSession, 'lastActivityAt' | 'createdAt'>,
): Date | null {
  return parsed(session.lastActivityAt) ?? parsed(session.createdAt);
}

/**
 * "14:05" in Tunis time, in the reader's language. Intl without time zone
 * data, or a language tag it rejects, falls back to plainer forms, never to
 * a throw.
 */
function tunisTimeLabel(date: Date, language: string): string {
  const options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  const inTunis: Intl.DateTimeFormatOptions = { ...options, timeZone: TUNIS_TIME_ZONE };
  for (const [locale, format] of [
    [language, inTunis],
    [FALLBACK_LANGUAGE, inTunis],
    [language, options],
  ] as const) {
    try {
      return date.toLocaleTimeString(locale, format);
    } catch {
      // The next, plainer attempt.
    }
  }
  return date.toLocaleTimeString(FALLBACK_LANGUAGE, options);
}

/** The date and time a "Last active" line shows, or null when no time reads. */
export function lastActiveParts(
  session: Pick<ActiveSession, 'lastActivityAt' | 'createdAt'>,
  language: string,
  today: string,
): { date: string; time: string } | null {
  const at = lastActiveAt(session);
  if (at === null) return null;
  return { date: pickupDateLabel(at, language, today), time: tunisTimeLabel(at, language) };
}
