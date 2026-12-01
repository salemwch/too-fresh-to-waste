import { minutesOfDay, pickupMinutes } from '../../offers/utils/pickup-time.util';

/** The days of a weekly schedule, Monday first: index `weekday - 1` in Luxon's numbering. */
export const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

export type Weekday = (typeof WEEKDAYS)[number];

/**
 * What a Surprise Bag listing is: `setup_needed` until the shop has filled in
 * everything a bag needs to go on sale (the default bag starts there),
 * `active` once it has, `inactive` when the shop switched it off.
 */
export const BAG_LISTING_STATUSES = ['setup_needed', 'active', 'inactive'] as const;

export type BagListingStatus = (typeof BAG_LISTING_STATUSES)[number];

/** Each part a listing needs before it can be active, in the order the form asks for them. */
export const BAG_LISTING_SETUP_PARTS = [
  'name',
  'description',
  'pricing',
  'valuePromise',
  'pickupWindow',
  'saleTime',
  'weekly',
] as const;

export type BagListingSetupPart = (typeof BAG_LISTING_SETUP_PARTS)[number];

/** The fields `missingSetup` reads; anything unreadable counts as missing. */
export interface BagListingSetup {
  name?: unknown;
  description?: unknown;
  pricing?: { originalPrice?: unknown } | null;
  valuePromise?: { originalPrice?: unknown } | null;
  pickupWindow?: { start?: unknown; end?: unknown } | null;
  saleTime?: unknown;
  weekly?: Partial<Record<Weekday, unknown>> | null;
}

const filled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * What the listing still needs before it can be active, in form order; empty
 * when it is complete. The value promise counts as missing unless it was
 * given for the listing's current original price: the merchant promised that
 * value, not another.
 */
export function missingSetup(listing: BagListingSetup): BagListingSetupPart[] {
  const weekly = listing.weekly;
  const has: Record<BagListingSetupPart, boolean> = {
    name: filled(listing.name),
    description: filled(listing.description),
    pricing: typeof listing.pricing?.originalPrice === 'number',
    valuePromise:
      typeof listing.valuePromise?.originalPrice === 'number' &&
      listing.valuePromise.originalPrice === listing.pricing?.originalPrice,
    pickupWindow: filled(listing.pickupWindow?.start) && filled(listing.pickupWindow?.end),
    saleTime: filled(listing.saleTime),
    weekly: WEEKDAYS.every(day => weekly?.[day] !== undefined && weekly[day] !== null),
  };
  return BAG_LISTING_SETUP_PARTS.filter(part => !has[part]);
}

/**
 * Whether the bags go on sale before their pickup ends: the sale time, in
 * minutes from midnight, before the window's end (an end of 00:00 is
 * midnight, `pickupMinutes`).
 */
export function saleBeforePickupEnds(
  saleTime: string,
  pickupWindow: { start: string; end: string },
): boolean {
  return minutesOfDay(saleTime) < pickupMinutes(pickupWindow.start, pickupWindow.end).end;
}

/**
 * What the shop is told about a listing that cannot be active yet: to give
 * the value promise when that is all it lacks (given for another price),
 * otherwise to finish its setup. Null when nothing is missing.
 */
export function setupRefusal(
  listing: BagListingSetup,
): 'DAILY_BAG_VALUE_PROMISE' | 'DAILY_BAG_SETUP_NEEDED' | null {
  const missing = missingSetup(listing);
  if (missing.length === 0) {
    return null;
  }
  return missing.length === 1 && missing[0] === 'valuePromise'
    ? 'DAILY_BAG_VALUE_PROMISE'
    : 'DAILY_BAG_SETUP_NEEDED';
}
