import { DateTime } from 'luxon';

import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';

import type { QuietHours } from './settings/engine-settings';

const minutesOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * When a promotional push held at `now` may go, or null when `now` is outside
 * quiet hours, in Tunis time. `start` is the first quiet minute and `end` the
 * first one allowed again. The window always crosses midnight: the settings
 * bounds put `start` at 20:00-23:59 and `end` at 06:00-10:00, and a stored
 * value outside them is the default window (`clampSettings`).
 */
export function quietHoursRelease(now: Date, quiet: QuietHours): Date | null {
  const local = DateTime.fromJSDate(now, { zone: BUSINESS_TIMEZONE });
  const minute = local.hour * 60 + local.minute;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (minute >= end && minute < start) {
    return null;
  }
  const day = minute >= start ? local.plus({ days: 1 }) : local;
  return day
    .set({ hour: Math.floor(end / 60), minute: end % 60, second: 0, millisecond: 0 })
    .toJSDate();
}
