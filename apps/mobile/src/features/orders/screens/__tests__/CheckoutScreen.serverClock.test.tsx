/**
 * Checkout decides "this offer has ended" and the pickupDate it sends by the
 * server's clock, never the phone's.
 *
 * The server refuses an ended offer and a pickupDate in the past by its own
 * clock. Read from the phone instead, a clock set an hour ahead blocked an
 * offer with half an hour left, and a clock set an hour behind let an ended
 * offer through to a server refusal.
 *
 * The server's time comes from the last envelope timestamp (serverClock); the
 * phone's clock is moved with fake timers, so the two disagree by an hour.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { recordServerTime, resetServerClock } from '@/services/serverClock';
import { makeOffer } from '@/test-utils/fixtures/offer';

import { CheckoutScreen } from '../CheckoutScreen';

import type { MainStackParamList } from '@/navigation/types';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

/* The leave guard needs a navigator; these suites render the screen bare.
 * The guard itself is tested against a real stack in CheckoutScreen.leaveGuard. */
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  usePreventRemove: jest.fn(),
}));

jest.mock('react-native-maps', () => {
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: View, Marker: View, PROVIDER_GOOGLE: 'google' };
});

const mockOffer: { current: ReturnType<typeof makeOffer> } = { current: makeOffer() };

jest.mock('@/features/offers/services/offersService', () => ({
  offersService: {
    getOfferById: jest.fn(async () => mockOffer.current),
  },
}));

// Same shape as CheckoutScreen.matrix.test.tsx: typed hooks need `.withTypes`.
jest.mock('react-redux', () => {
  const state = {
    auth: {
      user: {
        userId: 'user-1',
        firstName: 'Amine',
        phoneNumber: '+21620123456',
        isPhoneVerified: true,
      },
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
  getCurrentPositionOnce: jest.fn(async () => ({ latitude: 36.8008, longitude: 10.1817 })),
}));

jest.mock('@/hooks/useLocation', () => ({
  useLocation: () => ({ coordinates: { latitude: 36.8008, longitude: 10.1817 } }),
}));

jest.mock('@/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () =>
    jest
      .requireActual<typeof import('@/test-utils/fixtures/featureFlags')>(
        '@/test-utils/fixtures/featureFlags',
      )
      .makeFeatureFlags({ onlinePayment: true }),
}));

jest.mock('@/hooks/usePressGuard', () => ({
  usePressGuard: (fn: () => void) => ({ guardedPress: fn, isGuarded: false }),
}));

const mockCreateOrder = jest.fn();

jest.mock('../../hooks/useCreateOrder', () => ({
  useCreateOrder: () => ({
    createOrder: mockCreateOrder,
    isLoading: false,
    error: null,
    phoneVerificationModal: {
      isVisible: false,
      requiresPhoneSetup: false,
      requiresPhoneVerification: false,
    },
    openPhoneSetupModal: jest.fn(),
    closePhoneVerificationModal: jest.fn(),
  }),
}));

const navigation = {
  navigate: jest.fn(),
  popToTop: jest.fn(),
  goBack: jest.fn(),
  dispatch: jest.fn(),
  addListener: () => () => undefined,
  setOptions: jest.fn(),
} as unknown as NativeStackNavigationProp<MainStackParamList, 'Checkout'>;

const route = {
  key: 'Checkout-1',
  name: 'Checkout',
  params: { offerId: 'offer-1', quantity: 1 },
} as unknown as RouteProp<MainStackParamList, 'Checkout'>;

const SERVER_MS = Date.parse('2026-10-22T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

const iso = (ms: number) => new Date(ms).toISOString();

/** The server says it is SERVER_MS; the phone's clock reads `phoneMs`. */
function setClocks(phoneMs: number) {
  jest.useFakeTimers({ now: phoneMs, advanceTimers: true });
  // A still monotonic clock keeps the server's time exactly SERVER_MS.
  jest.spyOn(performance, 'now').mockReturnValue(0);
  recordServerTime({ timestamp: iso(SERVER_MS) });
}

function renderCheckout() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <CheckoutScreen navigation={navigation} route={route} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

async function pressConfirm() {
  const button = await screen.findByText(new RegExp(en.checkout.confirmOrder));
  fireEvent.press(button);
}

beforeEach(() => {
  mockCreateOrder.mockReset();
  mockCreateOrder.mockResolvedValue(undefined);
});

afterEach(() => {
  resetServerClock();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('checkout by the server clock', () => {
  it('orders an offer with 30 minutes left when the phone clock is an hour ahead', async () => {
    mockOffer.current = makeOffer({
      availableFrom: iso(SERVER_MS - HOUR),
      availableUntil: iso(SERVER_MS + 30 * MINUTE),
    });
    setClocks(SERVER_MS + HOUR);
    renderCheckout();

    await pressConfirm();

    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(en.checkout.offerExpired)).toBeNull();
    // Two minutes after the server's now, not after the phone's.
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({
      pickupDate: iso(SERVER_MS + 2 * MINUTE),
    });
  });

  it('stops an offer that ended a minute ago when the phone clock is an hour behind', async () => {
    mockOffer.current = makeOffer({
      availableFrom: iso(SERVER_MS - 3 * HOUR),
      availableUntil: iso(SERVER_MS - MINUTE),
    });
    setClocks(SERVER_MS - HOUR);
    renderCheckout();

    await pressConfirm();

    expect(await screen.findByText(en.checkout.offerExpired)).toBeTruthy();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('starts the pickup at the offer opening when that is later than two minutes from now', async () => {
    mockOffer.current = makeOffer({
      availableFrom: iso(SERVER_MS + 20 * MINUTE),
      availableUntil: iso(SERVER_MS + 2 * HOUR),
    });
    setClocks(SERVER_MS + HOUR);
    renderCheckout();

    await pressConfirm();

    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({
      pickupDate: iso(SERVER_MS + 20 * MINUTE),
    });
  });
});
