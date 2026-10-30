import type { ErrorCode } from '../../../common/errors/catalog/en';

export interface QuietHours {
  /** "HH:mm", Tunis. */
  start: string;
  end: string;
}

export interface EngineSettings {
  types: { favorite_back: { enabled: boolean } };
  quietHours: QuietHours;
  maxPromotionalPerDay: number;
  peoplePerBag: number;
  waveIntervalMinutes: number;
  maxWaves: number;
  settleMinutes: number;
  minMinutesBeforePickupEnds: number;
  scarcityMaxLeft: number;
}

export const NUMERIC_SETTINGS = [
  'maxPromotionalPerDay',
  'peoplePerBag',
  'waveIntervalMinutes',
  'maxWaves',
  'settleMinutes',
  'minMinutesBeforePickupEnds',
  'scarcityMaxLeft',
] as const;
type NumericSetting = (typeof NUMERIC_SETTINGS)[number];

/** One table for the DTO (@Min / @Max) and the read clamp. Whole numbers only. */
export const NUMERIC_SETTING_BOUNDS: Readonly<
  Record<NumericSetting, { min: number; max: number; fallback: number }>
> = {
  maxPromotionalPerDay: { min: 1, max: 5, fallback: 3 },
  peoplePerBag: { min: 1, max: 10, fallback: 3 },
  waveIntervalMinutes: { min: 5, max: 60, fallback: 10 },
  maxWaves: { min: 1, max: 5, fallback: 3 },
  settleMinutes: { min: 1, max: 15, fallback: 2 },
  minMinutesBeforePickupEnds: { min: 15, max: 120, fallback: 30 },
  scarcityMaxLeft: { min: 1, max: 10, fallback: 5 },
};

/** Promotional pushes always have quiet hours: the window moves, it never turns off. */
export const QUIET_HOURS_BOUNDS = {
  startMin: '20:00',
  startMax: '23:59',
  endMin: '06:00',
  endMax: '10:00',
  minMinutes: 8 * 60,
} as const;

/**
 * The app books a pickup no sooner than 2 minutes from now
 * (apps/mobile/src/features/orders/screens/CheckoutScreen.tsx:451); the
 * cutoff floor must leave more than that, or a push could open an offer whose
 * last pickup can no longer be booked.
 */
export const APP_PICKUP_DATE_LEAD_MS = 2 * 60_000;

const fallbacks = Object.fromEntries(
  NUMERIC_SETTINGS.map(key => [key, NUMERIC_SETTING_BOUNDS[key].fallback]),
) as Record<NumericSetting, number>;

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = Object.freeze({
  types: Object.freeze({ favorite_back: Object.freeze({ enabled: true }) }),
  quietHours: Object.freeze({ start: '22:00', end: '08:00' }),
  ...fallbacks,
}) as EngineSettings;

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

interface SettingProblem {
  code: ErrorCode;
  params: Readonly<Record<string, string | number>>;
}

export function quietHoursProblem(quiet: QuietHours): SettingProblem | null {
  const { startMin, startMax, endMin, endMax, minMinutes } = QUIET_HOURS_BOUNDS;
  if (
    !HH_MM.test(quiet.start) ||
    !HH_MM.test(quiet.end) ||
    quiet.start < startMin ||
    quiet.start > startMax ||
    quiet.end < endMin ||
    quiet.end > endMax
  ) {
    return {
      code: 'NOTIFICATION_QUIET_HOURS_INVALID',
      params: { startMin, startMax, endMin, endMax },
    };
  }
  if (24 * 60 - minutesOf(quiet.start) + minutesOf(quiet.end) < minMinutes) {
    return { code: 'NOTIFICATION_QUIET_HOURS_TOO_SHORT', params: { hours: minMinutes / 60 } };
  }
  return null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A stored row as it may apply: every number inside its bounds (an integer
 * outside is moved to the nearest bound; anything that is not an integer is
 * the default), quiet hours valid or the default window, unknown keys
 * dropped. `clamped` names what was changed, for one Sentry warning.
 */
export function clampSettings(raw: unknown): { settings: EngineSettings; clamped: string[] } {
  const clamped: string[] = [];
  const stored = isRecord(raw) ? raw : {};
  const numbers = {} as Record<NumericSetting, number>;
  for (const key of NUMERIC_SETTINGS) {
    const { min, max, fallback } = NUMERIC_SETTING_BOUNDS[key];
    const value = stored[key];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      numbers[key] = fallback;
      clamped.push(key);
    } else {
      numbers[key] = Math.min(max, Math.max(min, value));
      if (numbers[key] !== value) {
        clamped.push(key);
      }
    }
  }
  const quiet = isRecord(stored['quietHours']) ? stored['quietHours'] : {};
  const quietHours: QuietHours =
    typeof quiet['start'] === 'string' &&
    typeof quiet['end'] === 'string' &&
    quietHoursProblem({ start: quiet['start'], end: quiet['end'] }) === null
      ? { start: quiet['start'], end: quiet['end'] }
      : { ...DEFAULT_ENGINE_SETTINGS.quietHours };
  if (quietHours.start !== quiet['start'] || quietHours.end !== quiet['end']) {
    clamped.push('quietHours');
  }
  const types = stored['types'];
  const favoriteBack = isRecord(types) ? types['favorite_back'] : undefined;
  const enabled = isRecord(favoriteBack) ? favoriteBack['enabled'] : undefined;
  if (typeof enabled !== 'boolean') {
    clamped.push('types');
  }
  const known = new Set<string>(Object.keys(DEFAULT_ENGINE_SETTINGS));
  clamped.push(...Object.keys(stored).filter(key => !known.has(key)));
  const settings: EngineSettings = {
    types: { favorite_back: { enabled: typeof enabled === 'boolean' ? enabled : true } },
    quietHours,
    ...numbers,
  };
  return { settings, clamped: isRecord(raw) ? clamped : ['settings'] };
}
