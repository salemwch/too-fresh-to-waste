/**
 * "Follow shop" on the offer screen, beside the heart (owner decision
 * 2026-12-07): it follows the OFFER'S SHOP (`offer.establishmentId`), as an
 * establishment, never the offer. Following is what brings that shop's "Price
 * reduced" notice.
 *
 * Real: the screen, FollowShopButton, useFollowShop, favoritesService. Fake:
 * the favourites routes. Mocked: the offer read, the heart's hook (its own
 * suites), the queue, network flag, consent signal, toasts and the screen's
 * other children. Offline, signed out and the consent rules are
 * useFollowShop.test's.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import Toast from 'react-native-toast-message';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { makeOffer } from '@/test-utils/fixtures/offer';
import {
  failNextToggle,
  fakeFavoritesServer,
  holdNextToggle,
  resetFavoritesServer,
} from '@/test-utils/fakeFavoritesApi';
import { FavoriteType } from '@foodwaste/shared';

import { OfferStatus, type Offer } from '../../types/offer.types';

const mockOfferState: { data: Offer | undefined; isLoading: boolean; error: Error | null } = {
  data: undefined,
  isLoading: false,
  error: null,
};
jest.mock('../../hooks/useOffers', () => ({
  useOffer: () => ({ ...mockOfferState, refetch: jest.fn() }),
}));
const mockToggleHeart = jest.fn();
jest.mock('@/features/favorites/hooks', () => ({
  useFavoriteToggle: () => ({ toggle: mockToggleHeart, isLoading: false, isFavorite: false }),
}));
jest.mock('../../components/OfferAlertsRow', () => ({ OfferAlertsRow: () => null }));
jest.mock('../../components/ReviewSummarySection', () => ({ ReviewSummarySection: () => null }));
jest.mock('@/utils/analytics', () => ({ analytics: { trackOfferViewed: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({
      location: { coordinates: null },
      auth: { isAuthenticated: true, sessionExpiresAt: null, isRecoveringSession: false },
    }),
}));
jest.mock(
  '@/services/apiClient',
  () =>
    jest.requireActual<typeof import('@/test-utils/fakeFavoritesApi')>(
      '@/test-utils/fakeFavoritesApi',
    ).apiClientModule,
);
jest.mock('@/services/OfflineWriteQueue', () => ({
  offlineWriteQueue: {
    enqueue: jest.fn(() => 'queued'),
    mustQueue: () => false,
    flush: jest.fn(() => Promise.resolve()),
    pending: () => [],
  },
}));
jest.mock('@/utils/offlineManager', () => ({ offlineManager: { isOffline: () => false } }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/features/notifications/services/favoriteBackPrompt', () => ({
  favoriteBackPrompt: { request: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual<Record<string, unknown>>('@react-navigation/native'),
  useNavigation: () => ({ dispatch: jest.fn() }),
}));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));

import { OfferDetailsScreen } from '../OfferDetailsScreen';

const OFFER_ID = '0123456789abcdef01234567';
const SHOP = '650000000000000000000abc';
const copy = en.favorites.followShop;

const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

const offer = (establishmentId: Offer['establishmentId']): Offer =>
  makeOffer({
    _id: OFFER_ID,
    status: OfferStatus.ACTIVE,
    isActive: true,
    availableQuantity: 3,
    availableFrom: at(-60),
    availableUntil: at(240),
    establishmentId,
  });

const withShop = (): Offer =>
  offer({
    ...(makeOffer().establishmentId as Exclude<Offer['establishmentId'], string>),
    _id: SHOP,
    name: 'Boulangerie Messadine',
  });

const navigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  dispatch: jest.fn(),
  setOptions: jest.fn(),
  addListener: jest.fn(() => jest.fn()),
} as unknown as React.ComponentProps<typeof OfferDetailsScreen>['navigation'];

let client: QueryClient;

function renderScreen() {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <OfferDetailsScreen
          navigation={navigation}
          route={{
            key: 'OfferDetails-1', // gitleaks:allow - a React Navigation route key, not a credential
            name: 'OfferDetails',
            params: { offerId: OFFER_ID },
          }}
        />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

const followButton = () => screen.getByTestId('offer-details-follow-shop');

beforeEach(() => {
  jest.clearAllMocks();
  resetFavoritesServer();
  mockOfferState.data = withShop();
});

afterEach(() => {
  client.clear();
});

describe('OfferDetails - Follow shop', () => {
  it("sits beside the heart and reads whether the offer's shop is followed", async () => {
    resetFavoritesServer([`establishment:${SHOP}`]);
    renderScreen();

    expect(await screen.findByText(copy.following)).toBeTruthy();
    expect(screen.getByLabelText(en.offers.addToFavorites)).toBeTruthy();
    expect(fakeFavoritesServer.checks).toEqual([`establishment:${SHOP}`]);
  });

  it('follows the offer\'s shop, not the offer, showing "Following" before the server answers', async () => {
    renderScreen();
    await waitFor(() => expect(fakeFavoritesServer.checks).toHaveLength(1));
    const release = holdNextToggle();

    fireEvent.press(followButton());

    expect(await screen.findByText(copy.following)).toBeTruthy();
    await waitFor(() =>
      expect(fakeFavoritesServer.toggles).toEqual([
        { type: FavoriteType.ESTABLISHMENT, itemId: SHOP },
      ]),
    );
    release();
    await waitFor(() => expect(fakeFavoritesServer.held.has(`establishment:${SHOP}`)).toBe(true));
    // The heart is a separate control: following the shop leaves it alone.
    expect(mockToggleHeart).not.toHaveBeenCalled();
  });

  it('unfollows a followed shop', async () => {
    resetFavoritesServer([`establishment:${SHOP}`]);
    renderScreen();
    await screen.findByText(copy.following);

    fireEvent.press(followButton());

    expect(await screen.findByText(copy.follow)).toBeTruthy();
    await waitFor(() => expect(fakeFavoritesServer.held.size).toBe(0));
    expect(fakeFavoritesServer.toggles).toEqual([
      { type: FavoriteType.ESTABLISHMENT, itemId: SHOP },
    ]);
  });

  it('goes back to "Follow shop" with a translated toast when the follow fails', async () => {
    renderScreen();
    await waitFor(() => expect(fakeFavoritesServer.checks).toHaveLength(1));
    failNextToggle(500);

    await act(async () => {
      fireEvent.press(followButton());
    });

    await waitFor(() =>
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'error', text1: copy.failed, autoHide: false }),
      ),
    );
    expect(screen.getByText(copy.follow)).toBeTruthy();
  });

  it('follows the shop by its id when the offer carries the id alone', async () => {
    mockOfferState.data = offer(SHOP);
    renderScreen();
    await waitFor(() => expect(fakeFavoritesServer.checks).toEqual([`establishment:${SHOP}`]));

    fireEvent.press(followButton());

    await waitFor(() =>
      expect(fakeFavoritesServer.toggles).toEqual([
        { type: FavoriteType.ESTABLISHMENT, itemId: SHOP },
      ]),
    );
  });
});
