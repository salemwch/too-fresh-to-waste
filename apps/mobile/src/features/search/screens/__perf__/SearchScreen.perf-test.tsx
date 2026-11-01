/**
 * Search list render baselines (Reassure, `pnpm --filter @foodwaste/mobile
 * test:perf`). The gate is the render count: see
 * docs/decisions/0004-reassure-render-baselines.md.
 *
 * The busiest list in the app: a FlashList of establishment rows, each a
 * horizontal carousel of offer cards. The screen, the real FlashList (given a
 * layout by its own Jest setup), the rows and the cards are real; what feeds
 * them (queries, location, the map camera, place search) is a fixed stub, so
 * the count depends on the rendering code only.
 *
 * OfferCard is probed (jest.perf.setup.js), so a row or card that re-renders
 * when the screen re-renders for something else raises the count. Proven
 * 2026-11-01: grouping the offers without `useMemo` hands FlashList a new
 * `data` array each render, every visible card renders again, 8 -> 10.
 * FlashList 1.x re-renders a visible cell only when its item or `extraData`
 * changes, not when `renderItem` does, so an unstable row handler is not
 * visible here (the Home carousel test covers that shape for FlatList).
 */

import { act, fireEvent, screen } from '@testing-library/react-native';

import { measureProbedRenders } from '@/test-utils/perf/measure';
import { makeOfferListItem } from '@/test-utils/perf/offers';

import { SearchScreen } from '../SearchScreen';

import type { NearbyOffer, ProximitySearchResult } from '@/features/offers/hooks';
import type { SearchScreenNavigationProp } from '@/navigation/types';

const ESTABLISHMENT_COUNT = 8;
const OFFERS_PER_ESTABLISHMENT = 3;

const nearbyOffer = (establishment: number, slot: number): ProximitySearchResult<NearbyOffer> => {
  const card = makeOfferListItem(establishment * OFFERS_PER_ESTABLISHMENT + slot);
  return {
    item: {
      _id: card.id,
      title: card.title,
      establishmentId: `establishment-${establishment}`,
      establishmentName: `Boulangerie ${establishment}`,
      establishmentLogo: null,
      pricing: card.pricing,
      availableFrom: card.availableFrom,
      availableUntil: card.availableUntil,
      availableQuantity: card.availableQuantity,
      categories: [],
      images: card.image === undefined ? [] : [card.image],
    },
    distance: { value: 1200 + establishment * 100, unit: 'meters', formatted: '1.2 km' },
    geoData: {
      coordinates: { latitude: 35.8256, longitude: 10.6084 },
      address: { city: 'Sousse' },
    },
  };
};

/*
 * The stubbed nearby-offers query, as a tiny store the scenario can move: a
 * background refetch starts and ends with the same data, which is what React
 * Query's structural sharing hands back when nothing changed.
 */
const mockNearbyOffers = {
  state: {
    data: Array.from({ length: ESTABLISHMENT_COUNT }, (_, establishment) =>
      Array.from({ length: OFFERS_PER_ESTABLISHMENT }, (__, slot) =>
        nearbyOffer(establishment, slot),
      ),
    ).flat(),
    isLoading: false,
    isRefetching: false,
    refetch: async (): Promise<void> => undefined,
  },
  listeners: new Set<() => void>(),
  setRefetching(isRefetching: boolean): void {
    this.state = { ...this.state, isRefetching };
    this.listeners.forEach(listener => listener());
  },
};

jest.mock('@/features/offers/hooks', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  const subscribe = (listener: () => void) => {
    mockNearbyOffers.listeners.add(listener);
    return () => mockNearbyOffers.listeners.delete(listener);
  };
  const mapEstablishments = { data: [] };
  const locationSearch = { data: undefined, isLoading: false };
  return {
    useNearbyOffers: () => useSyncExternalStore(subscribe, () => mockNearbyOffers.state),
    useMapEstablishments: () => mapEstablishments,
    useLocationSearch: () => locationSearch,
  };
});
jest.mock('@/features/offers/hooks/useOffers', () => {
  const prefetch = (): void => undefined;
  return { usePrefetchOffer: () => prefetch };
});
jest.mock('@/hooks/useLocation', () => {
  const location = {
    coordinates: { latitude: 35.8256, longitude: 10.6084 },
    preferredRadiusKm: 15,
    setRadius: (): void => undefined,
    requestLocation: async () => ({ success: false }),
    setManualLocationValue: (): void => undefined,
    isLoading: false,
    hasLocation: true,
  };
  return { useLocation: () => location };
});
jest.mock('@/hooks/redux', () => {
  const dispatch = (): void => undefined;
  return { useAppDispatch: () => dispatch, useAppSelector: jest.fn() };
});
jest.mock('@/store/slices/locationSlice', () => ({ reverseGeocodeAsync: jest.fn() }));
jest.mock('../../hooks/useSearchPlaceSelection', () => {
  const noop = (): void => undefined;
  const selection = {
    searchQuery: '',
    showPlaceResults: false,
    selectedPlace: null,
    googleResults: [],
    appResults: [],
    isSearching: false,
    debouncedQuery: '',
    handleSearchChange: noop,
    handleClearSearch: noop,
    handleSearchFocus: noop,
    handleSearchBlur: noop,
    handleGooglePlacePress: noop,
    handleAppEstablishmentSelect: noop,
    closePlaceSheet: noop,
  };
  return { useSearchPlaceSelection: () => selection };
});
jest.mock('../../hooks/useSearchMapCamera', () => {
  const noop = (): void => undefined;
  const camera = {
    mapRef: { current: null },
    isReady: true,
    error: null,
    setError: noop,
    animateTo: noop,
    handleMapReady: noop,
  };
  return { useSearchMapCamera: () => camera };
});
jest.mock('@/navigation/hooks/useFloatingTabBarInset', () => ({
  useFloatingTabBarInset: () => 0,
}));
jest.mock('react-native-safe-area-context', () => {
  const insets = { top: 24, bottom: 0, left: 0, right: 0 };
  return { useSafeAreaInsets: () => insets };
});
// Ships untranspiled ESM; only the closed location modal imports it.
jest.mock('@miblanchard/react-native-slider', () => ({
  Slider: jest.requireActual<typeof import('react-native')>('react-native').View,
}));
jest.mock('react-native-maps', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: View, Circle: View, Marker: View, PROVIDER_GOOGLE: 'google' };
});

const navigation = { navigate: (): void => undefined } as unknown as SearchScreenNavigationProp;

describe('SearchScreen list render count', () => {
  it(`shows ${ESTABLISHMENT_COUNT} establishments and keeps their rows through a background refetch`, async () => {
    await measureProbedRenders(<SearchScreen navigation={navigation} />, {
      scenario: async () => {
        fireEvent.press(screen.getByRole('button', { name: 'List view' }));
        // A list that rendered no cards would measure nothing and pass.
        expect(screen.getAllByTestId(/^search-offer-/).length).toBeGreaterThan(0);
        // The screen re-renders (refetch indicator on, then off) with the same
        // offers: no row and no card may render again.
        await act(async () => mockNearbyOffers.setRefetching(true));
        await act(async () => mockNearbyOffers.setRefetching(false));
      },
    });
  });
});
