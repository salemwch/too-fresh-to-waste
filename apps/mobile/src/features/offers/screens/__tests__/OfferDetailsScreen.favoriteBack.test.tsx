/**
 * OfferDetails reached from a "saved offer is back" push, and its prices.
 *
 * "It went fast" shows only when the push opened the screen (`from:
 * 'favorite_back'`) and the offer ran out of bags while open (never for an
 * ended, paused, withdrawn or not-yet-open one); its "still saved" line only
 * while the heart says saved. The alerts row mounts only while saved (its own
 * behaviour is in OfferAlertsRow.test). Prices are checked against the shared
 * `OFFER_PRICE_CASES` strings the backend push spec checks too.
 */
import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '../../../../design-system/providers';
import en from '../../../../i18n/locales/en.json';
import { makeOffer } from '../../../../test-utils/fixtures/offer';
import { Currency, OFFER_PRICE_CASES } from '@foodwaste/shared';

import { OfferStatus } from '../../types/offer.types';
import { OfferDetailsScreen } from '../OfferDetailsScreen';

import type { Offer } from '../../types/offer.types';

const mockOfferState: {
  data: Offer | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: jest.Mock;
} = { data: undefined, isLoading: false, error: null, refetch: jest.fn() };
const mockFavorite = { isFavorite: false };

jest.mock('../../hooks/useOffers', () => ({
  useOffer: () => mockOfferState,
}));
// "Follow shop" has its own suite (OfferDetailsScreen.followShop.test.tsx).
jest.mock('@/features/favorites/components/FollowShopButton', () => ({
  FollowShopButton: () => null,
}));
jest.mock('@/features/favorites/hooks', () => ({
  useFavoriteToggle: () => ({ toggle: jest.fn(), isLoading: false, ...mockFavorite }),
}));
jest.mock('../../components/OfferAlertsRow', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    OfferAlertsRow: ({ offerId }: { offerId: string }) => <Text>{`alerts:${offerId}`}</Text>,
  };
});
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
      originalPrice: 25,
      discountedPrice: 9.9,
      discountPercentage: 60,
      currency: Currency.TND,
    },
    ...overrides,
  });
const SOLD_OUT_STOCK = { availableQuantity: 0, isSoldOut: true } as const;
const soldOut = (): Offer => offer(SOLD_OUT_STOCK);

const renderWith = (params: Params) =>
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

const FROM_PUSH: Params = { offerId: OFFER_ID, from: 'favorite_back' };

beforeEach(() => {
  mockOfferState.data = offer();
  mockOfferState.isLoading = false;
  mockOfferState.error = null;
  mockFavorite.isFavorite = false;
});

describe('OfferDetails - "It went fast"', () => {
  it('shows on a sold-out offer opened from the push, with the saved line while saved', () => {
    mockOfferState.data = soldOut();
    mockFavorite.isFavorite = true;

    renderWith(FROM_PUSH);

    expect(screen.getByText(en.favoriteBack.wentFast.title)).toBeTruthy();
    expect(screen.getByText(en.favoriteBack.wentFast.body)).toBeTruthy();
    expect(screen.getByText(en.favoriteBack.wentFast.stillSaved)).toBeTruthy();
  });

  it('drops the saved line once the offer is no longer saved', () => {
    mockOfferState.data = soldOut();

    renderWith(FROM_PUSH);

    expect(screen.getByText(en.favoriteBack.wentFast.title)).toBeTruthy();
    expect(screen.queryByText(en.favoriteBack.wentFast.stillSaved)).toBeNull();
  });

  it('is not shown when the push opened an offer that still has bags', () => {
    mockFavorite.isFavorite = true;

    renderWith(FROM_PUSH);

    expect(screen.queryByTestId('went-fast-notice')).toBeNull();
  });

  it.each([
    ['sold out by status', { availableQuantity: 0, status: OfferStatus.SOLD_OUT }],
    ['no bag count left, not yet flagged', { availableQuantity: 0 }],
  ] as const)('shows when the bags ran out: %s', (_case, overrides) => {
    mockOfferState.data = offer(overrides as Partial<Offer>);

    renderWith(FROM_PUSH);

    expect(screen.getByTestId('went-fast-notice')).toBeTruthy();
  });

  // Each shows the sold out footer, but nobody was quicker: the offer ended,
  // was paused or withdrawn, or is not open yet.
  it.each([
    ['ended (past its window)', { availableFrom: at(-300), availableUntil: at(-10) }],
    ['ended with no bags left', { ...SOLD_OUT_STOCK, availableUntil: at(-10), isExpired: true }],
    ['flagged expired', { isExpired: true }],
    ['expired by status', { status: OfferStatus.EXPIRED }],
    ['paused by the shop', { isActive: false }],
    ['paused with no bags left', { ...SOLD_OUT_STOCK, isActive: false }],
    ['suspended', { status: OfferStatus.SUSPENDED }],
    ['cancelled', { status: OfferStatus.CANCELLED }],
    ['a draft', { status: OfferStatus.DRAFT }],
    ['not open yet, no bags left', { ...SOLD_OUT_STOCK, availableFrom: at(60) }],
  ] as const)('is not shown on an offer %s', (_case, overrides) => {
    mockOfferState.data = offer(overrides as Partial<Offer>);
    mockFavorite.isFavorite = true;

    renderWith(FROM_PUSH);

    expect(screen.queryByTestId('went-fast-notice')).toBeNull();
    expect(screen.getByText(en.offers.soldOut)).toBeTruthy();
  });

  it('is not shown before it opens (opens-at is not sold out)', () => {
    mockOfferState.data = offer({ availableFrom: at(60) });

    renderWith(FROM_PUSH);

    expect(screen.queryByTestId('went-fast-notice')).toBeNull();
  });

  it('is not shown on a sold-out offer reached any other way', () => {
    mockOfferState.data = soldOut();
    mockFavorite.isFavorite = true;

    renderWith({ offerId: OFFER_ID });

    expect(screen.queryByTestId('went-fast-notice')).toBeNull();
    // The footer still says it is sold out.
    expect(screen.getByText(en.offers.soldOut)).toBeTruthy();
  });

  it('a missing offer keeps the existing not-found state, without the notice', () => {
    mockOfferState.data = undefined;
    mockOfferState.error = Object.assign(new Error('gone'), { httpStatus: 404 });

    renderWith(FROM_PUSH);

    expect(screen.queryByTestId('went-fast-notice')).toBeNull();
    expect(screen.getByTestId('offer-details-gone')).toBeTruthy();
  });
});

describe('OfferDetails - the alerts row mounts only while saved', () => {
  it('is mounted for a saved offer', () => {
    mockFavorite.isFavorite = true;

    renderWith({ offerId: OFFER_ID });

    expect(screen.getByText(`alerts:${OFFER_ID}`)).toBeTruthy();
  });

  it('is not mounted for an offer that is not saved', () => {
    renderWith({ offerId: OFFER_ID });

    expect(screen.queryByText(`alerts:${OFFER_ID}`)).toBeNull();
  });
});

describe('OfferDetails - prices as the push prints them', () => {
  // The shared table the backend push spec iterates too, with each string
  // written out: reverting the screen to its own formatting fails here.
  it.each(OFFER_PRICE_CASES)(
    '$amount $currency prints as the push does: $printed',
    ({ amount, currency, printed }) => {
      mockOfferState.data = offer({
        pricing: {
          originalPrice: 1000,
          discountedPrice: amount,
          discountPercentage: 50,
          currency: currency as Currency,
        },
        availableQuantity: 3,
      });

      renderWith({ offerId: OFFER_ID });

      expect(screen.getByText(printed)).toBeTruthy();
      expect(screen.getByText(`1000.00 ${currency}`)).toBeTruthy();
      expect(screen.getByText(`${en.offers.reserve} · ${printed}`)).toBeTruthy();
    },
  );

  it('the total for two bags prints the sum: 24.50 TND', () => {
    mockOfferState.data = offer({
      pricing: {
        originalPrice: 25,
        discountedPrice: 12.25,
        discountPercentage: 51,
        currency: Currency.TND,
      },
    });

    renderWith({ offerId: OFFER_ID });
    fireEvent.press(screen.getByLabelText(en.offers.a11yIncreaseQuantity));

    expect(screen.getByText(`${en.offers.reserve} · 24.50 TND`)).toBeTruthy();
  });
});
