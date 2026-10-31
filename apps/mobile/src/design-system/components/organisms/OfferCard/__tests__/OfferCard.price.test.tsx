/**
 * OfferCard prices print as OfferDetails and the "saved offer is back" push
 * print them ("7.50 TND"), from the shared `OFFER_PRICE_CASES` strings the
 * backend push spec checks too. The card used to print "TND7.50" on its own.
 */

import { Currency, OFFER_PRICE_CASES } from '@foodwaste/shared';
import { render } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '../../../../providers';
import { OfferCard } from '../OfferCard';

const offerAt = (discountedPrice: number, currency: string) =>
  ({
    id: 'o1',
    title: 'Surprise Bag',
    image: undefined,
    pricing: {
      originalPrice: 1000,
      discountedPrice,
      discountPercentage: 50,
      currency: currency as Currency,
    },
    availableQuantity: 3,
    availableUntil: '2099-01-01T18:00:00.000Z',
    status: 'active',
  }) as never;

describe('OfferCard prices', () => {
  it.each(OFFER_PRICE_CASES)(
    '$amount $currency prints as the push does: $printed',
    ({ amount, currency, printed }) => {
      const view = render(
        <ThemeProvider>
          <OfferCard offer={offerAt(amount, currency)} showEstablishment={false} />
        </ThemeProvider>,
      );

      expect(view.getByText(printed)).toBeTruthy();
      // The struck original price, printed the same way.
      expect(view.getByText(`1000.00 ${currency}`)).toBeTruthy();
    },
  );
});
