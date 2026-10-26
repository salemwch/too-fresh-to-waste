import type { SeasonProgress } from '../services/seasonProgressService';

/**
 * What the "Lock in your spot" card says (concept D, owner 2026-10-26):
 *
 * - `firstBag`: nothing saved this season yet.
 * - `locked`: qualified and among the would-be winners now.
 * - `qualified`: qualified, but more points are needed to win.
 * - `inZone`: would win once qualified; only bags are missing.
 * - `qualify`: short of the bar, and not in the prize zone either (or the
 *   prize zone is not known yet).
 */
export type SeasonLockState = 'firstBag' | 'locked' | 'qualified' | 'inZone' | 'qualify';

export type SeasonLockInput = Pick<
  SeasonProgress,
  'bagsThisSeason' | 'qualified' | 'prizeNow' | 'winsOnceQualified' | 'rank'
>;

export function seasonLockState(progress: SeasonLockInput): SeasonLockState {
  if (progress.bagsThisSeason <= 0) {
    return 'firstBag';
  }
  if (progress.qualified) {
    return progress.prizeNow ? 'locked' : 'qualified';
  }
  // `winsOnceQualified` is null while unknown: never claim the prize zone then.
  return progress.rank !== null && progress.winsOnceQualified === true ? 'inZone' : 'qualify';
}

/**
 * Should the one-time "spot locked in" sheet open? Once per season, when the
 * player is qualified and among the would-be winners, and not seen yet.
 */
export const shouldShowLockedIn = (
  progress: Pick<SeasonProgress, 'qualified' | 'prizeNow' | 'lockedInSeen'> | null | undefined,
): boolean => progress != null && progress.qualified && progress.prizeNow && !progress.lockedInSeen;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whole days left until `endsAt`, rounded up, never below 0; null for a date
 * that does not parse (`NaN` would pass a `<= 0` guard).
 */
export function daysLeftUntil(endsAt: string, now: number = Date.now()): number | null {
  const end = new Date(endsAt).getTime();
  if (Number.isNaN(end)) {
    return null;
  }
  return Math.max(0, Math.ceil((end - now) / DAY_MS));
}

/** The meter's fill, 0 to 1; a bar of 0 or less reads as full. */
export function bagMeterFill(bags: number, minimumBags: number): number {
  if (minimumBags <= 0) {
    return 1;
  }
  return Math.min(1, Math.max(0, bags / minimumBags));
}
