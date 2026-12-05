import { minutesOfDay, pickupMinutes } from '../../offers/utils/pickup-time.util';

/** The alert to a bag that asks every day: this many minutes before it goes on sale. */
export const PROMPT_LEAD_MINUTES = 20;

/** The notice of an automatic bag: this many minutes before it goes on sale by itself. */
export const NOTICE_LEAD_MINUTES = 15;

/**
 * Tries of one alert, and of one day's automatic publication, before the
 * sweep stops (`.claude/work/merchant-daily-availability.md`, Alerts and
 * Publication): a transient failure is retried while it is still useful, at
 * most this many tries in all.
 */
export const DAILY_BAG_MAX_ATTEMPTS = 3;

/** What the sweep may do for a bag in a given minute. */
export type SweepStep = 'prompt' | 'notice' | 'publish';

/** The listing fields `sweepStepAt` reads. */
export interface SweepListing {
  autoPublish?: boolean | null;
  saleTime?: string | null;
  pickupWindow?: { start: string; end: string } | null;
}

/**
 * What is due for a bag at `minute` of its day, by the clock alone (the
 * day's own state is judged after, by `dayPlan`). Nothing once the pickup has
 * ended, nor for a bag with no sale time or pickup. A bag that asks every
 * day: its alert from `saleTime - 20` until the sale time, after which it is
 * no longer useful (the shop still publishes from its dashboard). An
 * automatic bag: its notice from `saleTime - 15` until the sale time, then
 * its publication from the sale time until the pickup ends, so a sweep that
 * ran late still puts it on sale. A sale time minutes after midnight alerts
 * from the start of the day.
 */
export function sweepStepAt(listing: SweepListing, minute: number): SweepStep | null {
  const { saleTime, pickupWindow } = listing;
  if (!saleTime || !pickupWindow) {
    return null;
  }
  if (minute >= pickupMinutes(pickupWindow.start, pickupWindow.end).end) {
    return null;
  }
  const sale = minutesOfDay(saleTime);
  if (listing.autoPublish !== true) {
    return minute >= sale - PROMPT_LEAD_MINUTES && minute < sale ? 'prompt' : null;
  }
  if (minute >= sale) {
    return 'publish';
  }
  return minute >= sale - NOTICE_LEAD_MINUTES ? 'notice' : null;
}
