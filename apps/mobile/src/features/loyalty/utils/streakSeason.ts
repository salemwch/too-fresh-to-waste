/**
 * The streak caps are per season (2026-10-24). A backend from before that
 * change (a failed release or a rollback) sends only the month names, so every
 * read of a season field falls back to the deprecated month field, then to 0:
 * the card must never show "undefined/undefined" or add to NaN.
 */

import type { GamificationStats } from '../types/loyalty.types';

type LoginStreakStats = GamificationStats['loginStreak'];
type PurchaseStreakStats = GamificationStats['purchaseStreak'];

/** Login-streak points earned this season. */
export function loginPointsThisSeason(stats: LoginStreakStats): number {
  return stats.pointsEarnedThisSeason ?? stats.pointsEarnedThisMonth ?? 0;
}

/** The most login-streak points a season can pay. */
export function loginPointsCapThisSeason(stats: LoginStreakStats): number {
  return stats.maxPointsPerSeason ?? stats.maxPointsPerMonth ?? 0;
}

/**
 * Whether the season's login-streak points are all paid. A cap of 0 (an older
 * backend that sent neither cap) reads as not used up.
 */
export function loginPointsUsedUp(stats: LoginStreakStats): boolean {
  const max = loginPointsCapThisSeason(stats);
  return max > 0 && loginPointsThisSeason(stats) >= max;
}

/**
 * Whether the season's purchase-streak bonuses are all paid. Unknown (an older
 * backend) reads as not used up: the card then shows the usual bonus line.
 */
export function seasonBonusesUsedUp(stats: PurchaseStreakStats): boolean {
  const { completionsThisSeason, maxCompletionsPerSeason } = stats;
  if (completionsThisSeason === undefined || maxCompletionsPerSeason === undefined) {
    return false;
  }
  return completionsThisSeason >= maxCompletionsPerSeason;
}
