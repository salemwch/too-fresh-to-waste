import type {
  BagListing,
  BagSuggestionListing,
  CreateBagListingBody,
  UpdateBagListingBody,
} from '@/services/availability.service';

import { MAX_DAY_QUANTITY } from './day-actions';

/** The days of the week, Monday first, as `BagWeekDto` names them. */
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

/** The limits `CreateBagListingDto` holds a bag to. */
export const NAME_LENGTH = { min: 5, max: 100 } as const;
export const DESCRIPTION_LENGTH = { min: 20, max: 1000 } as const;
const DISCOUNT_PERCENT = { min: 40, max: 90 } as const;

/** A day of the form, as typed: the number stays text until it is sent. */
export interface FormDay {
  enabled: boolean;
  quantity: string;
}

/** The Surprise Bag form as the merchant fills it in. */
export interface BagForm {
  name: string;
  description: string;
  originalPrice: string;
  discountedPrice: string;
  acceptPromise: boolean;
  saleTime: string;
  pickupStart: string;
  pickupEnd: string;
  weekly: Record<Weekday, FormDay>;
  autoPublish: boolean;
}

/** Why the form cannot be sent, as its `form.errors` key. */
export type BagFormError =
  | 'name'
  | 'description'
  | 'prices'
  | 'discount'
  | 'promise'
  | 'time'
  | 'pickupOrder'
  | 'saleBeforeEnd'
  | 'quantity';

/** A new bag's week: every day, five bags. */
const NEW_DAY: FormDay = Object.freeze({ enabled: true, quantity: '5' });

const priceText = (value: number | undefined): string => (value === undefined ? '' : String(value));

/** The form for `listing`, or for a new bag. The automatic switch is off unless the bag has it on. */
export function formOf(listing: BagListing | null): BagForm {
  const weekly = Object.fromEntries(
    WEEKDAYS.map(day => {
      const stored = listing?.weekly?.[day];
      return [
        day,
        stored ? { enabled: stored.enabled, quantity: String(stored.quantity) } : { ...NEW_DAY },
      ];
    }),
  ) as Record<Weekday, FormDay>;
  const original = listing?.pricing?.originalPrice;
  return {
    name: listing?.name ?? '',
    description: listing?.description ?? '',
    originalPrice: priceText(original),
    discountedPrice: priceText(listing?.pricing?.discountedPrice),
    acceptPromise: promiseHolds(listing, original),
    saleTime: listing?.saleTime ?? '18:00',
    pickupStart: listing?.pickupWindow?.start ?? '19:00',
    pickupEnd: listing?.pickupWindow?.end ?? '21:00',
    weekly,
    autoPublish: listing?.autoPublish ?? false,
  };
}

/**
 * A new bag filled from a suggested offer: its name, text, prices and pickup
 * window, and its number on every day. What only the merchant can say is
 * left to them: the sale time (empty), the days to keep, and the value
 * promise (unticked: it is given for a price, by the merchant).
 */
export function formOfSuggestion(suggested: BagSuggestionListing): BagForm {
  const day: FormDay = { enabled: true, quantity: String(suggested.quantity) };
  const weekly = Object.fromEntries(WEEKDAYS.map(name => [name, { ...day }])) as Record<
    Weekday,
    FormDay
  >;
  return {
    name: suggested.name,
    description: suggested.description,
    originalPrice: priceText(suggested.pricing.originalPrice),
    discountedPrice: priceText(suggested.pricing.discountedPrice),
    acceptPromise: false,
    saleTime: '',
    pickupStart: suggested.pickupWindow.start,
    pickupEnd: suggested.pickupWindow.end,
    weekly,
    autoPublish: false,
  };
}

/** The bag's promise was given for this original price. */
function promiseHolds(listing: BagListing | null, originalPrice: number | undefined): boolean {
  return (
    originalPrice !== undefined &&
    listing?.valuePromise !== undefined &&
    listing.valuePromise.originalPrice === originalPrice
  );
}

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutes after midnight of "HH:mm"; an end of 00:00 is that night's midnight (24:00). */
export function minutesOf(time: string, isEnd = false): number {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const total = hours * 60 + minutes;
  return isEnd && total === 0 ? 24 * 60 : total;
}

function parsePrice(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value > 0 ? value : null;
}

function parseQuantity(text: string): number | null {
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= 1 && value <= MAX_DAY_QUANTITY ? value : null;
}

/** The first thing the form still needs, in the order it asks for it; null when it can be sent. */
export function formError(form: BagForm, listing: BagListing | null): BagFormError | null {
  const name = form.name.trim().length;
  if (name < NAME_LENGTH.min || name > NAME_LENGTH.max) return 'name';
  const description = form.description.trim().length;
  if (description < DESCRIPTION_LENGTH.min || description > DESCRIPTION_LENGTH.max) {
    return 'description';
  }
  const original = parsePrice(form.originalPrice);
  const discounted = parsePrice(form.discountedPrice);
  if (original === null || discounted === null) return 'prices';
  const percent = ((original - discounted) / original) * 100;
  if (percent < DISCOUNT_PERCENT.min || percent > DISCOUNT_PERCENT.max) return 'discount';
  // A price the promise was not given for needs it given again.
  if (!form.acceptPromise && !promiseHolds(listing, original)) return 'promise';
  if (![form.saleTime, form.pickupStart, form.pickupEnd].every(time => HH_MM.test(time))) {
    return 'time';
  }
  const end = minutesOf(form.pickupEnd, true);
  if (end <= minutesOf(form.pickupStart)) return 'pickupOrder';
  if (minutesOf(form.saleTime) >= end) return 'saleBeforeEnd';
  const anyBadDay = WEEKDAYS.some(
    day => form.weekly[day].enabled && parseQuantity(form.weekly[day].quantity) === null,
  );
  return anyBadDay ? 'quantity' : null;
}

/**
 * The body for `formError(form) === null`: every part, each replaced whole
 * on an update. A day switched off keeps its number, or one when it has none
 * (the API takes 1 to 1000 for every day).
 */
export function bodyOf(form: BagForm): CreateBagListingBody & UpdateBagListingBody {
  const weekly = Object.fromEntries(
    WEEKDAYS.map(day => [
      day,
      {
        enabled: form.weekly[day].enabled,
        quantity: parseQuantity(form.weekly[day].quantity) ?? 1,
      },
    ]),
  ) as CreateBagListingBody['weekly'];
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    pricing: {
      originalPrice: parsePrice(form.originalPrice) ?? 0,
      discountedPrice: parsePrice(form.discountedPrice) ?? 0,
    },
    ...(form.acceptPromise ? { acceptValuePromise: true } : {}),
    pickupWindow: { start: form.pickupStart, end: form.pickupEnd },
    saleTime: form.saleTime,
    weekly,
    autoPublish: form.autoPublish,
  };
}

/** The original price as typed, when it is one: the promise line names it. */
export function typedOriginalPrice(form: BagForm): number | null {
  return parsePrice(form.originalPrice);
}
