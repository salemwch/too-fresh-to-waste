import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

/**
 * Runtime feature flags. One reader for the endpoint that reports them to the
 * apps (`GET /config/features`) and for the server paths that must obey them.
 */
export const FeatureFlag = {
  /** Customer online payment (Konnect). Off until set to the string "true". */
  ONLINE_PAYMENT: 'FEATURE_ONLINE_PAYMENT',
  /**
   * Favourite-back pushes: the deploy-level kill switch over the engine's
   * sends and the app's consent prompt. Off until set to the string "true".
   */
  FAVORITE_BACK: 'FEATURE_FAVORITE_BACK',
  /**
   * Scheduled Surprise Bags (`src/availability/`): the bag listing and daily
   * bag routes, the sweep that alerts and publishes, and the release step that
   * gives each shop its default bag. Off until set to the string "true".
   */
  DAILY_AVAILABILITY: 'FEATURE_DAILY_AVAILABILITY',
} as const;

export type FeatureFlagKey = (typeof FeatureFlag)[keyof typeof FeatureFlag];

/**
 * Read on every call, never cached: a flag is a switch someone flips during an
 * incident, so its value must never be older than the process env.
 *
 * Only the exact string "true" turns a flag on. A value that fails to parse
 * must not enable a payment path.
 */
export function isFeatureEnabled(config: ConfigService, flag: FeatureFlagKey): boolean {
  return isFeatureOn(config.get<string>(flag, 'false'));
}

/**
 * The same rule on a raw value, for code that runs without Nest's config
 * (the release step reads `process.env`).
 */
export function isFeatureOn(value: string | undefined): boolean {
  return value === 'true';
}

/**
 * Kill switches: features that are on unless someone turns them off during an
 * incident. The opposite default to `FeatureFlag`, so they have their own set.
 */
export const KillSwitch = {
  /** New delivery orders. Existing delivery orders keep their whole lifecycle. */
  DELIVERY_ORDERS: 'FEATURE_DELIVERY_ORDERS',
  /** Every Google sign-in, existing accounts included. */
  GOOGLE_SIGN_IN: 'FEATURE_GOOGLE_SIGN_IN',
  /** New accounts made through Google; existing Google accounts still sign in. */
  GOOGLE_SIGNUP: 'FEATURE_GOOGLE_SIGNUP',
  /** Every public sign-up (email and Google). Admin and invitation creation stay. */
  NEW_SIGNUPS: 'FEATURE_NEW_SIGNUPS',
} as const;

export type KillSwitchKey = (typeof KillSwitch)[keyof typeof KillSwitch];

const killSwitchLogger = new Logger('KillSwitch');
const warnedValues = new Set<string>();

/**
 * Missing or empty = on; "true" = on; "false" = off (both trimmed, any case).
 * Any other value = off, with one warning per switch and value: a typo is
 * someone trying to turn the feature off, and refusing to boot over it would
 * keep the old process serving with the feature still on.
 *
 * Read on every call, never cached, like `isFeatureEnabled`.
 */
export function isKillSwitchOn(config: ConfigService, key: KillSwitchKey): boolean {
  const raw = config.get<unknown>(key);
  if (raw === undefined || raw === null) {
    return true;
  }
  const value = String(raw).trim().toLowerCase();
  if (value === '' || value === 'true') {
    return true;
  }
  if (value !== 'false') {
    const seen = `${key}=${value}`;
    if (!warnedValues.has(seen)) {
      warnedValues.add(seen);
      killSwitchLogger.warn(`${key} is "${String(raw)}", read as off (use "true" or "false")`);
    }
  }
  return false;
}
