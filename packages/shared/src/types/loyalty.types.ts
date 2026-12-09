import type { BadgeType } from '../enums';

export type PointTransactionType = 'earned' | 'redeemed' | 'expired' | 'donated';

export type TierName = 'Bronze' | 'Silver' | 'Gold' | 'Platinum';

// ---------------------------------------------------------------------------
// Subdocument interfaces
// ---------------------------------------------------------------------------

export interface Badge {
  type: BadgeType;
  earnedAt: string;
  name: string;
  description: string;
  iconUrl: string;
}

/** The numbers in a transaction's reason, for the app to interpolate. */
export interface PointReasonParams {
  bags?: number;
  /** Separate completed orders (a referral's first orders or sales). */
  orders?: number;
  day?: number;
  days?: number;
}

export interface PointTransaction {
  amount: number;
  type: PointTransactionType;
  /** English text. Rows stored before reason codes existed carry only this. */
  reason: string;
  /**
   * What the transaction was for: a `PointReasonCode`. Typed as a string on
   * purpose: rows stored before codes existed have none, and a newer backend
   * can send a code this build does not know. Show `reason` in both cases.
   */
  reasonCode?: string;
  reasonParams?: PointReasonParams;
  orderId?: string;
  offerId?: string;
  createdAt: string;
  expiresAt?: string;
  bagCount?: number;
}

/**
 * The stored login streak. The caps are per season (2026-10-24): read the
 * season fields. A stored season count can belong to a previous season; the
 * current one is `GamificationStats.loginStreak.pointsEarnedThisSeason`.
 */
export interface LoginStreak {
  currentStreak: number;
  lastLoginDate?: string;
  /** @deprecated No longer written since the cap became per season. */
  pointsEarnedThisMonth: number;
  /** @deprecated No longer written since the cap became per season. */
  monthlyResetDate?: string;
  longestStreak: number;
  pointsEarnedThisSeason?: number;
  /** The season the count above belongs to; null = not counted yet. */
  seasonStartDate?: string | null;
}

export interface PurchaseStreak {
  bagsThisPeriod: number;
  periodStartDate?: string;
  /** @deprecated No longer written since the cap became per season. */
  completedThisMonth: boolean;
  /** @deprecated No longer written since the cap became per season. */
  monthlyResetDate?: string;
  totalStreaksCompleted: number;
  completionsThisSeason?: number;
  /** The season the count above belongs to; null = not counted yet. */
  seasonStartDate?: string | null;
}

export interface ReviewTracking {
  reviewedOrderIds: string[];
  totalReviewsCount: number;
  totalReviewPoints: number;
}

// ---------------------------------------------------------------------------
// Main loyalty account (GET /loyalty/account response)
// ---------------------------------------------------------------------------

export interface LeaderboardConsent {
  given: boolean;
  showRealName: boolean;
  setAt?: string | null;
}

export interface LoyaltyAccount {
  _id: string;
  userId: string;
  totalPoints: number;
  availablePoints: number;
  lifetimePointsEarned: number;
  totalOrdersCount: number;
  totalBagsSaved: number;
  totalAmountSpent: number;
  currentTier: TierName;
  badges: Badge[];
  pointsHistory: PointTransaction[];
  referralCount: number;
  joinedAt: string;
  lastActivity?: string;
  isActive: boolean;
  loginStreak: LoginStreak;
  purchaseStreak: PurchaseStreak;
  reviewTracking: ReviewTracking;
  referralCode?: string;
  leaderboardConsent: LeaderboardConsent;
}

// ---------------------------------------------------------------------------
// Gamification stats (GET /loyalty/gamification response)
// ---------------------------------------------------------------------------

export interface GamificationStats {
  referralCode?: string;
  friendReferrals: {
    pending: number;
    completed: number;
    pointsReward: number;
    /** Each invited friend not yet confirmed: a referral pays when they are. */
    pendingDetails: Array<{ referredAt: string }>;
  };
  businessReferrals: {
    pending: number;
    completed: number;
    pointsReward: number;
    /** Each invited shop not yet approved: a referral pays when it is. */
    pendingDetails: Array<{ referredAt: string }>;
  };
  loginStreak: {
    currentStreak: number;
    /**
     * Login-streak points earned in the current season. Optional: a backend
     * from before the per-season caps (a rollback) sends only the month names.
     */
    pointsEarnedThisSeason?: number;
    /** The season's cap (120). Optional for the same reason. */
    maxPointsPerSeason?: number;
    /** @deprecated Same value as `pointsEarnedThisSeason`; kept for installed app versions. */
    pointsEarnedThisMonth: number;
    /** @deprecated Same value as `maxPointsPerSeason`; kept for installed app versions. */
    maxPointsPerMonth: number;
    daysRequired: number;
    longestStreak: number;
  };
  purchaseStreak: {
    bagsThisPeriod: number;
    bagsRequired: number;
    daysRemaining: number;
    /**
     * Purchase-streak bonuses paid in the current season. Optional: a backend
     * from before the per-season caps (a rollback) does not send it.
     */
    completionsThisSeason?: number;
    /** The season's cap (6). Optional for the same reason. */
    maxCompletionsPerSeason?: number;
    /** @deprecated true once `completionsThisSeason` reaches the cap; kept for installed app versions. */
    completedThisMonth: boolean;
    totalStreaksCompleted: number;
  };
  reviews: {
    totalReviews: number;
    totalPointsFromReviews: number;
    pointsPerReview: number;
    minWordsRequired: number;
  };
}

// ---------------------------------------------------------------------------
// Login streak response (POST /loyalty/login-streak)
// ---------------------------------------------------------------------------

export interface LoginStreakResponse {
  streakDays: number;
  pointsAwarded: number;
  message: string;
}

// ---------------------------------------------------------------------------
// Referral link response (GET /loyalty/referral-link)
// ---------------------------------------------------------------------------

export interface ReferralLinkResponse {
  referralCode: string;
  referralLink: string;
}

// ---------------------------------------------------------------------------
// Tier helpers
// ---------------------------------------------------------------------------

/** Tier ordering for comparison */
const TIER_ORDER: Record<TierName, number> = {
  Bronze: 0,
  Silver: 1,
  Gold: 2,
  Platinum: 3,
};

/** Get the next tier (or undefined if already Platinum) */
export function getNextTier(current: TierName): TierName | undefined {
  const tiers: TierName[] = ['Bronze', 'Silver', 'Gold', 'Platinum'];
  const idx = tiers.indexOf(current);
  return idx < tiers.length - 1 ? tiers[idx + 1] : undefined;
}

/** Compare two tiers: -1 if a < b, 0 if equal, 1 if a > b */
export function compareTiers(a: TierName, b: TierName): number {
  return Math.sign(TIER_ORDER[a] - TIER_ORDER[b]);
}
