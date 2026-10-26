import { PointReasonCode } from '@foodwaste/shared';

/**
 * Streak caps per season (owner decision 2026-10-24, "per season, same
 * totals"). Pure functions: the service reads the account and the season, these
 * decide what the season's counters are, the service writes them atomically.
 *
 * Spec: .claude/work/streak-caps-per-season.md
 */

/**
 * The season key when no `VotingCycle` has started yet. With no season there
 * is no reset, so the counters run over the whole ledger. A real Date rather
 * than null, because null is what an account stores before it was ever
 * counted, and the two must not compare equal.
 */
export const NO_SEASON_START = new Date(0);

/** The fields of a points transaction these rules read. */
export interface StreakLedgerRow {
  amount: number;
  type: string;
  reason: string;
  reasonCode?: string | null | undefined;
  reasonParams?: { bags?: number | null | undefined } | null | undefined;
  createdAt: Date;
}

/**
 * The text `addPoints` has written since the first commit (9336a782). Rows
 * stored before `reasonCode` existed (13252cf7, 2026-10-23) carry only this,
 * and were not backfilled.
 */
const LEGACY_LOGIN_REASON = /^Daily login streak - Day \d+$/u;
const LEGACY_PURCHASE_REASON = /^Purchase streak completed: (\d+) bags in 15 days$/u;

function isAward(row: StreakLedgerRow, code: PointReasonCode, legacy: RegExp): boolean {
  if (row.type !== 'earned') {
    return false;
  }
  if (row.reasonCode !== undefined && row.reasonCode !== null) {
    return row.reasonCode === code;
  }
  return legacy.test(row.reason);
}

const isLoginAward = (row: StreakLedgerRow): boolean =>
  isAward(row, PointReasonCode.DAILY_LOGIN_STREAK, LEGACY_LOGIN_REASON);

const isPurchaseAward = (row: StreakLedgerRow): boolean =>
  isAward(row, PointReasonCode.PURCHASE_STREAK, LEGACY_PURCHASE_REASON);

const inSeason = (row: StreakLedgerRow, seasonStart: Date): boolean =>
  row.createdAt.getTime() >= seasonStart.getTime();

/**
 * Whether a stored counter was kept for the season that started at
 * `seasonStart`. A stored null (never counted) matches no season.
 */
export const isSameSeason = (stored: Date | null | undefined, seasonStart: Date): boolean =>
  stored instanceof Date && stored.getTime() === seasonStart.getTime();

/**
 * Whether `seasonStart` is a season other than the one a counter was stored
 * for. A counter never stored (null: before the season counters) is not a new
 * season: it is recounted, not restarted. Used by both streaks, so the login
 * day count and the purchase window restart on the same rule.
 */
export const isNewSeason = (stored: Date | null | undefined, seasonStart: Date): boolean =>
  stored instanceof Date && !isSameSeason(stored, seasonStart);

/** Bags the award was paid at: its params, or the number in the legacy text. */
function bagsAtAward(row: StreakLedgerRow): number | null {
  const fromParams = row.reasonParams?.bags;
  if (typeof fromParams === 'number') {
    return fromParams;
  }
  const match = LEGACY_PURCHASE_REASON.exec(row.reason);
  return match?.[1] !== undefined ? Number(match[1]) : null;
}

// =============================================================================
// LOGIN STREAK
// =============================================================================

export interface StoredLoginSeason {
  lastLoginDate?: Date | null | undefined;
  pointsEarnedThisSeason?: number | null | undefined;
  seasonStartDate?: Date | null | undefined;
  seasonCountedAt?: Date | null | undefined;
}

/**
 * Login-streak points earned in the season that started at `seasonStart`.
 *
 * The stored counter is trusted only when it was kept for this same season
 * AND it was counted at the account's last login (`seasonCountedAt ===
 * lastLoginDate`, both written by the same atomic update). Otherwise - first
 * touch after deploy, a new season, a previous version that paid a login
 * after a rollback without touching the counter - it is recounted from the
 * ledger, which is what makes it exact rather than a fresh start. Summed from
 * `amount`, what was actually paid.
 */
export function loginPointsThisSeason(
  stored: StoredLoginSeason | null | undefined,
  ledger: readonly StreakLedgerRow[],
  seasonStart: Date,
): number {
  const countedAt = stored?.seasonCountedAt;
  const lastLogin = stored?.lastLoginDate;
  const countedAtLastLogin =
    countedAt instanceof Date &&
    lastLogin instanceof Date &&
    countedAt.getTime() === lastLogin.getTime();
  if (isSameSeason(stored?.seasonStartDate, seasonStart) && countedAtLastLogin) {
    return stored?.pointsEarnedThisSeason ?? 0;
  }
  return ledger
    .filter(row => isLoginAward(row) && inSeason(row, seasonStart))
    .reduce((sum, row) => sum + row.amount, 0);
}

// =============================================================================
// PURCHASE STREAK
// =============================================================================

export interface StoredPurchaseSeason {
  bagsThisPeriod?: number | null | undefined;
  periodStartDate?: Date | null | undefined;
  completionsThisSeason?: number | null | undefined;
  seasonStartDate?: Date | null | undefined;
}

export interface PurchaseSeasonState {
  bagsThisPeriod: number;
  periodStartDate: Date | null;
  completionsThisSeason: number;
  seasonStartDate: Date;
  /** false when the stored state already belongs to this season. */
  changed: boolean;
}

/**
 * The purchase streak as it stands in the season that started at
 * `seasonStart`.
 *
 * - Same season: the stored values.
 * - A new season (a season was stored, a different one has started): the
 *   bonus count is recounted from the ledger and the 15-day window restarts,
 *   as the monthly reset used to, so bags saved in the previous season cannot
 *   pay the new season's bonus.
 * - Never counted (stored before this change): the bonus count comes from the
 *   ledger, and if the last bonus was paid inside the stored window, the
 *   window restarts at that bonus with the bags counted after it. The monthly
 *   rule let the window grow past 15 after its one bonus; without this the
 *   first pickup after deploy would pay again for bags already rewarded.
 */
export function purchaseStreakThisSeason(
  stored: StoredPurchaseSeason | null | undefined,
  ledger: readonly StreakLedgerRow[],
  seasonStart: Date,
  now: Date,
): PurchaseSeasonState {
  const bags = stored?.bagsThisPeriod ?? 0;
  const periodStart = stored?.periodStartDate ?? null;
  const storedSeason = stored?.seasonStartDate ?? null;

  if (isSameSeason(storedSeason, seasonStart)) {
    return {
      bagsThisPeriod: bags,
      periodStartDate: periodStart,
      completionsThisSeason: stored?.completionsThisSeason ?? 0,
      seasonStartDate: seasonStart,
      changed: false,
    };
  }

  const awards = ledger.filter(isPurchaseAward);
  const completionsThisSeason = awards.filter(row => inSeason(row, seasonStart)).length;

  if (isNewSeason(storedSeason, seasonStart)) {
    return {
      bagsThisPeriod: 0,
      periodStartDate: now,
      completionsThisSeason,
      seasonStartDate: seasonStart,
      changed: true,
    };
  }

  const lastAward = awards.reduce<StreakLedgerRow | null>(
    (latest, row) =>
      latest === null || row.createdAt.getTime() > latest.createdAt.getTime() ? row : latest,
    null,
  );
  if (
    lastAward !== null &&
    periodStart !== null &&
    lastAward.createdAt.getTime() >= periodStart.getTime()
  ) {
    // Unreadable bag count: assume every bag in the window was rewarded,
    // which can only delay a bonus, never pay one twice.
    const rewarded = bagsAtAward(lastAward) ?? bags;
    return {
      bagsThisPeriod: Math.max(0, bags - rewarded),
      periodStartDate: lastAward.createdAt,
      completionsThisSeason,
      seasonStartDate: seasonStart,
      changed: true,
    };
  }

  return {
    bagsThisPeriod: bags,
    periodStartDate: periodStart,
    completionsThisSeason,
    seasonStartDate: seasonStart,
    changed: true,
  };
}
