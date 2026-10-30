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
  return config.get<string>(flag, 'false') === 'true';
}
