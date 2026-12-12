import type { DonationGoal } from '../services/donationsApi';
import type { DonationGoalProgress, DonationStats } from '@foodwaste/shared';

/**
 * The thinnest bar a goal holding any money draws, in percent of its track:
 * a goal at 0.3% would otherwise draw under one pixel and read as empty.
 */
export const MIN_VISIBLE_BAR_PERCENT = 1.5;

/**
 * How much of a goal's track its bar fills, 0-100. Empty only when the goal
 * holds no money; any money shows at least the sliver; never past the track.
 * Keyed on the amount, not the percent: the server rounds the percent to two
 * decimals, so a few millimes on a large target answer `percent: 0`.
 */
export function goalBarWidth(
  goal: Pick<DonationGoalProgress, 'currentAmount' | 'percent'>,
): number {
  if (!(goal.currentAmount > 0)) return 0;
  const percent = Number.isFinite(goal.percent) ? goal.percent : 0;
  return Math.min(Math.max(percent, MIN_VISIBLE_BAR_PERCENT), 100);
}

/**
 * One goal's entry in `GET /donations/stats`, or undefined when the answer
 * left it out: the screen then shows the goal's name with no figures rather
 * than zeros that would read as real. A malformed `goals` counts as all
 * missing.
 */
export function goalProgressOf(
  stats: Pick<DonationStats, 'goals'>,
  category: DonationGoal,
): DonationGoalProgress | undefined {
  const goals: unknown = stats.goals;
  if (!Array.isArray(goals)) return undefined;
  return (goals as DonationGoalProgress[]).find(goal => goal.category === category);
}
