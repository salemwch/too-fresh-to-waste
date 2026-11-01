/**
 * OfferCard - one card is never taller than the others in its row.
 *
 * Every horizontal offer row (Home carousels, Search and Favorites
 * establishment rows) gives each cell the row's height, its tallest card's.
 * Two rules make that hold (DESIGN.md §13.4):
 *
 * 1. Every card has the same height before any layout: the text block (title,
 *    shop, pickup line) is held at one height by one hidden reserve - the
 *    title line (and the favourite button's box), the shop line, the pickup
 *    line - and
 *    the collection-window line never wraps. So a taller card mounting
 *    mid-swipe cannot grow the row: there is no taller card. The real lines
 *    sit together over it from the top; unused room is left once, below them.
 * 2. The card fills the height its row gives it, with the price row pinned to
 *    the bottom, so the guarantee holds wherever the card is placed.
 *
 * The reserve used to sit inside the title slot, so on the same OPPO
 * (2026-10-31) a one-line "Panier surprise gourmand" had an empty line between
 * it and the shop name. The block reserve leaves no room between lines.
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

/**
 * The type a rendered line is set in: what decides its height. The host Text
 * carries the resolved style, not the variant name.
 */
const typeOf = (line: { props: Record<string, unknown> }) => {
  const style = flat(line.props['style']);
  return {
    fontFamily: style['fontFamily'],
    fontSize: style['fontSize'],
    fontWeight: style['fontWeight'],
    lineHeight: style['lineHeight'],
  };
};

/** The reserve block: what it holds, line by line, and the row each sits in. */
const reserveOf = (view: ReturnType<typeof renderCard>) =>
  view.getByTestId('offer-card-text-reserve', HIDDEN);
const reserveShape = (view: ReturnType<typeof renderCard>) => {
  const reserve = reserveOf(view);
  const rows = (reserve.props['children'] as Array<React.ReactElement | false>).filter(
    (row): row is React.ReactElement => row !== false,
  );
  return {
    lines: within(reserve)
      .getAllByTestId('offer-card-line-reserve', HIDDEN)
      .map(line => ({ type: typeOf(line), text: line.props['children'] as unknown })),
    rows: rows.map(row => flat((row.props as { style: unknown }).style)),
  };
};
/** The real lines, in the order they stack (title row, shop row, pickup row). */
const shownRows = (view: ReturnType<typeof renderCard>) =>
  (view.getByTestId('offer-card-text').props['children'] as Array<React.ReactElement | null>).map(
    row => (row === null ? null : flat((row.props as { style: unknown }).style)),
  );

/** What a reserve line says: one non-breaking space. */
const ONE_LINE = String.fromCharCode(0xa0);

describe('OfferCard text block', () => {
  it('reserves the block: the title line, the shop line, the pickup line', () => {
    const view = renderCard();
    const shape = reserveShape(view);
    const shown = view.getByTestId('offer-card-text');

    // Each line in the type its real line is set in, so the room follows the
    // user's font size; each in the same row style as its real line, so the
    // gaps between them match too.
    expect(shape.lines).toEqual([
      { type: typeOf(within(shown).getByText('Delicious Surprise Bag')), text: ONE_LINE },
      {
        type: typeOf(within(shown).getByText('Mövenpick Resort & Marine Spa Sousse')),
        text: ONE_LINE,
      },
      { type: typeOf(within(shown).getByText(TIME)), text: ONE_LINE },
    ]);
    expect(shape.lines[0]?.type['lineHeight']).toBeGreaterThan(0);
    expect(shape.rows).toEqual(shownRows(view));
  });

  // Every case a card in a row can be: the reserve, and so the height, is the
  // same one.
  it.each([
    ['a one-line title', {}, { title: 'Panier surprise gourmand' }],
    [
      'a title longer than one line',
      {},
      { title: 'Grand panier du boulanger avec viennoiseries du matin et pain' },
    ],
    ['a shop with no name', {}, { establishment: { name: '' } }],
    ['no window', {}, { pickupTimeSlots: [], availableUntil: undefined }],
    [
      'neither a window nor a distance',
      {},
      { pickupTimeSlots: [], availableUntil: undefined, distance: undefined },
    ],
    [
      'no name, no window, no distance',
      {},
      {
        establishment: { name: '' },
        pickupTimeSlots: [],
        availableUntil: undefined,
        distance: undefined,
      },
    ],
    ['a mascot strip', { mascotVariant: 'today', mascotCopy: 'Pick it up today' }, {}],
  ] as const)('keeps the full reserve for %s', (_case, props, overrides) => {
    const full = reserveShape(renderCard());

    expect(reserveShape(renderCard(props, overrides))).toEqual(full);
  });

  it('reserves only the lines the card is set to show', () => {
    const view = renderCard({ showEstablishment: false, showPickupTime: false });

    const { lines } = reserveShape(view);

    expect(lines).toHaveLength(1);
    expect(lines[0]?.text).toBe(ONE_LINE);
  });

  // At font scale 1 the favourite button (28, less its -4 top margin) is taller
  // than one title line (22): a reserve without its box would be 2 short, and
  // the real lines would run into the price row.
  it.each([
    ['holds the favourite button box', true, 1],
    ['holds no button box without the button', false, 0],
  ] as const)('the reserve title row %s', (_case, showFavorite, boxes) => {
    const view = renderCard({ showFavorite });
    const reserveTitleRow = (
      reserveOf(view).props['children'] as React.ReactElement[]
    )[0] as React.ReactElement<{ children: Array<React.ReactElement | false> }>;
    const parts = reserveTitleRow.props.children.filter(part => part !== false);

    expect(parts).toHaveLength(1 + boxes);
    if (boxes === 1) {
      const box = parts[1] as React.ReactElement<{
        style: unknown;
        children: React.ReactElement<{ style: unknown }>;
      }>;
      const shownTitleRow = (
        view.getByTestId('offer-card-text').props['children'] as React.ReactElement<{
          children: Array<React.ReactElement | false>;
        }>[]
      )[0];
      const shownButton = shownTitleRow?.props.children[1] as React.ReactElement<{
        style: unknown;
      }>;
      // Same padding and margins as the real button, and the icon's size.
      expect(flat(box.props.style)).toEqual(flat(shownButton.props.style));
      expect(flat(box.props.children.props.style)).toEqual({ width: 20, height: 20 });
    }
  });

  it('lays the real lines over the reserve from the top, at their own height', () => {
    const style = flat(renderCard().getByTestId('offer-card-text').props['style']);

    expect(style['position']).toBe('absolute');
    expect(style['top']).toBe(0);
    // A bottom anchor would stretch the lines over the reserve and could
    // spread them apart; they size themselves and the room stays below.
    expect(style['bottom']).toBeUndefined();
    expect(style['insetInlineStart']).toBe(0);
    expect(style['insetInlineEnd']).toBe(0);
  });

  it('puts the shop name right under the title, with no reserved line between', () => {
    const title = 'Panier surprise gourmand';
    const view = renderCard({}, { title });
    const shown = view.getByTestId('offer-card-text');
    const slot = view.getByTestId('offer-card-title-slot');

    // The device bug: a two-line reserve inside the title slot sat as an empty
    // line under a one-line title.
    expect(reservesIn(shown)).toHaveLength(0);
    expect(reservesIn(slot)).toHaveLength(0);
    // In flow, at its own height, cut at one line (the full title is on the
    // offer's page).
    expect(flat(within(slot).getByText(title).props['style'])['position']).toBeUndefined();
    expect(within(slot).getByText(title).props['numberOfLines']).toBe(1);
    // Title row, then the shop row, then the pickup row: nothing between.
    const rows = shown.props['children'] as Array<React.ReactElement | null>;
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row !== null)).toBe(true);
    expect(within(shown).getByText('Mövenpick Resort & Marine Spa Sousse')).toBeTruthy();
  });

  it('moves the pickup line up under the title when the shop has no name', () => {
    const view = renderCard({}, { establishment: { name: '' } });
    const [titleRow, shopRow, pickupRow] = shownRows(view);

    expect(titleRow).not.toBeNull();
    expect(shopRow).toBeNull();
    expect(pickupRow).toEqual(flat(view.getByTestId('offer-card-pickup-row').props['style']));
  });

  it('shows no empty pickup line when there is neither a window nor a distance', () => {
    const view = renderCard(
      {},
      { pickupTimeSlots: [], availableUntil: undefined, distance: undefined },
    );

    expect(view.queryByTestId('offer-card-pickup-row')).toBeNull();
    expect(shownRows(view)[2]).toBeNull();
  });

  it('hides the reserve from screen readers', () => {
    const view = renderCard({}, { establishment: { name: '' } });
    const reserve = reserveOf(view);

    expect(reserve.props['importantForAccessibility']).toBe('no-hide-descendants');
    expect(reserve.props['accessibilityElementsHidden']).toBe(true);
    for (const line of view.getAllByTestId('offer-card-line-reserve', HIDDEN)) {
      expect(line.props['importantForAccessibility']).toBe('no-hide-descendants');
      expect(line.props['accessibilityElementsHidden']).toBe(true);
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
