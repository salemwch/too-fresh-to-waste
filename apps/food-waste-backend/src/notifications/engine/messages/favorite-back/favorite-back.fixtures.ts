import { APP_LOCALES, type AppLocale } from '../../../../common/i18n/request-locale';
import { dayLabelOf } from '../../copy/copy-format';
import { graphemesOf, visibleLength } from '../../copy/graphemes';

import type { FavoriteBackFacts } from './favorite-back.facts';
import type { RenderChoice } from './favorite-back.render';

/** 11:00 in Tunis. Every worst-case render is taken at this instant. */
export const FIXTURE_NOW = new Date('2026-10-29T10:00:00.000Z');
/** The highest `scarcityMaxLeft` a setting can take (Task 6 asserts it): two digits, still "scarce". */
export const FIXTURE_SCARCE_LEFT = 10;
/** `Offer.totalQuantity`'s maximum: the most bags a push can count. */
export const FIXTURE_PLENTY_LEFT = 1000;

const ofGraphemes = (seed: string, count: number): string => {
  const parts = graphemesOf(seed);
  return Array.from({ length: count }, (_, i) => parts[i % parts.length] ?? '').join('');
};

/** 40 graphemes each, with an emoji and a combining mark: longer than any real name is cut to. */
export const FIXTURE_SHOP_NAMES = {
  latin: ofGraphemes('Pâtisserie Amélie \u{1F950} du Grand Lac & Fils ', 40),
  arabic: ofGraphemes('مخبزة وحلويّات النجمة \u{1F956} الذهبية للعائلة ', 40),
} as const;

/**
 * The two price phrases at the longest a real offer plausibly prints
 * (`PriceInfoDto` has no maximum): with the old price, and the new price alone.
 * "99999.99 TND" is 12 graphemes; a longer price can still pass the save and
 * fail at send, where the per-slot fallback to the default catches it.
 */
const PRICE_FORMS: readonly { newPrice: number; oldPrice: number | null }[] = [
  { newPrice: 9999.99, oldPrice: 99999.99 },
  { newPrice: 99999.99, oldPrice: null },
];

/** Today until 23:59, tomorrow 23:58-23:59, and the date whose label is longest in this locale (next year: printed with its year). */
export function pickups(locale: AppLocale): readonly { from: Date; until: Date }[] {
  const dates = Array.from(
    { length: 12 },
    (_, month) => new Date(Date.UTC(2027, month, 28, 22, 58)),
  );
  const longest = dates.reduce((a, b) =>
    visibleLength(dayLabelOf(b, locale, FIXTURE_NOW)) >
    visibleLength(dayLabelOf(a, locale, FIXTURE_NOW))
      ? b
      : a,
  );
  return [
    { from: FIXTURE_NOW, until: new Date('2026-10-29T22:59:00.000Z') },
    { from: new Date('2026-10-30T22:58:00.000Z'), until: new Date('2026-10-30T22:59:00.000Z') },
    { from: longest, until: new Date(longest.getTime() + 60_000) },
  ];
}

export interface WorstCase {
  facts: FavoriteBackFacts;
  choice: RenderChoice;
}

/** 3 locales x 2 shop names x 2 price forms x 2 stock levels x 3 pickup days = 72. */
export function worstCaseCases(): WorstCase[] {
  return APP_LOCALES.flatMap(locale =>
    Object.values(FIXTURE_SHOP_NAMES).flatMap(shopName =>
      PRICE_FORMS.flatMap(({ newPrice, oldPrice }) =>
        [FIXTURE_SCARCE_LEFT, FIXTURE_PLENTY_LEFT].flatMap(bagsLeft =>
          pickups(locale).map(pickup => ({
            facts: {
              offerId: '000000000000000000000000',
              shopName,
              establishmentType: 'restaurant',
              newPrice,
              oldPrice,
              currency: 'TND',
              bagsLeft,
              pickupFrom: pickup.from,
              pickupUntil: pickup.until,
              ownerIds: [],
            },
            choice: { locale, now: FIXTURE_NOW, scarcityMaxLeft: FIXTURE_SCARCE_LEFT },
          })),
        ),
      ),
    ),
  );
}
