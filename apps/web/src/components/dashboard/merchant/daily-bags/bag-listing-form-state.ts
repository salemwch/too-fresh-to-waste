import {
  DYNAMIC_PRICING,
  dynamicPriceLevels,
  type DynamicPriceLevelsResult,
} from '@foodwaste/shared';

import type {
  BagListing,
  BagSuggestionListing,
  CreateBagListingBody,
  UpdateBagListingBody,
} from '@/services/availability.service';

import { chipOf, customerPays } from '../offer-window/offer-price';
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
interface FormDay {
  enabled: boolean;
  quantity: string;
}

/** The Surprise Bag form as the merchant fills it in. */
export interface BagForm {
  name: string;
  description: string;
  originalPrice: string;
  /** What the customer pays, as sent: set by the chip, or the stored price when it matches none. */
  discountedPrice: string;
  /** The discount chip picked (`DISCOUNT_CHIPS`); null while none is, the stored price kept. */
  discountPercent: number | null;
  acceptPromise: boolean;
  saleTime: string;
  pickupStart: string;
  pickupEnd: string;
  weekly: Record<Weekday, FormDay>;
  autoPublish: boolean;
  /** The price steps down while bags are not selling, never past `deepestDiscount` (off by default). */
  dynamicPricing: DynamicPricingSetting;
}

/** A bag's dynamic pricing as the API takes it (`BagDynamicPricingDto`). */
export type DynamicPricingSetting = NonNullable<CreateBagListingBody['dynamicPricing']>;

/** What a bag that never set it reads as: off, at the suggested deepest discount (owner, 2026-12-06). */
const DYNAMIC_PRICING_OFF: Readonly<DynamicPricingSetting> = Object.freeze({
  enabled: false,
  deepestDiscount: DYNAMIC_PRICING.defaultDeepestDiscount,
});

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
  | 'quantity'
  | 'dynamicPricing';

/** A new bag's week: every day, five bags. */
const NEW_DAY: FormDay = Object.freeze({ enabled: true, quantity: '5' });

const priceText = (value: number | undefined): string => (value === undefined ? '' : String(value));

/** The form for `listing`, or for a new bag. The automatic switch is off unless the bag has it on. */
/** The name and text a new bag starts with (owner, 2026-12-06), in the form's language. */
export interface NewBagCopy {
  name: string;
  description: string;
}

const NO_COPY: NewBagCopy = { name: '', description: '' };

export function formOf(listing: BagListing | null, newBag: NewBagCopy = NO_COPY): BagForm {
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
  const discounted = listing?.pricing?.discountedPrice;
  return {
    name: listing ? (listing.name ?? '') : newBag.name,
    description: listing ? (listing.description ?? '') : newBag.description,
    originalPrice: priceText(original),
    discountedPrice: priceText(discounted),
    discountPercent: chipOf(original ?? null, discounted ?? null),
    acceptPromise: promiseHolds(listing, original),
    saleTime: listing?.saleTime ?? '18:00',
    pickupStart: listing?.pickupWindow?.start ?? '19:00',
    pickupEnd: listing?.pickupWindow?.end ?? '21:00',
    weekly,
    autoPublish: listing?.autoPublish ?? false,
    dynamicPricing: { ...(listing?.dynamicPricing ?? DYNAMIC_PRICING_OFF) },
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
    discountPercent: chipOf(suggested.pricing.originalPrice, suggested.pricing.discountedPrice),
    acceptPromise: false,
    saleTime: '',
    pickupStart: suggested.pickupWindow.start,
    pickupEnd: suggested.pickupWindow.end,
    weekly,
    autoPublish: false,
    dynamicPricing: { ...DYNAMIC_PRICING_OFF },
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
  // Off, the setting is kept as it is (the API stores it for later); on, the price must honour it.
  if (form.dynamicPricing.enabled && !dynamicLevelsOf(form).ok) return 'dynamicPricing';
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
    dynamicPricing: { ...form.dynamicPricing },
  };
}

/**
 * The five price levels of the typed prices at the chosen deepest discount
 * (`dynamicPriceLevels`, the rule the server's sweep follows), or why there
 * are none: `invalid_price` while either price is not typed yet.
 */
export function dynamicLevelsOf(form: BagForm): DynamicPriceLevelsResult {
  const original = parsePrice(form.originalPrice);
  const start = parsePrice(form.discountedPrice);
  if (original === null || start === null) return { ok: false, reason: 'invalid_price' };
  return dynamicPriceLevels(original, start, form.dynamicPricing.deepestDiscount);
}

/** The original price as typed, when it is one: the promise line names it. */
export function typedOriginalPrice(form: BagForm): number | null {
  return parsePrice(form.originalPrice);
}

/** What the customer pays as the form holds it, when it is a price. */
export function typedCustomerPrice(form: BagForm): number | null {
  return parsePrice(form.discountedPrice);
}

/** The customer price for `original` at the chip, as sent ("3.600"); empty with no original yet. */
function chipPriceText(original: string, percent: number): string {
  const value = parsePrice(original);
  return value === null ? '' : customerPays(value, percent).toFixed(3);
}

/**
 * A new original value. With a chip picked, the customer price follows it;
 * with none (a stored price no chip gives), the stored price is kept as it is
 * until the merchant picks a chip.
 */
export function withOriginalPrice(form: BagForm, originalPrice: string): BagForm {
  return {
    ...form,
    originalPrice,
    discountedPrice:
      form.discountPercent === null
        ? form.discountedPrice
        : chipPriceText(originalPrice, form.discountPercent),
  };
}

/** A discount chip picked: the customer price is the original at that discount. */
export function withDiscount(form: BagForm, percent: number): BagForm {
  return {
    ...form,
    discountPercent: percent,
    discountedPrice: chipPriceText(form.originalPrice, percent),
  };
}

type Week = BagForm['weekly'];

/** How the week is shown: one number for every selling day, or a number per day. */
export type WeekMode = 'same' | 'perDay';

/** The number the one stepper shows: the first selling day's, else Monday's. */
export function sameQuantityOf(weekly: Week): string {
  const first = WEEKDAYS.find(day => weekly[day].enabled) ?? 'monday';
  return weekly[first].quantity;
}

/** Every selling day gets `quantity`; a day switched off keeps its own number. */
export function withSameQuantity(weekly: Week, quantity: string): Week {
  return Object.fromEntries(
    WEEKDAYS.map(day => [day, weekly[day].enabled ? { ...weekly[day], quantity } : weekly[day]]),
  ) as Week;
}

/**
 * A day switched on or off. Switched on while every day sells one number, it
 * takes that number (when another day sells); in the per-day mode, and when
 * switched off, it keeps its own.
 */
export function withDayEnabled(weekly: Week, day: Weekday, enabled: boolean, mode: WeekMode): Week {
  const anotherSells = WEEKDAYS.some(other => other !== day && weekly[other].enabled);
  const quantity =
    enabled && mode === 'same' && anotherSells ? sameQuantityOf(weekly) : weekly[day].quantity;
  return { ...weekly, [day]: { enabled, quantity } };
}

/** Every selling day has the same number (true with none or one selling). */
export function isUniformWeek(weekly: Week): boolean {
  const numbers = new Set(
    WEEKDAYS.filter(day => weekly[day].enabled).map(day => weekly[day].quantity.trim()),
  );
  return numbers.size <= 1;
}

/** The bags a week on the selling days; a number the form refuses counts nothing. */
export function weekTotal(weekly: Week): number {
  return WEEKDAYS.reduce(
    (total, day) => total + (weekly[day].enabled ? (parseQuantity(weekly[day].quantity) ?? 0) : 0),
    0,
  );
}
