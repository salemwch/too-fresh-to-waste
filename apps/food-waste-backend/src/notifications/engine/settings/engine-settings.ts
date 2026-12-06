import {
  ENGINE_NUMERIC_SETTING_BOUNDS,
  ENGINE_NUMERIC_SETTINGS,
  ENGINE_QUIET_HOURS_BOUNDS,
  type EngineNumericSetting,
  engineQuietHoursIssue,
} from '@foodwaste/shared';

import type { ErrorCode } from '../../../common/errors/catalog/en';
import { isRecord } from '../../../common/utils/is-record.util';

/** The message types the admin switches on and off: every type the engine sends. */
export const ENGINE_MESSAGE_TYPES = Object.freeze(['favorite_back', 'price_reduced'] as const);
export type EngineMessageType = (typeof ENGINE_MESSAGE_TYPES)[number];

export interface QuietHours {
  /** "HH:mm", Tunis. */
  start: string;
  end: string;
}

export interface EngineSettings {
  /** One switch per message type, each on by default. */
  types: Record<EngineMessageType, { enabled: boolean }>;
  quietHours: QuietHours;
  maxPromotionalPerDay: number;
  peoplePerBag: number;
  waveIntervalMinutes: number;
  maxWaves: number;
  settleMinutes: number;
  minMinutesBeforePickupEnds: number;
  scarcityMaxLeft: number;
}

/** The bounds live in '@foodwaste/shared', where the web admin reads them too. */
export const NUMERIC_SETTINGS = ENGINE_NUMERIC_SETTINGS;
type NumericSetting = EngineNumericSetting;
/** One table for the DTO (@Min / @Max) and the read clamp. Whole numbers only. */
export const NUMERIC_SETTING_BOUNDS = ENGINE_NUMERIC_SETTING_BOUNDS;
export const QUIET_HOURS_BOUNDS = ENGINE_QUIET_HOURS_BOUNDS;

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
  types: Object.freeze({
    favorite_back: Object.freeze({ enabled: true }),
    price_reduced: Object.freeze({ enabled: true }),
  }),
  quietHours: Object.freeze({ start: '22:00', end: '08:00' }),
  ...fallbacks,
}) as EngineSettings;

interface SettingProblem {
  code: ErrorCode;
  params: Readonly<Record<string, string | number>>;
}

export function quietHoursProblem(quiet: QuietHours): SettingProblem | null {
  const issue = engineQuietHoursIssue(quiet);
  if (issue === 'range') {
    const { startMin, startMax, endMin, endMax } = QUIET_HOURS_BOUNDS;
    return {
      code: 'NOTIFICATION_QUIET_HOURS_INVALID',
      params: { startMin, startMax, endMin, endMax },
    };
  }
  if (issue === 'too_short') {
    return {
      code: 'NOTIFICATION_QUIET_HOURS_TOO_SHORT',
      params: { hours: QUIET_HOURS_BOUNDS.minMinutes / 60 },
    };
  }
  return null;
}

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
  const types = isRecord(stored['types']) ? stored['types'] : {};
  const switches = {} as Record<EngineMessageType, { enabled: boolean }>;
  for (const type of ENGINE_MESSAGE_TYPES) {
    const entry = types[type];
    const enabled = isRecord(entry) ? entry['enabled'] : undefined;
    switches[type] = { enabled: typeof enabled === 'boolean' ? enabled : true };
    // A type added after a version was saved has no entry there: on, and not a clamp.
    const savedBefore = entry === undefined && type !== 'favorite_back';
    if (typeof enabled !== 'boolean' && !savedBefore && !clamped.includes('types')) {
      clamped.push('types');
    }
  }
  const known = new Set<string>(Object.keys(DEFAULT_ENGINE_SETTINGS));
  clamped.push(...Object.keys(stored).filter(key => !known.has(key)));
  const settings: EngineSettings = {
    types: switches,
    quietHours,
    ...numbers,
  };
  return { settings, clamped: isRecord(raw) ? clamped : ['settings'] };
}
