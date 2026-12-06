import { APP_LOCALES, type AppLocale } from '../../../../common/i18n/request-locale';
import type { SlotRule } from '../../copy/copy-guard';
import { FAVORITE_BACK_DEFAULT_COPY } from '../favorite-back/favorite-back.copy';

export type PriceReducedPickupSlot = 'pickupToday' | 'pickupTomorrow' | 'pickupDate';
export type PriceReducedSlot = 'title' | 'body' | PriceReducedPickupSlot;

export interface PriceReducedLocaleCopy {
  title: string;
  body: string;
  pickup: Readonly<Record<PriceReducedPickupSlot, string>>;
}

/** The tokens each slot may and must hold. Code-only: no admin editor in v1 (spec Decisions, 2026-12-06). */
export const PRICE_REDUCED_SLOT_RULES: Readonly<Record<PriceReducedSlot, SlotRule>> = {
  title: { allowed: ['shop'], required: ['shop'], urgency: false },
  body: {
    allowed: ['shop', 'price', 'bag', 'pickup'],
    required: ['shop', 'price', 'pickup'],
    urgency: false,
  },
  pickupToday: { allowed: ['until'], required: ['until'], urgency: false },
  pickupTomorrow: { allowed: ['from', 'until'], required: ['until'], urgency: false },
  pickupDate: { allowed: ['date', 'until'], required: ['date', 'until'], urgency: false },
};

/** The pickup phrases are favourite-back's own, so the two pushes word a pickup the same way. */
const pickupOf = (locale: AppLocale): PriceReducedLocaleCopy['pickup'] => {
  const { pickupToday, pickupTomorrow, pickupDate } = FAVORITE_BACK_DEFAULT_COPY[locale].phrases;
  return { pickupToday, pickupTomorrow, pickupDate };
};

const WORDING: Readonly<Record<AppLocale, Pick<PriceReducedLocaleCopy, 'title' | 'body'>>> = {
  // "Price reduced" is the owner's wording (spec Decisions, 2026-12-06), never "dropped".
  en: { title: 'Price reduced at {shop}', body: '{shop}: now {price} for {bag}. {pickup}.' },
  fr: {
    title: 'Prix réduit chez {shop}',
    body: '{shop} : désormais {price} pour {bag}. {pickup}.',
  },
  // Waits for a native review, as the favourite-back Arabic does.
  ar: { title: 'تم تخفيض السعر في {shop}', body: '{shop}: السعر الآن {price} لـ{bag}. {pickup}.' },
};

/** The code's wording, en / fr / ar: the bag at a saved shop costs less now. */
export const PRICE_REDUCED_DEFAULT_COPY: Readonly<Record<AppLocale, PriceReducedLocaleCopy>> =
  Object.fromEntries(
    APP_LOCALES.map(locale => [locale, { ...WORDING[locale], pickup: pickupOf(locale) }]),
  ) as Record<AppLocale, PriceReducedLocaleCopy>;

export function priceReducedSlotText(copy: PriceReducedLocaleCopy, slot: PriceReducedSlot): string {
  return slot === 'title' || slot === 'body' ? copy[slot] : copy.pickup[slot];
}
