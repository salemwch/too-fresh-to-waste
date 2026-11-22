/**
 * The big prize season calendar (owner, 2026-11-18): two fixed half-years,
 * 1 January - 30 June and 1 July - 31 December, each starting and ending at
 * midnight in Tunis. A season runs from its start up to, not including, its
 * end, so a vote cast at 23:59:59 on 30 June counts and one at 00:00 on 1 July
 * does not.
 *
 * One computation for the server's date checks and roll-over, the admin
 * form's half-year picker and the apps' "voting open until 30 June" copy.
 * Nothing here holds a UTC offset: the zone database does.
 */

export const SEASON_TIME_ZONE = 'Africa/Tunis';

export interface HalfYear {
  /** 00:00 Tunis on 1 January or 1 July. */
  start: Date;
  /** 00:00 Tunis on the next half-year's first day: the season's end, excluded. */
  end: Date;
}

interface WallDate {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

let formatter: Intl.DateTimeFormat | null | undefined;

/** Built once; null on an engine without time zone data. */
function tunisFormatter(): Intl.DateTimeFormat | null {
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: SEASON_TIME_ZONE,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        hourCycle: 'h23',
      });
    } catch {
      formatter = null;
    }
  }
  return formatter;
}

/**
 * The Tunis wall clock at an instant. Without time zone data (a Hermes build
 * without it), the runtime's own zone, which is Tunis on nearly every phone
 * that runs the app.
 */
function tunisWall(at: Date): WallDate {
  const format = tunisFormatter();
  if (format !== null) {
    const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
    for (const part of format.formatToParts(at)) {
      parts[part.type] = Number(part.value);
    }
    const { year, month, day, hour, minute, second } = parts;
    if (
      year !== undefined &&
      month !== undefined &&
      day !== undefined &&
      hour !== undefined &&
      minute !== undefined &&
      second !== undefined
    ) {
      // An engine that ignores hourCycle writes midnight as 24.
      return { year, month, day, hour: hour % 24, minute, second };
    }
  }
  return {
    year: at.getFullYear(),
    month: at.getMonth() + 1,
    day: at.getDate(),
    hour: at.getHours(),
    minute: at.getMinutes(),
    second: at.getSeconds(),
  };
}

/** How far Tunis wall time is ahead of UTC at an instant, in ms (sub-second dropped). */
function tunisOffsetAt(at: Date): number {
  const wall = tunisWall(at);
  const wallAsUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
  return wallAsUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** 00:00 Tunis on the first day of a month (`monthIndex` 0 to 11, may overflow into the next year). */
function tunisMonthStart(year: number, monthIndex: number): Date {
  const asUtc = Date.UTC(year, monthIndex, 1);
  const first = asUtc - tunisOffsetAt(new Date(asUtc));
  // Again at the result: the offset can differ there (a summer time change).
  return new Date(asUtc - tunisOffsetAt(new Date(first)));
}

/** The half-year an instant falls in, on the Tunis calendar. */
export function halfYearContaining(at: Date): HalfYear {
  const wall = tunisWall(at);
  const startMonth = wall.month <= 6 ? 0 : 6;
  return {
    start: tunisMonthStart(wall.year, startMonth),
    end: tunisMonthStart(wall.year, startMonth + 6),
  };
}

/** The first half-year that starts at or after an instant. */
export function halfYearStartingAtOrAfter(at: Date): HalfYear {
  const containing = halfYearContaining(at);
  if (containing.start.getTime() === at.getTime()) {
    return containing;
  }
  return halfYearContaining(containing.end);
}

/** Is this exactly one half-year, from its Tunis midnight to the next? */
export function isHalfYearSeason(start: Date, end: Date): boolean {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return false;
  }
  const halfYear = halfYearContaining(start);
  return halfYear.start.getTime() === start.getTime() && halfYear.end.getTime() === end.getTime();
}

/** The half-year containing `now`, then the `count - 1` after it: what the admin can pick. */
export function upcomingHalfYears(now: Date, count: number): HalfYear[] {
  const halfYears: HalfYear[] = [];
  let next = halfYearContaining(now);
  for (let i = 0; i < count; i += 1) {
    halfYears.push(next);
    next = halfYearContaining(next.end);
  }
  return halfYears;
}

/**
 * The last instant of a season, for "voting open until 30 June": the end is
 * the next half-year's first midnight and is not part of the season. Format
 * it in `SEASON_TIME_ZONE`. Null for a missing or unreadable end.
 */
export function seasonLastInstant(end: Date | string | null | undefined): Date | null {
  if (end === null || end === undefined) {
    return null;
  }
  const time = new Date(end).getTime();
  return Number.isNaN(time) ? null : new Date(time - 1);
}
