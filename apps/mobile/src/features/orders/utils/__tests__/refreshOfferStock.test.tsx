/**
 * After an order moves stock, every card showing bags left asks the API again.
 * Driven through the real hooks of each screen, so a list whose key moves away
 * from these roots fails here rather than showing old stock in the app - which
 * is what `['nearby-offers']` and `['featured-offers']` did: no query had those
 * keys, so Search and Favorites kept the stock from before the order.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { favoriteKeys } from '@/features/favorites/hooks/favoriteKeys';
import { useFavoritesInfinite } from '@/features/favorites/hooks/useFavoritesInfinite';
import { favoritesService } from '@/features/favorites/services';
import { offerDetailQueryKey } from '@/features/offers/hooks/offerQueryRoots';
import { useNearbyOffers } from '@/features/offers/hooks/useNearbyOffers';
import { useOffer, usePickupTodayOffers } from '@/features/offers/hooks/useOffers';
import { nearbyOffersService } from '@/features/offers/services/nearbyOffersService';
import { offersService } from '@/features/offers/services/offersService';
import { makeOffer } from '@/test-utils/fixtures/offer';

import { refreshOfferStock } from '../refreshOfferStock';

jest.mock('@/features/offers/services/offersService', () => ({
  offersService: { getPickupTodayOffers: jest.fn(), getOfferById: jest.fn() },
}));
jest.mock('@/features/offers/services/nearbyOffersService', () => ({
  nearbyOffersService: { searchOffers: jest.fn() },
}));
jest.mock('@/features/favorites/services', () => ({
  favoritesService: { getFavorites: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useFocusEffect: jest.fn(),
}));
jest.mock('react-redux', () => {
  const state = { auth: { isAuthenticated: true } };
  const useSelector = (selector: (s: unknown) => unknown) => selector(state);
  const useDispatch = () => jest.fn();
  useSelector.withTypes = () => useSelector;
  useDispatch.withTypes = () => useDispatch;
  return { useSelector, useDispatch };
});
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const searchOffers = jest.mocked(nearbyOffersService.searchOffers);
const pickupToday = jest.mocked(offersService.getPickupTodayOffers);
const offerById = jest.mocked(offersService.getOfferById);
const favorites = jest.mocked(favoritesService.getFavorites);

const NEARBY = { latitude: 36.8, longitude: 10.18, radius: 5 } as never;

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  // Search's list, a Home section, offer details and the favorites list.
  renderHook(
    () => {
      useNearbyOffers(NEARBY);
      usePickupTodayOffers();
      useOffer('offer-1');
      useFavoritesInfinite();
    },
    { wrapper },
  );
  return client;
}

beforeEach(() => {
  searchOffers.mockReset().mockResolvedValue([]);
  pickupToday.mockReset().mockResolvedValue([]);
  offerById.mockReset().mockResolvedValue(makeOffer());
  favorites.mockReset().mockResolvedValue({ favorites: [], page: 1, totalPages: 1 } as never);
});

it("asks again for Search's list, Home's sections, offer details and Favorites", async () => {
  const client = setup();
  await waitFor(() => {
    for (const fetch of [searchOffers, pickupToday, offerById, favorites]) {
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  act(() => refreshOfferStock(client));

  await waitFor(() => {
    for (const fetch of [searchOffers, pickupToday, offerById, favorites]) {
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
});

it('leaves the favorite ids alone: an order does not change what is a favorite', async () => {
  const client = setup();
  client.setQueryData(favoriteKeys.ids(), ['offer-1']);

  act(() => refreshOfferStock(client));

  expect(client.getQueryState(favoriteKeys.ids())?.isInvalidated).toBe(false);
});

it('keeps an offer fetch already running instead of cancelling it and asking again', async () => {
  const client = setup();
  await waitFor(() => expect(offerById).toHaveBeenCalledTimes(1));

  // The order flows refresh the ordered offer first, then call this.
  let answer: (offer: ReturnType<typeof makeOffer>) => void = () => undefined;
  offerById.mockImplementation(
    () =>
      new Promise(resolve => {
        answer = resolve;
      }),
  );
  act(() => {
    void client.invalidateQueries({ queryKey: offerDetailQueryKey('offer-1') });
  });
  act(() => refreshOfferStock(client));
  await act(async () => answer(makeOffer()));

  expect(offerById).toHaveBeenCalledTimes(2);
});
