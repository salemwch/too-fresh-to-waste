/**
 * OfferCard - one tap target, and styles that survive a re-render.
 *
 * The shop name was once a Pressable nested inside the card's own button,
 * disabled because no caller gave it a handler. A Pressable is an accessible
 * element of its own, so a screen reader stopped on the name as a second,
 * dead target inside the card. The whole card is the one target to the offer;
 * the name is plain text (ARCHITECTURE.md decision 8).
 *
 * The StyleSheet used to be rebuilt on every render of every card. It is now
 * memoised on what it reads, so a re-render with the same theme and ratio
 * hands the same style objects down (performance rule 1).
 */

import { act, render, within } from '@testing-library/react-native';
import React, { useState } from 'react';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

import type { OfferCardProps } from '../OfferCard.types';
import type { ReactTestInstance } from 'react-test-renderer';

const SHOP = 'Boulangerie du Coin';

const offer = {
  id: 'o1',
  title: 'Panier surprise',
  image: undefined,
  pricing: { originalPrice: 10, discountedPrice: 3, discountPercentage: 70, currency: 'TND' },
  availableQuantity: 5,
  availableUntil: '2099-01-01T23:00:00.000Z',
  pickupTimeSlots: [{ startTime: '18:00', endTime: '20:00' }],
  status: 'active',
  establishment: { name: SHOP },
} as unknown as OfferCardProps['offer'];

const card = (props: Partial<OfferCardProps> = {}) => (
  <ThemeProvider>
    <OfferCard offer={offer} {...props} />
  </ThemeProvider>
);

/** Every host element between `node` (exclusive) and the card (exclusive). */
const ancestorsUpToCard = (node: ReactTestInstance): ReactTestInstance[] => {
  const chain: ReactTestInstance[] = [];
  let current = node.parent;
  while (current !== null && current.props['testID'] !== 'offer-card') {
    if (typeof current.type === 'string') chain.push(current);
    current = current.parent;
  }
  return chain;
};

describe('OfferCard tap targets', () => {
  it('keeps the shop name as plain text inside the one card button', () => {
    const view = render(card({ onPress: jest.fn() }));
    const name = within(view.getByTestId('offer-card-text')).getByText(SHOP);

    const focusable = ancestorsUpToCard(name).filter(
      node => node.props['accessible'] === true || node.props['accessibilityRole'] === 'button',
    );

    expect(focusable).toHaveLength(0);
  });

  it('has exactly two buttons with the heart shown: the card and the heart', () => {
    const view = render(card({ onPress: jest.fn(), onFavorite: jest.fn() }));

    expect(view.getAllByRole('button')).toHaveLength(2);
  });

  it('has the card as its only button when the heart is hidden', () => {
    const view = render(card({ onPress: jest.fn(), showFavorite: false }));

    expect(view.getAllByRole('button')).toHaveLength(1);
  });
});

describe('OfferCard styles', () => {
  const priceRowStyle = (view: ReturnType<typeof render>): unknown =>
    view.getByTestId('offer-card-price-row').props['style'];

  it('hands the same style objects down when it re-renders with the same ratio', () => {
    // The card re-renders under a provider that does not: ThemeProvider builds
    // a new theme object each time it renders itself, which is a new theme.
    let renderAgain = (): void => undefined;
    const Parent = () => {
      const [count, setCount] = useState(0);
      renderAgain = () => setCount(count + 1);
      // A new handler on each render makes the memoised card render again.
      return <OfferCard offer={offer} onPress={() => count} />;
    };
    const view = render(
      <ThemeProvider>
        <Parent />
      </ThemeProvider>,
    );
    const before = priceRowStyle(view);

    act(() => renderAgain());

    expect(priceRowStyle(view)).toBe(before);
  });

  it('rebuilds the styles when the image ratio changes', () => {
    const view = render(card({ imageAspectRatio: 1.8 }));
    const before = priceRowStyle(view);

    view.rerender(card({ imageAspectRatio: 1.4 }));

    expect(priceRowStyle(view)).not.toBe(before);
  });
});
