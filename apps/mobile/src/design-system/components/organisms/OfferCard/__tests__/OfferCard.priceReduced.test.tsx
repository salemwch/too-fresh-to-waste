/**
 * OfferCard - "Price reduced" (dynamic pricing, owner decision 2026-12-06).
 *
 * The server says whether the bag's price is below the one its day started at
 * (`priceReduced` on every card it sends); the card shows the label only for
 * `true`. False, or absent (a page cached before the field existed), shows
 * nothing. The card keeps its two prices: the label is never a third price.
 *
 * The label is a badge in the photo's top-start stack, under "items left",
 * pinned with `insetInlineStart`, so Arabic puts it top right with no special
 * case (DESIGN.md §13.4 RTL). The whole card is one labelled button, so the
 * label is also a clause of the card's spoken label.
 *
 * Expected text is read from the locale files at test time, not copied here.
 */

import { render } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

import type { OfferCardProps } from '../OfferCard.types';
import type { ReactTestInstance } from 'react-test-renderer';

type Bundle = typeof en;

const BUNDLES: ReadonlyArray<readonly [string, Bundle]> = [
  ['en', en],
  ['fr', fr as unknown as Bundle],
  ['ar', ar as unknown as Bundle],
];

const baseOffer = {
  id: 'o1',
  title: 'Surprise Bag',
  image: undefined,
  pricing: { originalPrice: 30, discountedPrice: 10, discountPercentage: 67, currency: 'TND' },
  availableQuantity: 3,
  availableUntil: '2099-01-01T18:00:00.000Z',
  availableFrom: '2026-01-01T08:00:00.000Z',
  establishment: { name: 'Boulangerie du Lac' },
  status: 'active',
};

const renderCard = (offer: Record<string, unknown>) =>
  render(
    <ThemeProvider>
      <OfferCard offer={offer as unknown as OfferCardProps['offer']} showEstablishment={false} />
    </ThemeProvider>,
  );

const LABEL_ID = 'offer-card-price-reduced';

const spokenLabel = (view: ReturnType<typeof renderCard>): string => {
  const label: unknown = view.getByTestId('offer-card').props['accessibilityLabel'];
  if (typeof label !== 'string') throw new Error('the card has no accessibility label');
  return label;
};

/** Every style an element and its ancestors set, flattened, nearest first. */
const ancestorStyles = (node: ReactTestInstance): Record<string, unknown>[] => {
  const styles: Record<string, unknown>[] = [];
  let current: ReactTestInstance | null = node;
  while (current !== null) {
    const flat: unknown = StyleSheet.flatten(current.props['style']);
    if (flat !== null && typeof flat === 'object') styles.push(flat as Record<string, unknown>);
    current = current.parent;
  }
  return styles;
};

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe.each(BUNDLES)('OfferCard "Price reduced" in %s', (locale, t) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('shows the label, in the language, when the price is reduced', () => {
    const view = renderCard({ ...baseOffer, priceReduced: true });

    expect(view.getByTestId(LABEL_ID)).toBeTruthy();
    expect(view.getByText(t.offers.priceReduced)).toBeTruthy();
  });

  it('shows no label when the price is not reduced', () => {
    const view = renderCard({ ...baseOffer, priceReduced: false });

    expect(view.queryByTestId(LABEL_ID)).toBeNull();
    expect(view.queryByText(t.offers.priceReduced)).toBeNull();
  });

  it('shows no label when the server sent no field', () => {
    const view = renderCard(baseOffer);

    expect(view.queryByTestId(LABEL_ID)).toBeNull();
    expect(view.queryByText(t.offers.priceReduced)).toBeNull();
  });

  it('says it in the spoken label only when reduced', () => {
    expect(spokenLabel(renderCard({ ...baseOffer, priceReduced: true }))).toContain(
      t.offers.a11yOfferCardPriceReduced,
    );
    expect(spokenLabel(renderCard({ ...baseOffer, priceReduced: false }))).not.toContain(
      t.offers.a11yOfferCardPriceReduced,
    );
    expect(spokenLabel(renderCard(baseOffer))).not.toContain(t.offers.a11yOfferCardPriceReduced);
  });
});

describe('OfferCard "Price reduced" layout', () => {
  it('keeps the two prices: the struck original and the current one, no third', () => {
    const view = renderCard({ ...baseOffer, priceReduced: true });

    expect(view.getByText('30.00 TND')).toBeTruthy();
    expect(view.getByText('10.00 TND')).toBeTruthy();
    expect(view.queryAllByText(/\d+\.\d{2} TND/u)).toHaveLength(2);
  });

  it('sits in the photo, pinned to the start edge, never left or right', () => {
    const view = renderCard({ ...baseOffer, priceReduced: true });
    const styles = ancestorStyles(view.getByTestId(LABEL_ID));

    expect(styles.some(style => style['insetInlineStart'] !== undefined)).toBe(true);
    for (const style of styles) {
      expect(style).not.toHaveProperty('left');
      expect(style).not.toHaveProperty('right');
    }
  });
});
