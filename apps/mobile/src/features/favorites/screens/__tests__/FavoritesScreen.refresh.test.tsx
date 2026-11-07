/**
 * FavoritesScreen - the pull-to-refresh wheel spins only for a pull
 * (`.claude/rules/performance.md` "No visible wait", rule 5).
 *
 * The screen refetches on every focus. A RefreshControl bound to the query's
 * `isRefetching` would spin on each of those, with nobody pulling;
 * `usePullToRefresh` spins only for the refresh the user pulled for. The
 * favourites query stands in with its own `isRefetching`, true for any
 * refetch, so a screen that bound the wheel to it would show here.
 *
 * Offline, the query pauses (`isPaused`) instead of failing: with nothing
 * cached the screen says it could not load, with Retry, never "No favorites".
 */

import { FlashList } from '@shopify/flash-list';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { RefreshControl } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

/** Screen focus, driven by the test: each `focus()` runs the screen's focus effect again. */
const mockFocusEffects = new Set<() => void | (() => void)>();
jest.mock('@react-navigation/native', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => {
        mockFocusEffects.add(effect);
        const cleanup = effect();
        return () => {
          mockFocusEffects.delete(effect);
          if (typeof cleanup === 'function') cleanup();
        };
      }, [effect]);
    },
  };
});
const focus = () => mockFocusEffects.forEach(effect => effect());

jest.mock('@/features/offers/hooks/useOffers', () => ({ usePrefetchOffer: () => jest.fn() }));

// The molecules barrel reaches the store's hooks; nothing on this screen reads the store.
jest.mock('@/hooks/redux', () => ({ useAppSelector: jest.fn(), useAppDispatch: () => jest.fn() }));

// The rows are not under test here (and the list is empty).
jest.mock('../../components', () => ({ FavoriteEstablishmentRow: () => null }));

jest.mock('@/navigation/hooks/useFloatingTabBarInset', () => {
  const inset = { paddingBottom: 144 };
  return { useFloatingTabBarContentInset: () => inset };
});

/** Each refetch, in order; the test settles it when it chooses. */
const mockRefetches: { finish: () => void; fail: (e: Error) => void }[] = [];
const mockRefetch = jest.fn();
/** What the query holds: `undefined` until a first read lands. */
let mockData: { pages: { favorites: unknown[] }[] } | undefined;
/** The read is waiting for a connection. */
let mockPaused = false;

jest.mock('../../hooks', () => {
  const { useCallback, useState } = jest.requireActual<typeof import('react')>('react');
  return {
    useFavoritesInfinite: () => {
      const [isRefetching, setRefetching] = useState(false);
      const refetch = useCallback(() => {
        mockRefetch();
        setRefetching(true);
        return new Promise<void>((resolve, reject) => {
          mockRefetches.push({ finish: resolve, fail: reject });
        }).finally(() => setRefetching(false));
      }, []);
      return {
        data: mockData,
        isPaused: mockPaused,
        fetchNextPage: jest.fn(),
        hasNextPage: false,
        isFetchingNextPage: false,
        isLoading: false,
        error: null,
        refetch,
        isRefetching,
      };
    },
  };
});

import { FavoritesScreen } from '../FavoritesScreen';

import type { FavoritesScreenNavigationProp } from '@/navigation/types';

const navigation = { navigate: jest.fn() } as unknown as FavoritesScreenNavigationProp;

function renderScreen() {
  return render(
    <ThemeProvider defaultTheme='light'>
      <FavoritesScreen navigation={navigation} />
    </ThemeProvider>,
  );
}

const wheel = () => screen.UNSAFE_getByType(RefreshControl);
const spinning = () => wheel().props['refreshing'] as boolean;
const pull = () => act(() => (wheel().props['onRefresh'] as () => void)());

beforeEach(() => {
  jest.clearAllMocks();
  mockRefetches.length = 0;
  mockFocusEffects.clear();
  mockData = { pages: [{ favorites: [] }] };
  mockPaused = false;
});

describe('FavoritesScreen pull to refresh', () => {
  it('a focus refetch does not spin the wheel, from the first focus or a later one', async () => {
    renderScreen();
    expect(mockRefetch).toHaveBeenCalledTimes(1); // the first focus is the mount
    expect(spinning()).toBe(false);

    act(() => focus());
    expect(mockRefetch).toHaveBeenCalledTimes(2);
    expect(spinning()).toBe(false);

    await act(async () => mockRefetches.forEach(r => r.finish()));
    expect(spinning()).toBe(false);
  });

  it('a pull refetches and spins until that refetch settles', async () => {
    renderScreen();
    await act(async () => mockRefetches[0]!.finish());
    expect(mockRefetch).toHaveBeenCalledTimes(1);

    pull();
    expect(mockRefetch).toHaveBeenCalledTimes(2);
    expect(spinning()).toBe(true);

    await act(async () => mockRefetches[1]!.finish());
    expect(spinning()).toBe(false);
  });

  it('a pull whose refetch fails stops the wheel too (the query shows the failure)', async () => {
    renderScreen();
    await act(async () => mockRefetches[0]!.finish());

    pull();
    expect(spinning()).toBe(true);
    await act(async () => mockRefetches[1]!.fail(new Error('offline')));
    expect(spinning()).toBe(false);
  });
});

describe('FavoritesScreen offline (the read is paused)', () => {
  const OFFER = {
    _id: 'fav-1',
    type: 'offer',
    itemId: 'offer-1', // the offer is gone: still a row, never the empty state
  };

  it('nothing cached: the failed state with Retry, not "No favorites"', () => {
    mockData = undefined;
    mockPaused = true;
    renderScreen();

    expect(screen.getByText(en.favorites.failedToLoad)).toBeTruthy();
    expect(screen.getByText(en.favorites.checkConnection)).toBeTruthy();
    expect(screen.queryByText(en.favorites.noFavorites)).toBeNull();

    const before = mockRefetch.mock.calls.length;
    fireEvent.press(screen.getByText(en.common.tryAgain));
    expect(mockRefetch).toHaveBeenCalledTimes(before + 1);
  });

  it('favourites cached: they stay on screen, no failed state', () => {
    mockData = { pages: [{ favorites: [OFFER] }] };
    mockPaused = true;
    renderScreen();

    expect(screen.queryByText(en.favorites.failedToLoad)).toBeNull();
    expect(screen.queryByText(en.favorites.noFavorites)).toBeNull();
    // The list is mounted with the cached group (one establishment).
    const list = screen.UNSAFE_getByType(FlashList);
    expect((list.props as { data: unknown[] }).data).toHaveLength(1);
  });

  it('online with an empty list: "No favorites", no failed state', () => {
    renderScreen();
    expect(screen.getByText(en.favorites.noFavorites)).toBeTruthy();
    expect(screen.queryByText(en.favorites.failedToLoad)).toBeNull();
  });
});
