import { DateTime } from 'luxon';

import { BUSINESS_TIMEZONE } from '../../../common/utils/timezone.util';

/** Which pickup phrase is true, and the instants it prints. */
type PickupPhrase =
  | { slot: 'pickupToday'; until: Date }
  | { slot: 'pickupTomorrow'; from: Date; until: Date }
  | { slot: 'pickupDate'; date: Date; until: Date };

const dayOf = (instant: Date): string =>
  DateTime.fromJSDate(instant, { zone: BUSINESS_TIMEZONE }).toISODate() ?? '';

/**
 * The pickup day of a valid window (the facts check `from < until`), on the
 * Tunis calendar. The window is named by the day it can next be collected
 * (its start, or today when it already started); a window whose last instant
 * falls on another day is named by that last day, so the phrase never says
 * "today until 01:00" for a window ending tomorrow at 01:00.
 */
export function pickupPhraseOf(from: Date, until: Date, now: Date): PickupPhrase {
  const today = dayOf(now);
  const tomorrow = DateTime.fromJSDate(now, { zone: BUSINESS_TIMEZONE })
    .plus({ days: 1 })
    .toISODate();
  const fromDay = dayOf(from);
  const startDay = fromDay > today ? fromDay : today;
  const lastDay = dayOf(new Date(until.getTime() - 1));
  if (lastDay !== startDay) {
    return { slot: 'pickupDate', date: until, until };
  }
  if (startDay === today) {
    return { slot: 'pickupToday', until };
  }
  if (startDay === tomorrow) {
    return { slot: 'pickupTomorrow', from, until };
  }
  return { slot: 'pickupDate', date: from, until };
}
