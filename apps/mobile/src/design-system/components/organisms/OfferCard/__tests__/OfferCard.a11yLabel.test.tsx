/**
 * OfferCard - the label TalkBack / VoiceOver reads for the whole card.
 *
 * It is built from translated clauses (summary, discount, distance, the pickup
 * day and window, then one of starts-at / items-left / sold-out), each carrying
 * its own leading separator. The pickup clause says the day the card shows
 * ("retrait demain 19:00"), without the card's clock emoji, which a screen
 * reader announces as a time of its own.
 * It used to be an English template with English clauses appended, so a French
 * or Arabic screen-reader user heard English on every card. English is the one
 * locale where that regression is invisible, so these assert in fr and ar, and
 * compare the whole label: a clause dropped, reordered or left in English fails.
 *
 * Expected text is read from the locale files at test time, not copied here.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { CtaState } from '@/features/offers/types';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';
import { pickupDateLabel } from '@/utils/pickupDay';

import { formatStartTime } from '../OfferCard.types';

import type { OfferCardProps } from '../OfferCard.types';

type Bundle = typeof fr;
type Values = Readonly<Record<string, string | number>>;

/** `{{name}}` interpolation, as i18next does it with escaping off. */
const fill = (template: string, values: Values): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/gu, (_match, name: string) => String(values[name]));

/**
 * The plural form i18next picks for `count`: the locale's own category, else
 * the base key. `_other` last, only so a bundle that has no base key still
 * yields a string to compare against.
 */
const pluralOf = (
  section: Readonly<Record<string, unknown>>,
  key: string,
  locale: string,
  count: number,
): string => {
  const form = new Intl.PluralRules(locale).select(count);
  const value = section[`${key}_${form}`] ?? section[key] ?? section[`${key}_other`];
  if (typeof value !== 'string') throw new Error(`no ${key} for ${locale}`);
  return fill(value, { count });
};

const BUNDLES: ReadonlyArray<readonly [string, Bundle]> = [
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
];

const TITLE = 'Panier surprise';
const SHOP = 'Boulangerie du Lac';
const AVAILABLE_FROM = '2099-01-01T13:30:00.000Z';
// 10:00 in Tunis on 28 Oct 2026, the day every expected clause is read on.
const NOW = Date.parse('2026-10-28T09:00:00.000Z');
const TODAY = '2026-10-28';
// availableUntil 18:00 UTC is 19:00 at the shop; the card shows it with no slots.
const CLOSES = '19:00';

const baseOffer = {
  id: 'o1',
  title: TITLE,
  image: undefined,
  pricing: { originalPrice: 30, discountedPrice: 10, discountPercentage: 67, currency: 'TND' },
  availableQuantity: 5,
  availableUntil: '2099-01-01T18:00:00.000Z',
  availableFrom: '2026-01-01T08:00:00.000Z',
  distance: 1500,
  establishment: { name: SHOP },
  status: 'active',
};

const labelOf = (offer: Record<string, unknown>): string => {
  const view = render(
    <ThemeProvider>
      <OfferCard offer={offer as unknown as OfferCardProps['offer']} showEstablishment={false} />
    </ThemeProvider>,
  );
  const label: unknown = view.getByTestId('offer-card').props['accessibilityLabel'];
  if (typeof label !== 'string') throw new Error('the card has no accessibility label');
  return label;
};

const summary = (t: Bundle, establishment: string): string =>
  fill(t.offers.a11yOfferCardSummary, {
    title: TITLE,
    establishment,
    price: 10,
    currency: 'TND',
  });

/** The pickup clause for an offer whose window is open today. */
const pickupToday = (t: Bundle): string =>
  fill(t.offers.a11yOfferCardPickupToday, { time: CLOSES });

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe.each(BUNDLES)('OfferCard accessibility label in %s', (locale, t) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('reads every clause in the language, items left in its plural form for 5', () => {
    const expected =
      summary(t, SHOP) +
      fill(t.offers.a11yOfferCardDiscount, { percent: 67 }) +
      fill(t.offers.a11yOfferCardDistance, {
        distance: fill(t.location.distanceKm, { value: '1.5' }),
      }) +
      pickupToday(t) +
      pluralOf(t.offers, 'a11yItemsLeft', locale, 5);

    expect(labelOf(baseOffer)).toBe(expected);
  });

  it('says sold out, in the language, when nothing is left', () => {
    const expected =
      summary(t, SHOP) +
      fill(t.offers.a11yOfferCardDiscount, { percent: 67 }) +
      fill(t.offers.a11yOfferCardDistance, {
        distance: fill(t.location.distanceKm, { value: '1.5' }),
      }) +
      pickupToday(t) +
      t.offers.a11ySoldOut;

    expect(labelOf({ ...baseOffer, availableQuantity: 0 })).toBe(expected);
  });

  it('says when an offer that has not started yet starts, instead of a count', () => {
    const time = formatStartTime(AVAILABLE_FROM);
    if (time === null) throw new Error('fixture start time did not parse');
    const expected =
      summary(t, SHOP) +
      fill(t.offers.a11yOfferCardDiscount, { percent: 67 }) +
      fill(t.offers.a11yOfferCardDistance, {
        distance: fill(t.location.distanceKm, { value: '1.5' }),
      }) +
      fill(t.offers.a11yOfferCardPickupOn, {
        date: pickupDateLabel(new Date(AVAILABLE_FROM), locale, TODAY),
        time: CLOSES,
      }) +
      fill(t.offers.a11yOfferCardStartsAt, { time });

    expect(
      labelOf({ ...baseOffer, ctaState: CtaState.NOT_STARTED, availableFrom: AVAILABLE_FROM }),
    ).toBe(expected);
  });

  it('names an unknown establishment in the language and skips the absent clauses', () => {
    const { establishment: _omitted, distance: _none, ...rest } = baseOffer;
    const expected =
      summary(t, t.offers.a11yUnknownEstablishment) +
      pickupToday(t) +
      pluralOf(t.offers, 'a11yItemsLeft', locale, 5);

    expect(labelOf({ ...rest, pricing: { ...baseOffer.pricing, discountPercentage: 0 } })).toBe(
      expected,
    );
  });

  it('says tomorrow for a Pickup Tomorrow offer, as the card shows it', () => {
    const label = labelOf({
      ...baseOffer,
      availableFrom: '2026-10-28T23:00:00.000Z', // 00:00 on the 29th in Tunis
      availableUntil: '2026-10-29T14:00:00.000Z',
      pickupTimeSlots: [{ startTime: '00:00', endTime: '15:00' }],
    });

    expect(label).toContain(fill(t.offers.a11yOfferCardPickupTomorrow, { time: '00:00 - 15:00' }));
    expect(label).not.toContain(fill(t.offers.a11yOfferCardPickupToday, { time: '00:00 - 15:00' }));
  });

  it('never reads out the clock emoji', () => {
    expect(labelOf(baseOffer)).not.toContain('🕐');
  });

  it('leaves no placeholder or English clause in the label', () => {
    const label = labelOf(baseOffer);

    expect(label).not.toMatch(/\{\{|offers\.a11y/u);
    expect(label).not.toMatch(/items left|% off|away|from Boulangerie|Price|pickup/u);
  });
});
