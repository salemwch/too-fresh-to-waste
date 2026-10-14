/**
 * The merchant listing streak, as pure functions of the stored state and the
 * calendar day in Africa/Tunis.
 *
 * A streak counts consecutive days with at least one listing. A freeze covers
 * one missed day; one is earned every FREEZE_EVERY_N_DAYS streak days, up to
 * MAX_FREEZES. When more days are missed than there are freezes, the freezes
 * are spent and the streak breaks - the same outcome as covering the gap one
 * night at a time.
 *
 * The nightly job used to be the only place freezes were spent, one per run.
 * A run missed while the instance slept then let one freeze cover several
 * days, and a merchant who listed before the next run lost the streak with
 * freezes still unspent. Settling from the dates instead makes the result the
 * same whether the job ran every night, late, or not at all.
 */

export const MAX_FREEZES = 3;
export const FREEZE_EVERY_N_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface ListingStreakState {
  listingStreak: number;
  longestStreak: number;
  /** YYYY-MM-DD in Africa/Tunis: the last day with a listing, or one a freeze covered. */
  lastListedDate: string | null;
  streakFreezeCount: number;
}

/** A calendar day (YYYY-MM-DD) as a day number; NaN when it is not one. */
function dayNumber(day: string): number {
  const match = CALENDAR_DAY.exec(day);
  if (!match) {
    return Number.NaN;
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS;
}

function isCalendarDay(day: string | null): day is string {
  return day !== null && !Number.isNaN(dayNumber(day));
}

/** The calendar day `offset` days from `day`, both YYYY-MM-DD. */
function calendarDayFrom(day: string, offset: number): string {
  return new Date((dayNumber(day) + offset) * DAY_MS).toISOString().slice(0, 10);
}

/** The calendar day before `day`, both YYYY-MM-DD. */
export function previousCalendarDay(day: string): string {
  return calendarDayFrom(day, -1);
}

/**
 * Days with no listing strictly between the last listed day and today: 0 when
 * the last listing was yesterday or later.
 */
function missedDays(lastListedDate: string, today: string): number {
  return Math.max(0, dayNumber(today) - dayNumber(lastListedDate) - 1);
}

/**
 * Spends freezes on the days missed before `today`, or breaks the streak when
 * there are not enough of them. Today itself is not missed yet.
 *
 * Returns the state unchanged when there is no streak to protect or nothing
 * was missed.
 */
export function settleMissedDays(state: ListingStreakState, today: string): ListingStreakState {
  if (state.listingStreak <= 0) {
    return state;
  }
  if (!isCalendarDay(state.lastListedDate)) {
    // No readable day it was last extended: no chain left to protect.
    return { ...state, listingStreak: 0 };
  }

  const missed = missedDays(state.lastListedDate, today);
  if (missed === 0) {
    return state;
  }

  if (state.streakFreezeCount >= missed) {
    return {
      ...state,
      streakFreezeCount: state.streakFreezeCount - missed,
      // Covered through yesterday, so a listing today extends the streak.
      lastListedDate: previousCalendarDay(today),
    };
  }

  // The freezes cover the first missed days; the next one breaks the streak.
  return {
    ...state,
    listingStreak: 0,
    streakFreezeCount: 0,
    lastListedDate: calendarDayFrom(state.lastListedDate, state.streakFreezeCount),
  };
}

/**
 * The state after a listing on `today`, or null when today is already
 * recorded (or the stored day is later than today, which a clock moved back
 * would produce).
 */
export function recordListingOn(
  state: ListingStreakState,
  today: string,
): ListingStreakState | null {
  if (isCalendarDay(state.lastListedDate) && state.lastListedDate >= today) {
    return null;
  }

  const settled = settleMissedDays(state, today);
  // After settling, a live streak was last extended or covered yesterday.
  const listingStreak = settled.listingStreak > 0 ? settled.listingStreak + 1 : 1;

  const earnsFreeze =
    listingStreak % FREEZE_EVERY_N_DAYS === 0 && settled.streakFreezeCount < MAX_FREEZES;

  return {
    listingStreak,
    longestStreak: Math.max(settled.longestStreak, listingStreak),
    lastListedDate: today,
    streakFreezeCount: settled.streakFreezeCount + (earnsFreeze ? 1 : 0),
  };
}
