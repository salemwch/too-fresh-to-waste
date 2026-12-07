/**
 * OfferDetails shows the card's "Price reduced" label (DESIGN.md 13.4) when the
 * server says so (`priceReduced` on GET /offers/:id, the cards' own rule), and
 * nothing when it says no or an older server sends no flag. The screen never
 * works it out from the prices itself.
 */
import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '../../../../design-system/providers';
import en from '../../../../i18n/locales/en.json';
import { makeOffer } from '../../../../test-utils/fixtures/offer';
import { Currency } from '@foodwaste/shared';

import { OfferStatus } from '../../types/offer.types';
import { OfferDetailsScreen } from '../OfferDetailsScreen';

import type { Offer } from '../../types/offer.types';

const mockOfferState: {
  data: Offer | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: jest.Mock;
} = { data: undefined, isLoading: false, error: null, refetch: jest.fn() };

jest.mock('../../hooks/useOffers', () => ({
  useOffer: () => mockOfferState,
}));
// "Follow shop" has its own suite (OfferDetailsScreen.followShop.test.tsx).
jest.mock('@/features/favorites/components/FollowShopButton', () => ({
  FollowShopButton: () => null,
}));
jest.mock('@/features/favorites/hooks', () => ({
  useFavoriteToggle: () => ({ toggle: jest.fn(), isLoading: false, isFavorite: false }),
}));
jest.mock('../../components/OfferAlertsRow', () => ({ OfferAlertsRow: () => null }));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({ location: { coordinates: null } }),
}));
jest.mock('../../components/ReviewSummarySection', () => ({ ReviewSummarySection: () => null }));
jest.mock('@/utils/analytics', () => ({ analytics: { trackOfferViewed: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const OFFER_ID = '0123456789abcdef01234567';
const navigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  dispatch: jest.fn(),
  setOptions: jest.fn(),
} as unknown as React.ComponentProps<typeof OfferDetailsScreen>['navigation'];
type Params = React.ComponentProps<typeof OfferDetailsScreen>['route']['params'];

const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

/** A bag on sale lowered from 8.000 to 5.600 of 20.000. */
const offer = (overrides: Partial<Offer> = {}): Offer =>
  makeOffer({
    _id: OFFER_ID,
    status: OfferStatus.ACTIVE,
    isActive: true,
    isExpired: false,
    isSoldOut: false,
    availableQuantity: 3,
    availableFrom: at(-60),
    availableUntil: at(240),
    pricing: {
      originalPrice: 20,
      discountedPrice: 5.6,
      discountPercentage: 72,
      currency: Currency.TND,
    },
    ...overrides,
  });

const renderWith = (params: Params = { offerId: OFFER_ID }) =>
  render(
    <ThemeProvider>
      <OfferDetailsScreen
        navigation={navigation}
        route={{
          key: 'OfferDetails-1', // gitleaks:allow - a React Navigation route key, not a credential
          name: 'OfferDetails',
          params,
        }}
      />
    </ThemeProvider>,
  );

beforeEach(() => {
  mockOfferState.data = offer();
  mockOfferState.isLoading = false;
  mockOfferState.error = null;
});

describe('OfferDetails - "Price reduced"', () => {
  it('shows the label beside the price when the server says the price is reduced', () => {
    mockOfferState.data = offer({ priceReduced: true });

    renderWith();

    expect(screen.getByTestId('offer-price-reduced')).toBeTruthy();
    expect(screen.getByText(en.offers.priceReduced)).toBeTruthy();
  });

  it('shows it on the screen the "Price reduced" push opens', () => {
    mockOfferState.data = offer({ priceReduced: true });

    renderWith({ offerId: OFFER_ID, from: 'price_reduced' });

    expect(screen.getByText(en.offers.priceReduced)).toBeTruthy();
  });

  it.each([
    ['the server says it is not reduced', { priceReduced: false }],
    // An older server sends no flag: the screen does not guess from the prices.
    ['the server sends no flag', {}],
  ] as const)('is not shown when %s', (_case, overrides) => {
    mockOfferState.data = offer(overrides);

    renderWith();

    expect(screen.queryByTestId('offer-price-reduced')).toBeNull();
    expect(screen.queryByText(en.offers.priceReduced)).toBeNull();
  });

  it('keeps the price and the saving beside the label', () => {
    mockOfferState.data = offer({ priceReduced: true });

    renderWith();

    expect(screen.getByText(en.offers.priceReduced)).toBeTruthy();
    expect(screen.getByText(en.offers.savePercent.replace('{{percent}}', '72'))).toBeTruthy();
  });

  it('is not shown while the offer is still loading', () => {
    mockOfferState.data = undefined;
    mockOfferState.isLoading = true;

    renderWith();

    expect(screen.queryByTestId('offer-price-reduced')).toBeNull();
  });
});
