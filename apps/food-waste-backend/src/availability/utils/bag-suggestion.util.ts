import { createHash } from 'node:crypto';

import { OFFER_CATEGORY_IDS } from '@foodwaste/shared';
import { DateTime } from 'luxon';

import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';
import { shopMoment } from './day-plan.util';

/** Consecutive Tunis days an offer made by hand must come back before it is suggested as a daily bag. */
export const BAG_SUGGESTION_MIN_DAYS = 3;

/** How far back a run is read, in Tunis days before today. */
export const BAG_SUGGESTION_LOOKBACK_DAYS = 14;

/** How long "Not now" hides a suggestion (owner answers 2026-12-04: back after 14 days). */
export const BAG_SUGGESTION_DISMISS_DAYS = 14;

/** A suggestion's key: 24 hex characters (`bagSuggestionKey`). */
export const BAG_SUGGESTION_KEY = /^[0-9a-f]{24}$/;

/** The fields of an offer made by hand that a suggestion reads. */
export interface HandOffer {
  _id: unknown;
  title: string;
  description: string;
  items?: ReadonlyArray<{ id: string; name?: string | undefined }> | undefined;
  categories?: readonly string[] | undefined;
  pricing: { originalPrice: number; discountedPrice: number };
  totalQuantity: number;
  pickupTimeSlots: ReadonlyArray<{ startTime: string; endTime: string }>;
  availableFrom: Date;
}

export interface BagSuggestion {
  key: string;
  /** The run, oldest first: consecutive Tunis days, the last today or yesterday. */
  days: string[];
  /** The latest offer of the run, the one the listing is prefilled from. */
  offerId: string;
  items: Array<{ id: string; name?: string }>;
  /** The fields of `POST /establishments/:id/bag-listings` it prefills. */
  listing: {
    name: string;
    description: string;
    categories: string[];
    pricing: { originalPrice: number; discountedPrice: number };
    pickupWindow: { start: string; end: string };
    quantity: number;
  };
}

/** A name as the shop means it: case, outer and repeated spaces do not make another one. */
export const normalizedName = (name: string): string =>
  name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * What makes two offers made by hand "the same offer": the same title
 * (`normalizedName`) and the same items, in any order (an `other` item by
 * its name). Offers keep no link to the one they repeat, and a reactivated
 * offer is the same document, so this is the only sameness the data holds.
 */
export function bagSuggestionKey(offer: Pick<HandOffer, 'title' | 'items'>): string {
  const items = [
    ...new Set(
      (offer.items ?? []).map(item =>
        item.id === 'other' ? `other:${normalizedName(item.name ?? '')}` : item.id,
      ),
    ),
  ].sort();
  return createHash('sha256')
    .update(`${normalizedName(offer.title)}\n${items.join('\n')}`)
    .digest('hex')
    .slice(0, 24);
}

const dayBefore = (date: string): string =>
  DateTime.fromISO(date, { zone: BUSINESS_TIMEZONE }).minus({ days: 1 }).toFormat('yyyy-MM-dd');

/** The first instant a run may reach back to: midnight in Tunis, `BAG_SUGGESTION_LOOKBACK_DAYS` before today. */
export function lookbackStart(now: Date): Date {
  return DateTime.fromJSDate(now, { zone: BUSINESS_TIMEZONE })
    .startOf('day')
    .minus({ days: BAG_SUGGESTION_LOOKBACK_DAYS })
    .toJSDate();
}

/**
 * The run of consecutive days that ends today, or yesterday when today is
 * not among `dates`; empty when neither is. Oldest first.
 */
export function currentRun(dates: Iterable<string>, today: string): string[] {
  const seen = new Set(dates);
  let day = seen.has(today) ? today : dayBefore(today);
  const run: string[] = [];
  while (seen.has(day)) {
    run.unshift(day);
    day = dayBefore(day);
  }
  return run;
}

const minutesOf = (time: string): number => {
  const [h = 0, m = 0] = time.split(':').map(Number);
  return h * 60 + m;
};

/** A slot's end in minutes: 00:00 is midnight, after every start. */
const endMinutesOf = (time: string): number => minutesOf(time) || 24 * 60;

/** `H:mm` as the listing's `HH:mm`. */
const hhmm = (time: string): string => time.padStart(5, '0');

/** The pickup window the offer's slots span: the earliest start and the latest end. */
export function pickupWindowOf(slots: HandOffer['pickupTimeSlots']): {
  start: string;
  end: string;
} {
  const [first, ...rest] = slots;
  if (first === undefined) {
    // Unreachable for a stored offer: its schema refuses an empty list.
    throw new RangeError('An offer without pickup slots');
  }
  let start = first.startTime;
  let end = first.endTime;
  for (const slot of rest) {
    if (minutesOf(slot.startTime) < minutesOf(start)) {
      start = slot.startTime;
    }
    if (endMinutesOf(slot.endTime) > endMinutesOf(end)) {
      end = slot.endTime;
    }
  }
  return { start: hhmm(start), end: hhmm(end) };
}

const CATEGORY_IDS: ReadonlySet<string> = new Set(OFFER_CATEGORY_IDS);

/**
 * The daily bags to suggest from a shop's offers made by hand. Each offer
 * counts the Tunis day it went on sale (`availableFrom`); the same offer
 * (`bagSuggestionKey`) on at least `BAG_SUGGESTION_MIN_DAYS` consecutive
 * days, the last today or yesterday, is suggested, unless an active bag of
 * the same name already sells it (`coveredNames`, normalized) or the shop
 * said "Not now" (`dismissed`). Prefilled from the run's latest offer; the
 * most recent first. Days after today (an offer set up ahead) do not count.
 */
export function bagSuggestionsOf(
  offers: readonly HandOffer[],
  context: { now: Date; coveredNames: ReadonlySet<string>; dismissed: ReadonlySet<string> },
): BagSuggestion[] {
  const today = shopMoment(context.now).date;
  const groups = new Map<string, Array<{ offer: HandOffer; date: string }>>();
  for (const offer of offers) {
    const date = shopMoment(offer.availableFrom).date;
    if (date > today) {
      continue;
    }
    const key = bagSuggestionKey(offer);
    groups.set(key, [...(groups.get(key) ?? []), { offer, date }]);
  }

  const suggestions: Array<{ at: number; suggestion: BagSuggestion }> = [];
  for (const [key, group] of groups) {
    const days = currentRun(
      group.map(({ date }) => date),
      today,
    );
    if (days.length < BAG_SUGGESTION_MIN_DAYS || context.dismissed.has(key)) {
      continue;
    }
    const latest = group.reduce((a, b) =>
      b.offer.availableFrom > a.offer.availableFrom ? b : a,
    ).offer;
    if (context.coveredNames.has(normalizedName(latest.title))) {
      continue;
    }
    suggestions.push({
      at: latest.availableFrom.getTime(),
      suggestion: {
        key,
        days,
        offerId: String(latest._id),
        items: (latest.items ?? []).map(item => ({
          id: item.id,
          ...(item.name === undefined ? {} : { name: item.name }),
        })),
        listing: {
          name: latest.title,
          description: latest.description,
          categories: (latest.categories ?? []).filter(id => CATEGORY_IDS.has(id)),
          pricing: {
            originalPrice: latest.pricing.originalPrice,
            discountedPrice: latest.pricing.discountedPrice,
          },
          pickupWindow: pickupWindowOf(latest.pickupTimeSlots),
          quantity: latest.totalQuantity,
        },
      },
    });
  }
  return suggestions.sort((a, b) => b.at - a.at).map(({ suggestion }) => suggestion);
}
