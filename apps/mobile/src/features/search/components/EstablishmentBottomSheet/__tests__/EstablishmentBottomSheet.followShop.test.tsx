/**
 * "Follow shop" on the map's shop sheet (owner decision 2026-12-07): following
 * is what brings the shop's "Price reduced" notice, so the sheet's button must
 * follow THIS shop (`item._id`) as an establishment.
 *
 * Real: the sheet, FollowShopButton, useFollowShop, favoritesService. Fake: the
 * favourites routes. Mocked: the offer card (it drags in react-redux, see the
 * empty-state suite), the queue, network flag, consent signal, navigation,
 * toasts. Offline, signed out and the consent rules are useFollowShop.test's.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import Toast from 'react-native-toast-message';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import {
  failNextToggle,
  fakeFavoritesServer,
  holdNextToggle,
  resetFavoritesServer,
} from '@/test-utils/fakeFavoritesApi';
import { FavoriteType } from '@foodwaste/shared';

import type { MapEstablishment, ProximitySearchResult } from '@/features/offers/hooks';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('@/features/favorites', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FavoriteOfferCard: ({ testID }: { testID?: string }) =>
      mockReact.createElement(mockRN.View, { testID }),
    FollowShopButton: jest.requireActual<
      typeof import('@/features/favorites/components/FollowShopButton')
    >('@/features/favorites/components/FollowShopButton').FollowShopButton,
  };
});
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
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ dispatch: jest.fn() }) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn(), hide: jest.fn() }));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({ auth: { isAuthenticated: true, sessionExpiresAt: null, isRecoveringSession: false } }),
}));

import { EstablishmentBottomSheet } from '../EstablishmentBottomSheet';

const SHOP = '650000000000000000000abc';
const copy = en.favorites.followShop;

const selected = {
  distance: 1.2,
  item: {
    _id: SHOP,
    name: 'Boulangerie Messadine',
    type: 'bakery',
    averageRating: 4.9,
    totalReviews: 12,
    activeOfferCount: 0,
    offers: [],
  },
} as unknown as ProximitySearchResult<MapEstablishment>;

let client: QueryClient;

function renderSheet(establishment: ProximitySearchResult<MapEstablishment> | null = selected) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>
        <EstablishmentBottomSheet
          visible={establishment !== null}
          establishment={establishment}
          onClose={jest.fn()}
          onOfferPress={jest.fn()}
        />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

const followButton = () => screen.getByTestId('est-sheet-follow-shop');

beforeEach(() => {
  jest.clearAllMocks();
  resetFavoritesServer();
});

afterEach(() => {
  client.clear();
});

describe("the map's shop sheet - Follow shop", () => {
  it('reads whether this shop is followed, and says so', async () => {
    resetFavoritesServer([`establishment:${SHOP}`]);
    renderSheet();

    expect(await screen.findByText(copy.following)).toBeTruthy();
    expect(fakeFavoritesServer.checks).toEqual([`establishment:${SHOP}`]);
  });

  it('follows this shop as an establishment, showing "Following" before the server answers', async () => {
    renderSheet();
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
    expect(screen.getByText(copy.following)).toBeTruthy();
  });

  it('unfollows a followed shop', async () => {
    resetFavoritesServer([`establishment:${SHOP}`]);
    renderSheet();
    await screen.findByText(copy.following);

    fireEvent.press(followButton());

    expect(await screen.findByText(copy.follow)).toBeTruthy();
    await waitFor(() => expect(fakeFavoritesServer.held.size).toBe(0));
    expect(fakeFavoritesServer.toggles).toEqual([
      { type: FavoriteType.ESTABLISHMENT, itemId: SHOP },
    ]);
  });

  it('goes back to "Follow shop" with a translated toast when the follow fails', async () => {
    renderSheet();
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
    expect(screen.queryByText(copy.following)).toBeNull();
  });

  it('is not drawn, and reads nothing, while no shop is selected', async () => {
    renderSheet(null);
    await act(async () => undefined);

    expect(screen.queryByTestId('est-sheet-follow-shop')).toBeNull();
    expect(fakeFavoritesServer.checks).toEqual([]);
  });
});
