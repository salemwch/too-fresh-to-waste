/**
 * OfferCard - the collection-window line names the right day, in every
 * language, and keeps its separator between the window and the distance.
 *
 * On an OPPO CPH1937 (2026-10-29) a card in Home's Pickup Tomorrow read
 * "🕐 Pick up today : 00:00 - 15:00": the card had one string, "today", for
 * every offer. The day now comes from pickupDay, the rule Home's sections,
 * the offer details and checkout share.
 *
 * In Arabic the row mirrors, so the window sits on the right and the distance
 * on the left. The dot used to be the first character of the distance text,
 * "• 8.8km", which put it on the distance's outer edge; it is now its own
 * element between the two, and the row's own mirroring keeps it there.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { pickupDateLabel } from '@/utils/pickupDay';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

// 10:00 in Tunis on 28 Oct 2026.
const NOW = Date.parse('2026-10-28T09:00:00.000Z');

const WINDOW = '00:00 - 15:00';

const offerOpening = (availableFrom: string, availableUntil: string) =>
  ({
    id: 'o1',
    title: 'Delicious Surprise Bag',
    image: undefined,
    pricing: { originalPrice: 10, discountedPrice: 3, discountPercentage: 70, currency: 'TND' },
    availableQuantity: 5,
    availableFrom,
    availableUntil,
    pickupTimeSlots: [{ startTime: '00:00', endTime: '15:00' }],
    distance: 8800,
    status: 'active',
  }) as never;

const DAYS = {
  today: offerOpening('2026-10-28T08:00:00.000Z', '2026-10-28T14:00:00.000Z'),
  // The device case: a Pickup Tomorrow offer, open from midnight.
  tomorrow: offerOpening('2026-10-28T23:00:00.000Z', '2026-10-29T14:00:00.000Z'),
  later: offerOpening('2026-10-30T23:00:00.000Z', '2026-10-31T14:00:00.000Z'),
};

/** The separator is hidden from screen readers, so queries ask for hidden elements. */
const HIDDEN = { includeHiddenElements: true } as const;

const fill = (template: string, values: Record<string, string>): string =>
  Object.entries(values).reduce((s, [key, value]) => s.replace(`{{${key}}}`, value), template);

const renderCard = (offer: never) =>
  render(
    <ThemeProvider>
      <OfferCard offer={offer} showEstablishment={false} />
    </ThemeProvider>,
  );

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe.each([
  ['en', en],
  ['fr', fr],
  ['ar', ar],
] as const)('OfferCard collection-window line in %s', (locale, t) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('says today for an offer open today', () => {
    const view = renderCard(DAYS.today);

    expect(view.getByText(fill(t.offers.cardPickupToday, { time: WINDOW }))).toBeTruthy();
  });

  it('says tomorrow for a Pickup Tomorrow offer, never today', () => {
    const view = renderCard(DAYS.tomorrow);

    expect(view.getByText(fill(t.offers.cardPickupTomorrow, { time: WINDOW }))).toBeTruthy();
    expect(view.queryByText(fill(t.offers.cardPickupToday, { time: WINDOW }))).toBeNull();
  });

  it('names the date for an offer scheduled after tomorrow', () => {
    const view = renderCard(DAYS.later);
    // 30 Oct 23:00 UTC is 31 Oct in Tunis.
    const date = pickupDateLabel(new Date('2026-10-30T23:00:00.000Z'), locale);

    expect(view.getByText(fill(t.offers.cardPickupOn, { date, time: WINDOW }))).toBeTruthy();
  });

  it('writes the distance in the language, with its own separator', () => {
    const view = renderCard(DAYS.today);

    expect(view.getByText(fill(t.location.distanceKm, { value: '8.8' }))).toBeTruthy();
    expect(view.getByTestId('offer-card-pickup-separator', HIDDEN)).toBeTruthy();
  });
});

describe('OfferCard separator under RTL', () => {
  it('sits between the window and the distance, in a row that mirrors', () => {
    const view = renderCard(DAYS.today);
    const row = view.getByTestId('offer-card-pickup-row');
    const order = (row.props['children'] as unknown[]).filter(Boolean);

    // Source order window, dot, distance; flexDirection 'row' flips the whole
    // row under RTL, so the dot stays in the middle. 'row-reverse' or a dot
    // inside either text would not.
    expect(flat(row.props['style'])['flexDirection']).toBe('row');
    expect(order).toHaveLength(3);
    expect(view.getByTestId('offer-card-pickup-separator', HIDDEN).props['children']).toBe('•');
    // Neither text carries a dot of its own any more.
    expect(view.queryByText(/•/)).toBeNull();
  });
});

const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, unknown>;
