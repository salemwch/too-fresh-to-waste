/**
 * Leaving checkout, against real navigators shaped like the app's: a stack
 * holding the tabs (Home, Orders), the offer page and checkout.
 *
 * While the order is being placed: the request outlives the screen, but what
 * follows it does not - the Konnect sheet and the reset to OrderDetails run
 * from this screen. Android back and `goBack` leave through the navigator,
 * which is what `usePreventRemove` stops and what is driven here. The iOS swipe
 * is stopped natively by native-stack (`preventNativeDismiss`, from the same
 * flag); Jest cannot drive that gesture, so it needs a device.
 *
 * The other checkout suites render the screen bare and stub the guard out.
 */

import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { makeOffer } from '@/test-utils/fixtures/offer';

import { CheckoutScreen } from '../CheckoutScreen';

jest.mock('react-native-safe-area-context', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaInsetsContext: mockReact.createContext(insets),
    SafeAreaFrameContext: mockReact.createContext(frame),
    initialWindowMetrics: { frame, insets },
  };
});

jest.mock('react-native-maps', () => {
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: View, Marker: View, PROVIDER_GOOGLE: 'google' };
});

// The real logger loads Sentry, whose cleanup interval keeps Jest alive.
jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const mockAt = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();
const mockLiveOffer = () => makeOffer({ availableFrom: mockAt(-60), availableUntil: mockAt(240) });
const mockOfferGone = { current: false };

jest.mock('@/features/offers/services/offersService', () => ({
  offersService: {
    getOfferById: jest.fn(async () => {
      if (mockOfferGone.current) {
        throw Object.assign(new Error('Not found'), { httpStatus: 404 });
      }
      return mockLiveOffer();
    }),
  },
}));

// Same shape as CheckoutScreen.matrix.test.tsx: typed hooks need `.withTypes`.
jest.mock('react-redux', () => {
  const state = {
    auth: {
      user: { userId: 'user-1', firstName: 'Amine', isPhoneVerified: true },
      isAuthenticated: true,
      isLoading: false,
      error: null,
    },
    location: { coordinates: null },
  };
  const useSelector = (selector: (s: unknown) => unknown) => selector(state);
  const useDispatch = () => jest.fn();
  useSelector.withTypes = () => useSelector;
  useDispatch.withTypes = () => useDispatch;
  return { useDispatch, useSelector };
});

jest.mock('@/services/location/getCurrentPositionOnce', () => ({
  getCurrentPositionOnce: jest.fn(() => new Promise(() => undefined)),
}));

jest.mock('@/hooks/useLocation', () => ({
  useLocation: () => ({ coordinates: null }),
}));

jest.mock('@/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () =>
    jest
      .requireActual<typeof import('@/test-utils/fixtures/featureFlags')>(
        '@/test-utils/fixtures/featureFlags',
      )
      .makeFeatureFlags(),
}));

/** The order request's state, and a way to make checkout read it again. */
const mockOrderState = { isLoading: false, rerender: () => undefined as void };

jest.mock('../../hooks/useCreateOrder', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    useCreateOrder: () => {
      const [, bump] = mockReact.useReducer((n: number) => n + 1, 0);
      mockOrderState.rerender = bump;
      return {
        createOrder: jest.fn(),
        isLoading: mockOrderState.isLoading,
        error: null,
        phoneVerificationModal: {
          isVisible: false,
          requiresPhoneSetup: false,
          requiresPhoneVerification: false,
        },
        openPhoneSetupModal: jest.fn(),
        closePhoneVerificationModal: jest.fn(),
      };
    },
  };
});

type Params = {
  MainTabs: undefined;
  Offer: undefined;
  Checkout: { offerId: string; quantity: number };
};

const Stack = createNativeStackNavigator<Params>();
const Tab = createBottomTabNavigator();
const navigationRef = createNavigationContainerRef<Params>();

const HomeStub = () => <Text>home</Text>;
const OrdersStub = () => <Text>orders</Text>;
const OfferStub = () => <Text>offer page</Text>;

const Tabs = () => (
  <Tab.Navigator screenOptions={{ headerShown: false }}>
    <Tab.Screen name='Home' component={HomeStub} />
    <Tab.Screen name='Orders' component={OrdersStub} />
  </Tab.Navigator>
);

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <NavigationContainer ref={navigationRef}>
          <Stack.Navigator screenOptions={{ headerShown: false, animation: 'none' }}>
            <Stack.Screen name='MainTabs' component={Tabs} />
            <Stack.Screen name='Offer' component={OfferStub} />
            <Stack.Screen name='Checkout' component={CheckoutScreen as never} />
          </Stack.Navigator>
        </NavigationContainer>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/** Home, an offer, then its checkout: the usual way in. */
async function openCheckout() {
  renderApp();
  act(() => navigationRef.navigate('Offer'));
  act(() => navigationRef.navigate('Checkout', { offerId: 'offer-1', quantity: 1 }));
  await screen.findByTestId('checkout-confirm');
}

const currentRoute = () => navigationRef.getCurrentRoute()?.name;

beforeEach(() => {
  mockOrderState.isLoading = false;
  mockOfferGone.current = false;
});

describe('leaving checkout', () => {
  it('stays while the order is being placed', async () => {
    mockOrderState.isLoading = true;
    await openCheckout();

    // What Android back dispatches.
    act(() => navigationRef.goBack());

    expect(currentRoute()).toBe('Checkout');
    expect(screen.getByTestId('checkout-confirm')).toBeTruthy();
  });

  it('lets the user leave again once the request has ended', async () => {
    mockOrderState.isLoading = true;
    await openCheckout();
    act(() => navigationRef.goBack());
    expect(currentRoute()).toBe('Checkout');

    act(() => {
      mockOrderState.isLoading = false;
      mockOrderState.rerender();
    });
    act(() => navigationRef.goBack());

    expect(currentRoute()).toBe('Offer');
  });

  it('leaves as usual when nothing is being placed', async () => {
    await openCheckout();

    act(() => navigationRef.goBack());

    expect(currentRoute()).toBe('Offer');
  });
});

describe('an offer that is gone', () => {
  it('leads to the offers on Home, even when checkout was opened from Orders', async () => {
    mockOfferGone.current = true;
    renderApp();
    act(() => navigationRef.navigate('MainTabs'));
    act(() => navigationRef.dispatch({ type: 'NAVIGATE', payload: { name: 'Orders' } }));
    expect(currentRoute()).toBe('Orders');

    act(() => navigationRef.navigate('Checkout', { offerId: 'offer-1', quantity: 1 }));
    fireEvent.press(await screen.findByText(en.checkout.seeOtherOffers));

    expect(currentRoute()).toBe('Home');
  });
});
