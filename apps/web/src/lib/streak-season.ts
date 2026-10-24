/**
 * The purchase-streak bonus is capped per season (6 a season, 2026-10-24).
 * Mirrors the mobile helper `features/loyalty/utils/streakSeason.ts`: the
 * season state is known only when the backend sends both season fields. A
 * backend from before the per-season caps (a failed release step, a rollback)
 * sends neither, and the state then reads as unknown, never as done, so the
 * card keeps its usual line.
 */

import type { GamificationStats } from '@foodwaste/shared';

type PurchaseStreakStats = GamificationStats['purchaseStreak'];

/** Whether the season's purchase-streak bonuses are all paid. */
export function seasonBonusesUsedUp(stats: PurchaseStreakStats): boolean {
  const { completionsThisSeason, maxCompletionsPerSeason } = stats;
  if (completionsThisSeason === undefined || maxCompletionsPerSeason === undefined) {
    return false;
  }
  return completionsThisSeason >= maxCompletionsPerSeason;
}
