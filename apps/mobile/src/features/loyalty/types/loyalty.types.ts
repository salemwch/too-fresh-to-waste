/**
 * Loyalty Types
 * Type definitions matching the backend loyalty schema exactly.
 *
 * Source: apps/food-waste-backend/src/loyalty/schemas/loyalty-account.schema.ts
 * Source: apps/food-waste-backend/src/loyalty/dto/loyalty-account.dto.ts
 */

import type { ApiSchemas, LoyaltyAccount as SharedLoyaltyAccount } from '@foodwaste/shared';

// ============================================================================
// Shared types — re-exported from @foodwaste/shared (single source of truth)
// ============================================================================
export { BadgeType, PointReasonCode } from '@foodwaste/shared';

export type {
  TierName,
  Badge,
  PointTransaction,
  PointReasonParams,
  GamificationStats,
  LoginStreakResponse,
  ReferralLinkResponse,
} from '@foodwaste/shared';

// ============================================================================
// Heroes Wall consent
// ============================================================================

/**
 * Consent to appear on the public Heroes Wall (toofreshtowaste.com/heroes).
 * Both switches are off by default, and `showPhoto` can only be true while
 * `optedIn` is: the backend normalises `off + photo` away and the app never
 * sends it.
 */
export interface HeroWallConsent {
  optedIn: boolean;
  showPhoto: boolean;
  optedInAt: string | null;
  updatedAt: string | null;
}

/** What `PATCH /loyalty/hero-wall` takes: the whole consent, every time. */
export interface HeroWallChoice {
  optedIn: boolean;
  showPhoto: boolean;
}

/** What `PATCH /loyalty/hero-wall` answers with, under `data`. */
export interface HeroWallConsentUpdate extends HeroWallChoice {
  optedInAt: string | null;
}

/**
 * The account as `GET /loyalty/account` returns it.
 *
 * `heroWall` is added here rather than in `@foodwaste/shared` while the field
 * is new; once the shared type carries it, this extension is redundant and can
 * become a plain re-export again. It is optional because an account served by
 * an older backend has no `heroWall`, and absent means both switches off.
 */
export interface LoyaltyAccount extends SharedLoyaltyAccount {
  heroWall?: HeroWallConsent;
  /** Absent from a backend older than the field (2026-11-24). */
  impact?: LoyaltyAccountImpact;
}

/**
 * What the customer's rescued food meant, from the stored impact of the lines
 * of their fulfilled orders: the generated `LoyaltyAccountImpactDto` of
 * `GET /loyalty/account`.
 */
export type LoyaltyAccountImpact = ApiSchemas['LoyaltyAccountImpactDto'];
