/**
 * OfferCard - the Home mascot strip (DESIGN.md §19-E39).
 *
 * The coloured band under the photo on Home cards: a small bag face and one
 * line of copy centred on it. These pin what the owner approved on 2026-10-17:
 * watermelon on Urgent, the bag about the height of two lines of copy, and copy that
 * wraps rather than being cut when it is longer than one line.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';
import Svg from 'react-native-svg';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

import type { MascotVariant } from '../OfferCard.types';

const offer = {
  id: 'o1',
  title: 'Surprise Bag',
  image: undefined,
  pricing: { originalPrice: 30, discountedPrice: 10, discountPercentage: 67, currency: 'TND' },
  availableQuantity: 3,
  availableUntil: '2099-01-01T18:00:00.000Z',
  status: 'active',
} as never;

const COPY = 'Please! Don’t let them throw me away';

// `null`, not `undefined`, for no copy: `undefined` would take the default.
const renderStrip = (variant: MascotVariant | undefined, copy: string | null = COPY) =>
  render(
    <ThemeProvider>
      <OfferCard
        offer={offer}
        showEstablishment={false}
        {...(variant ? { mascotVariant: variant } : {})}
        {...(copy !== null ? { mascotCopy: copy } : {})}
      />
    </ThemeProvider>,
  );

const flat = (style: unknown) => StyleSheet.flatten(style as never) as Record<string, unknown>;

describe('OfferCard mascot strip', () => {
  it('paints the Urgent strip and price in watermelon', () => {
    const view = renderStrip('urgent');
    const strip = view.getByTestId('offer-card-mascot-strip');

    expect(flat(strip.props['style'])['backgroundColor']).toBe('#D63850');
    expect(flat(view.getByText('10.00 TND').props['style'])['color']).toBe('#D63850');
  });

  it.each([
    ['hottest', '#B45309'],
    ['today', '#15803D'],
    ['tomorrow', '#4F46E5'],
  ] as const)('paints the %s strip in its AA-passing colour', (variant, colour) => {
    const view = renderStrip(variant);

    expect(
      flat(view.getByTestId('offer-card-mascot-strip').props['style'])['backgroundColor'],
    ).toBe(colour);
  });

  it('draws the bag at 27 x 32, about two lines of copy (2 x 15)', () => {
    const view = renderStrip('urgent');
    const bag = view.UNSAFE_getAllByType(Svg).find(svg => svg.props['viewBox'] === '0 0 44 52');

    expect(bag?.props['width']).toBe(27);
    expect(bag?.props['height']).toBe(32);
  });

  it('lets long copy wrap to three lines instead of cutting it', () => {
    const view = renderStrip('urgent');

    expect(view.getByText(COPY).props['numberOfLines']).toBe(3);
  });

  it('sets the copy without the label tracking, as approved', () => {
    const view = renderStrip('urgent');

    expect(flat(view.getByText(COPY).props['style'])['letterSpacing']).toBe(0);
  });

  it('renders no strip when the card is not in a Home section', () => {
    const view = renderStrip(undefined, null);

    expect(view.queryByTestId('offer-card-mascot-strip')).toBeNull();
  });

  it('renders no strip when a variant arrives without its copy', () => {
    const view = renderStrip('urgent', null);

    expect(view.queryByTestId('offer-card-mascot-strip')).toBeNull();
  });
});
