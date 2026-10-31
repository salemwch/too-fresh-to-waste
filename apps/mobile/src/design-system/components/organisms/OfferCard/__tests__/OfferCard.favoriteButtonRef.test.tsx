/**
 * OfferCard hands its heart to the caller (`favoriteButtonRef`): the
 * first-save consent sheet sends a screen reader's focus back to it on close
 * (DESIGN.md §13.5). The ref must land on the heart itself, the element with
 * the add / remove label, not on the card.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';

import en from '@/i18n/locales/en.json';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

import type { View } from 'react-native';

const offer = {
  id: 'o1',
  title: 'Surprise Bag',
  image: undefined,
  pricing: { originalPrice: 30, discountedPrice: 10, discountPercentage: 67, currency: 'TND' },
  availableQuantity: 3,
  availableUntil: '2099-01-01T18:00:00.000Z',
  status: 'active',
  establishment: { id: 'e1', name: 'Bakery' },
} as never;

it('points the ref at the heart', () => {
  const heartRef = React.createRef<React.ComponentRef<typeof View>>();
  render(
    <ThemeProvider>
      <OfferCard offer={offer} onFavorite={jest.fn()} favoriteButtonRef={heartRef} />
    </ThemeProvider>,
  );

  // The ref holds the heart's view: the one with the add / remove label.
  const held = heartRef.current as unknown as { props?: { accessibilityLabel?: string } } | null;
  expect(held?.props?.accessibilityLabel).toBe(en.offers.a11yAddFavorite);
  expect(screen.getByLabelText(en.offers.a11yAddFavorite)).toBeTruthy();
});
