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
 * Tunis is UTC+1 all year: Africa/Tunis has kept no summer time since 2009.
 * Used only when the engine has no time zone data.
 */
const TUNIS_FIXED_OFFSET_MS = 3_600_000;

/**
 * The Tunis wall clock at an instant. Without time zone data (a Hermes build
 * without it), a fixed UTC+1 (`TUNIS_FIXED_OFFSET_MS`), never the runtime's own
 * zone: a phone or server set to another zone would otherwise move a season's
 * edges.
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
  const shifted = new Date(at.getTime() + TUNIS_FIXED_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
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

/** The two dates a season carries that say when its voting closes. */
export interface BallotCloseFields {
  ballotClosesAt?: Date | string | null | undefined;
  cycleEndDate?: Date | string | null | undefined;
}

const readableDate = (value: Date | string | null | undefined): Date | null => {
  if (value === null || value === undefined) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * The instant the server refuses votes from: `ballotClosesAt`, or the season's
 * end when the season carries none or an unreadable one. From the half-year
 * seasons on the two are equal; an older season can close earlier. Excluded,
 * like a season's end: name its day through `seasonLastInstant`. Null when
 * neither date is readable.
 */
export function ballotCloseInstant(season: BallotCloseFields): Date | null {
  return readableDate(season.ballotClosesAt) ?? readableDate(season.cycleEndDate);
}

/**
 * Has voting closed by `now`, whatever the stored status says? The close job
 * runs on a schedule, so a season can still read BALLOT_OPEN for a while after
 * the server has started refusing votes. False when no close date is readable.
 */
export function hasBallotClosed(season: BallotCloseFields, now: Date): boolean {
  const close = ballotCloseInstant(season);
  return close !== null && now.getTime() >= close.getTime();
}
