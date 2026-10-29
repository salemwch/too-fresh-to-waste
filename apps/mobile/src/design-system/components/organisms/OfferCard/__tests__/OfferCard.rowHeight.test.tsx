/**
 * OfferCard - one card is never taller than the others in its row.
 *
 * Every horizontal offer row (Home carousels, Search and Favorites
 * establishment rows) gives each cell the row's height, its tallest card's.
 * Two rules make that hold (DESIGN.md §13.4):
 *
 * 1. Every card has the same height before any layout: each line of text has
 *    a fixed slot. The title slot is two lines whatever the title, a shop with
 *    no name and a line with no window still take their line, and the
 *    collection-window line never wraps. So a taller card mounting mid-swipe
 *    cannot grow the row: there is no taller card.
 * 2. The card fills the height its row gives it, with the price row pinned to
 *    the bottom, so the guarantee holds wherever the card is placed.
 *
 * On an OPPO CPH1937 (2026-10-29) two Home cards sat side by side, one a line
 * taller: "🕐 Pick up today : 10:47 - 00:00" and "• 8.8km" did not fit on one
 * line, and the row was allowed to wrap. In French it wrapped on nearly every
 * card ("À retirer aujourd'hui"). The copy is now "🕐 Today 10:47 - 00:00".
 *
 * Jest runs no text layout, so these pin the structure and props that decide
 * it on device.
 */

import { render, within } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

const offer = {
  id: 'o1',
  title: 'Delicious Surprise Bag',
  image: undefined,
  pricing: { originalPrice: 10, discountedPrice: 3, discountPercentage: 70, currency: 'TND' },
  availableQuantity: 5,
  availableUntil: '2099-01-01T23:00:00.000Z',
  // The exact window that wrapped on the device.
  pickupTimeSlots: [{ startTime: '10:47', endTime: '00:00' }],
  distance: 8800,
  status: 'active',
  establishment: { name: 'Mövenpick Resort & Marine Spa Sousse' },
} as never;

// No availableFrom in the fixture, which reads as today.
const TIME = '🕐 Today 10:47 - 00:00';

const renderCard = (props: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) =>
  render(
    <ThemeProvider>
      <OfferCard offer={{ ...(offer as object), ...overrides } as never} {...props} />
    </ThemeProvider>,
  );

const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, unknown>;

/**
 * The text that holds a slot open (non-breaking spaces). It is hidden from
 * screen readers, so the queries ask for hidden elements too.
 */
const HIDDEN = { includeHiddenElements: true } as const;
const reservesIn = (element: Parameters<typeof within>[0]) =>
  within(element).queryAllByTestId('offer-card-line-reserve', HIDDEN);

describe('OfferCard height in a row', () => {
  // With onPress the card renders through Card's pressable branch (a Pressable
  // inside the press-scale Animated.View), which is what every carousel uses;
  // without it, through the static View branch.
  it.each([
    ['pressable', { onPress: jest.fn() }],
    ['static', {}],
  ] as const)('fills the height its row gives it (%s card)', (_branch, props) => {
    expect(flat(renderCard(props).getByTestId('offer-card').props['style'])['flexGrow']).toBe(1);
  });

  it('keeps the fill under a carousel width and margin style', () => {
    const card = renderCard({ onPress: jest.fn(), style: { width: 260, marginEnd: 12 } });

    expect(flat(card.getByTestId('offer-card').props['style'])['flexGrow']).toBe(1);
  });

  it('pins the price row to the bottom, so stretched cards line up their prices', () => {
    const view = renderCard();

    expect(flat(view.getByTestId('offer-card-price-row').props['style'])['marginTop']).toBe('auto');
  });
});

describe('OfferCard fixed line slots', () => {
  it.each([
    ['a one-line title', 'Bag'],
    [
      'a title longer than two lines',
      'Grand panier du boulanger avec viennoiseries du matin et pain',
    ],
  ])('holds two title lines for %s, the title laid over them', (_case, title) => {
    const view = renderCard({}, { title });
    const slot = view.getByTestId('offer-card-title-slot');
    const [reserve] = reservesIn(slot);
    const shown = within(slot).getByText(title);

    // Two lines of the title's own type, so the slot follows the font size.
    expect(reserve?.props['children']).toBe('\u00A0\n\u00A0');
    expect(reserve?.props['variant']).toBe(shown.props['variant']);
    // The title takes no height of its own and is cut at two lines.
    expect(flat(shown.props['style'])['position']).toBe('absolute');
    expect(shown.props['numberOfLines']).toBe(2);
  });

  it('keeps the shop line when the shop has no name', () => {
    const view = renderCard({}, { establishment: { name: '' } });

    expect(reservesIn(view.getByTestId('offer-card-title-slot'))).toHaveLength(1);
    // The title's reserve plus the shop line's.
    expect(view.getAllByTestId('offer-card-line-reserve', HIDDEN)).toHaveLength(2);
  });

  it('keeps the window line when there is neither a window nor a distance', () => {
    const view = renderCard(
      {},
      { pickupTimeSlots: [], availableUntil: undefined, distance: undefined },
    );

    expect(reservesIn(view.getByTestId('offer-card-pickup-row'))).toHaveLength(1);
  });

  it('reserves nothing extra on a card with every line filled', () => {
    const view = renderCard();

    expect(view.getAllByTestId('offer-card-line-reserve', HIDDEN)).toHaveLength(1);
    expect(reservesIn(view.getByTestId('offer-card-pickup-row'))).toHaveLength(0);
  });

  it('hides the reserves from screen readers', () => {
    const view = renderCard({}, { establishment: { name: '' } });

    for (const reserve of view.getAllByTestId('offer-card-line-reserve', HIDDEN)) {
      expect(reserve.props['importantForAccessibility']).toBe('no-hide-descendants');
      expect(reserve.props['accessibilityElementsHidden']).toBe(true);
    }
  });
});

describe('OfferCard collection-window line', () => {
  it('keeps the time and the distance on one line', () => {
    const view = renderCard();

    expect(flat(view.getByTestId('offer-card-pickup-row').props['style'])['flexWrap']).not.toBe(
      'wrap',
    );
  });

  it('shrinks a long time to fit its line instead of wrapping or cutting it', () => {
    const time = renderCard().getByText(TIME);

    expect(time.props['numberOfLines']).toBe(1);
    expect(time.props['adjustsFontSizeToFit']).toBe(true);
    // Gives way to the distance, which keeps its size.
    expect(flat(time.props['style'])['flexShrink']).toBe(1);
  });

  it('keeps the distance at full size, on the same line', () => {
    const distance = renderCard().getByText('8.8 km');

    expect(distance.props['numberOfLines']).toBe(1);
    expect(flat(distance.props['style'])['flexShrink']).toBe(0);
  });

  it('renders the distance alone, without a separator, when there is no time', () => {
    const view = renderCard({}, { pickupTimeSlots: [], availableUntil: undefined });

    expect(view.getByText('8.8 km')).toBeTruthy();
    expect(view.queryByTestId('offer-card-pickup-separator')).toBeNull();
    expect(view.queryByText(/Today/)).toBeNull();
  });
});
