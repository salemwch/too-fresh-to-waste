/**
 * Tier Configuration
 * Visual styling and thresholds for each loyalty tier.
 *
 * Thresholds sourced from backend loyalty.service.ts tier logic.
 */

import type { TierName } from '../types/loyalty.types';
import type { Translate } from '@/i18n/translate';

import { colorTokens } from '@/design-system/tokens/colors';

interface TierConfig {
  name: TierName;
  /** i18n key of the tier's display name. `name` is the wire value, never shown. */
  labelKey: string;
  gradientStart: string;
  gradientEnd: string;
  textColor: string;
  /** Minimum lifetime points to reach this tier */
  minPoints: number;
  /** Points multiplier applied to bag purchases */
  multiplier: number;
  icon: string;
}

/**
 * Ordered tier configs — index 0 is lowest, 3 is highest.
 * Thresholds are approximate; the backend is the source of truth for tier assignment.
 */
const TIER_CONFIGS: Record<TierName, TierConfig> = {
  Bronze: {
    name: 'Bronze',
    labelKey: 'loyalty.tiers.bronze',
    gradientStart: '#B87333',
    gradientEnd: '#CD7F32',
    textColor: '#FFFFFF',
    minPoints: 0,
    multiplier: 1.0,
    icon: 'shield-outline',
  },
  Silver: {
    name: 'Silver',
    labelKey: 'loyalty.tiers.silver',
    gradientStart: '#C0C0C0',
    gradientEnd: '#E8E8E8',
    textColor: colorTokens.base.neutral[900],
    minPoints: 400,
    multiplier: 1.2,
    icon: 'shield-half-outline',
  },
  Gold: {
    name: 'Gold',
    labelKey: 'loyalty.tiers.gold',
    gradientStart: '#FFD700',
    gradientEnd: '#DAA520',
    textColor: colorTokens.base.neutral[900],
    minPoints: 1200,
    multiplier: 1.5,
    icon: 'shield-checkmark-outline',
  },
  Platinum: {
    name: 'Platinum',
    labelKey: 'loyalty.tiers.platinum',
    gradientStart: '#1A1A2E',
    gradientEnd: '#16213E',
    textColor: '#FFFFFF',
    minPoints: 2700,
    multiplier: 2.0,
    icon: 'diamond-outline',
  },
};

/** Tier order, lowest first. Single source for every progression helper here. */
const ORDERED_TIERS: readonly TierName[] = ['Bronze', 'Silver', 'Gold', 'Platinum'];

/**
 * Each tier by its lower-case name: the API has sent 'silver' for Silver.
 *
 * A Map, not a lookup on TIER_CONFIGS: `TIER_CONFIGS[tier]` is an
 * inherited-property lookup, so a wire value named after anything on
 * Object.prototype - 'toString', 'constructor', 'valueOf' - would pass and hand
 * the caller a function where a TierConfig was expected.
 */
const TIER_BY_LOWER_NAME: ReadonlyMap<string, TierName> = new Map(
  ORDERED_TIERS.map(tier => [tier.toLowerCase(), tier]),
);

/** The tier a wire value names, whatever its case; undefined when it names none. */
function knownTier(tier: unknown): TierName | undefined {
  return typeof tier === 'string' ? TIER_BY_LOWER_NAME.get(tier.toLowerCase()) : undefined;
}

/**
 * Coerce a tier that came off the wire to one we actually have a config for.
 *
 * `currentTier` is typed `TierName`, but the value originates from the API and
 * a type is not a runtime check. A tier this file does not know - a legacy
 * account, a tier added server-side first - used to reach
 * `TIER_CONFIGS[currentTier].minPoints` and throw
 * "Cannot read property 'minPoints' of undefined", taking the whole Loyalty
 * screen into the error boundary rather than degrading.
 *
 * `indexOf` returning -1 was the second half of the same bug: an unknown tier
 * cleared the "already at the top tier" guard and then indexed `-1 + 1`, so
 * even without the throw it would have reported progress toward Bronze.
 *
 * A casing mismatch ('silver') is that tier, not an unknown one: the API has
 * sent it, and reading it as Bronze showed a Silver member Bronze's badge and
 * progress.
 *
 * Bronze is the right floor: it is the entry tier and what the backend itself
 * defaults to (`currentTier: doc.currentTier ?? 'Bronze'`).
 * i18n-exempt: 'Bronze' is a TierName value; its label comes from tierLabel.
 */
export function normalizeTier(tier: TierName): TierName {
  return knownTier(tier) ?? 'Bronze';
}

/**
 * What to call a tier, in the reader's language.
 *
 * A tier added on the server before this build knows it keeps the name the
 * server sent, as the leaderboard does for badges: calling it Bronze would tell
 * the member they lost a tier. Its colours and progress still fall back to
 * Bronze's (getTierConfig). No name at all is read as Bronze.
 */
export function tierLabel(tier: TierName, t: Translate): string {
  const known = knownTier(tier);
  if (known !== undefined) return t(TIER_CONFIGS[known].labelKey, {});
  return typeof tier === 'string' && tier.trim() !== ''
    ? tier
    : t(TIER_CONFIGS.Bronze.labelKey, {});
}

/**
 * Get the tier config for a given tier name.
 * Falls back to Bronze if the name is unrecognised.
 */
export function getTierConfig(tier: TierName): TierConfig {
  return TIER_CONFIGS[normalizeTier(tier)];
}

/**
 * Calculate progress (0..1) toward the next tier.
 * Returns 1 if the user is already at the highest tier (Platinum).
 */
export function getTierProgress(currentTier: TierName, lifetimePoints: number): number {
  const tier = normalizeTier(currentTier);
  const currentIdx = ORDERED_TIERS.indexOf(tier);

  if (currentIdx >= ORDERED_TIERS.length - 1) {
    return 1; // Already Platinum
  }

  const currentMin = TIER_CONFIGS[tier].minPoints;
  const nextTier = ORDERED_TIERS[currentIdx + 1];
  if (nextTier === undefined) return 1;
  const nextMin = TIER_CONFIGS[nextTier].minPoints;

  const range = nextMin - currentMin;
  if (range <= 0) return 1;

  const progress = (lifetimePoints - currentMin) / range;
  return Math.min(Math.max(progress, 0), 1);
}

/**
 * Get the number of points remaining to reach the next tier.
 * Returns 0 if already at Platinum.
 */
export function getPointsToNextTier(currentTier: TierName, lifetimePoints: number): number {
  const currentIdx = ORDERED_TIERS.indexOf(normalizeTier(currentTier));

  if (currentIdx >= ORDERED_TIERS.length - 1) return 0;

  const nextTier = ORDERED_TIERS[currentIdx + 1];
  if (nextTier === undefined) return 0;
  const nextMin = TIER_CONFIGS[nextTier].minPoints;

  return Math.max(nextMin - lifetimePoints, 0);
}
