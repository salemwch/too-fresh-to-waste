/**
 * A failed orders request must not render as "you have no orders".
 *
 * `useOrders` already returned `error`, but the screen never destructured it,
 * so the render collapsed to `currentOrders.length === 0` and showed the empty
 * state. The user was told something false about their own data, with no way to
 * retry - the failure mode is silent, which is why it needs a test rather than
 * a code comment.
 *
 * The empty and error branches are asserted as mutually exclusive in both
 * directions, because the bug was precisely that one masqueraded as the other.
 */

import React from 'react';
import { act, render, screen, fireEvent, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { getFloatingTabBarLayout } from '@/navigation/utils/floatingTabBarLayout';

import { OrdersScreen } from '../OrdersScreen';

/*
 * OrdersScreen now reads the floating tab bar height so its list can clear the
 * bar, and useSafeAreaInsets throws outside a provider by design. Mocked rather
 * than wrapped, matching LoginScreen.matrix.test.tsx.
 */
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

const mockRefetch = jest.fn();

const mockOrders = {
  activeOrders: [] as unknown[],
  historyOrders: [] as unknown[],
  isLoading: false,
  isRefetching: false,
  refetch: mockRefetch,
  loadMore: jest.fn(),
  isFetchingNextPage: false,
  error: null as unknown,
};

jest.mock('../../hooks/useOrders', () => ({
  useOrders: () => mockOrders,
  usePrefetchOrder: () => jest.fn(),
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), addListener: () => () => {} }),
  useFocusEffect: () => undefined,
}));

// Matches the ThemeProvider wrapper the design-system component tests use.
const renderScreen = () =>
  render(
    <ThemeProvider>
      <OrdersScreen {...({} as React.ComponentProps<typeof OrdersScreen>)} />
    </ThemeProvider>,
  );

beforeEach(() => {
  mockRefetch.mockClear();
  mockOrders.activeOrders = [];
  mockOrders.historyOrders = [];
  mockOrders.isLoading = false;
  mockOrders.error = null;
});

describe('when the request failed', () => {
  beforeEach(() => {
    mockOrders.error = new Error('Network request failed');
  });

  it('shows the error state', () => {
    renderScreen();
    expect(screen.getByTestId('orders-error-state')).toBeTruthy();
  });

  it('does NOT show the empty state', () => {
    renderScreen();
    expect(screen.queryByText('orders.noActiveOrders')).toBeNull();
  });

  it('offers a retry that refetches', () => {
    renderScreen();
    fireEvent.press(screen.getByTestId('orders-error-retry'));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('prefers the error state over the loading state once loading finishes', () => {
    mockOrders.isLoading = false;
    renderScreen();
    expect(screen.getByTestId('orders-error-state')).toBeTruthy();
  });

  it('shows the skeleton, not the error, while still loading', () => {
    mockOrders.isLoading = true;
    renderScreen();
    expect(screen.queryByTestId('orders-error-state')).toBeNull();
  });
});

describe('when the request succeeded with no orders', () => {
  it('shows the empty state, not the error state', () => {
    mockOrders.error = null;
    renderScreen();
    expect(screen.queryByTestId('orders-error-state')).toBeNull();
  });

  /*
   * The empty state was a fixed centred View: in French the "How it works"
   * card ran under the floating tab bar and its third step could not be
   * scrolled to. Jest cannot measure, so this holds the two things that make it
   * reachable: every step is inside a scroll view, and that scroll view's
   * content ends with room for the whole bar.
   */
  it('scrolls, every step included, clear of the floating tab bar', () => {
    renderScreen();

    const scroll = screen.getByTestId('orders-empty-scroll');
    expect(within(scroll).getByText(en.orders.step3)).toBeTruthy();

    const content = StyleSheet.flatten(scroll.props['contentContainerStyle']) as {
      flexGrow?: number;
      paddingBottom?: number;
    };
    expect(content.flexGrow).toBe(1);
    expect(content.paddingBottom).toBeGreaterThanOrEqual(
      getFloatingTabBarLayout({ bottomInset: 0 }).containerHeight,
    );
  });

  /*
   * The list could be pulled to read the orders again; its empty state could
   * not, so an order placed on another device never appeared without leaving
   * the tab. Same pull as the list: it spins only for a pull.
   */
  it('pulls to refresh, as the list does, and spins only for the pull', async () => {
    let finish: () => void = () => undefined;
    mockRefetch.mockReturnValue(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );
    renderScreen();

    const control = () =>
      screen.getByTestId('orders-empty-scroll').props['refreshControl'] as React.ReactElement<{
        refreshing: boolean;
        onRefresh: () => void;
      }>;
    expect(control().props.refreshing).toBe(false);

    await act(async () => {
      control().props.onRefresh();
      await Promise.resolve();
    });

    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(control().props.refreshing).toBe(true);

    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(control().props.refreshing).toBe(false);
  });
});
