/**
 * CheckoutScreen, design C (DESIGN.md §19-E44).
 *
 * What the redesign changed in what the user is told and asked: what is being
 * bought first, the fee and total held at "Calculating…" until the delivery
 * point is known (§16), who receives the cash, the online row only when the
 * server allows it, a light tick only for a real change, the error right above
 * the button, and the store name's face in Arabic.
 */

import { StackActions } from '@react-navigation/native';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n from 'i18next';
import React from 'react';
import { ActivityIndicator, Platform, StyleSheet } from 'react-native';
import {
  check,
  checkLocationAccuracy,
  checkMultiple,
  openSettings,
  request,
  requestLocationAccuracy,
} from 'react-native-permissions';

import { ThemeProvider } from '@/design-system/providers';
import { LOADING_STATE_DELAY_MS } from '@/hooks/useShowAfterDelay';
import { BUNDLED_FACES, typographyTokens } from '@/design-system/tokens/typography';
import {
  NEARBY_OFFERS_QUERY_ROOT,
  offerDetailQueryKey,
} from '@/features/offers/hooks/offerQueryRoots';
import { nearbyOffersService } from '@/features/offers/services/nearbyOffersService';
import { offersService } from '@/features/offers/services/offersService';
import { resetAppDirectionForTests, setAppDirection } from '@/i18n/direction';
import ar from '@/i18n/locales/ar.json';
import { isLocationEnabled } from '@/native/LastKnownLocation';
import en from '@/i18n/locales/en.json';
import { makeOffer } from '@/test-utils/fixtures/offer';
import { haversineKm } from '@/utils/geo';
import { haptic } from '@/utils/haptics';
import { calculateDeliveryFee } from '@foodwaste/shared';

import { CheckoutScreen } from '../CheckoutScreen';

import { makeFeatureFlags } from '@/test-utils/fixtures/featureFlags';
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

const mockAnimateToRegion = jest.fn();

// A map that, like the real one, can be moved through its ref.
jest.mock('react-native-maps', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual('react-native');
  const MapView = ReactActual.forwardRef((props: object, ref) => {
    ReactActual.useImperativeHandle(ref, () => ({ animateToRegion: mockAnimateToRegion }));
    return ReactActual.createElement(View, props);
  });
  return { __esModule: true, default: MapView, Marker: View, PROVIDER_GOOGLE: 'google' };
});

// Jest runs as iOS, where the roles keep the system face. The tokens read
// `Platform.OS` when they load, so loading them as Android makes the face each
// text takes (Inter, Comfortaa, Noto Sans Arabic) visible to the assertions.
jest.mock('@/design-system/tokens/typography', () => {
  const { Platform: platformModule } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const platform = platformModule as { OS: string };
  const os = platform.OS;
  platform.OS = 'android';
  try {
    return jest.requireActual<typeof import('@/design-system/tokens/typography')>(
      '@/design-system/tokens/typography',
    );
  } finally {
    platform.OS = os;
  }
});

const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

/** The fixture's window is frozen in the past; checkout refuses an ended offer. */
const liveOffer = (overrides: Parameters<typeof makeOffer>[0] = {}) =>
  makeOffer({ availableFrom: at(-60), availableUntil: at(240), ...overrides });

const mockOffer: { current: Promise<ReturnType<typeof makeOffer>> } = {
  current: Promise.resolve(liveOffer()),
};

jest.mock('@/features/offers/services/offersService', () => ({
  offersService: {
    getOfferById: jest.fn(() => mockOffer.current),
  },
}));

jest.mock('@/features/offers/services/nearbyOffersService', () => ({
  nearbyOffersService: {
    reverseGeocode: jest.fn(async () => ({ formattedAddress: '12 Rue de Marseille, Tunis' })),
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

const mockFix: { current: () => Promise<{ latitude: number; longitude: number }> } = {
  current: () => new Promise(() => undefined),
};

// Android answers whether location is on for the whole phone; null is "cannot tell".
jest.mock('@/native/LastKnownLocation', () => ({
  ...jest.requireActual('@/native/LastKnownLocation'),
  isLocationEnabled: jest.fn(async () => true),
}));

jest.mock('@/services/location/getCurrentPositionOnce', () => ({
  getCurrentPositionOnce: jest.fn(() => mockFix.current()),
}));

jest.mock('@/hooks/useLocation', () => ({
  useLocation: () => ({ coordinates: { latitude: 36.8008, longitude: 10.1817 } }),
}));

const mockFlags = makeFeatureFlags();

jest.mock('@/hooks/useFeatureFlags', () => ({
  useFeatureFlags: () => mockFlags,
}));

jest.mock('@/hooks/usePressGuard', () => ({
  usePressGuard: (fn: () => void) => ({ guardedPress: fn, isGuarded: false }),
}));

const mockReduceMotion = { current: false };

jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => mockReduceMotion.current,
}));

jest.mock('@/utils/haptics', () => ({ haptic: jest.fn() }));

/** What checkout handed the payment sheet: its onResult is checkout's own code. */
const mockSheet: { current: { onResult?: (result: 'success' | 'failed' | 'closed') => void } } = {
  current: {},
};

jest.mock('../../components/KonnectPaymentSheet', () => ({
  KonnectPaymentSheet: (props: { onResult: (result: 'success' | 'failed' | 'closed') => void }) => {
    mockSheet.current = props;
    return null;
  },
}));

/** What checkout handed the phone check: its onVerificationComplete is checkout's own code. */
const mockVerification: { current: { onVerificationComplete?: () => Promise<void> } } = {
  current: {},
};

jest.mock('../../components/PhoneVerificationModal', () => ({
  PhoneVerificationModal: (props: { onVerificationComplete: () => Promise<void> }) => {
    mockVerification.current = props;
    return null;
  },
}));

const mockCreateOrder = jest.fn();
const mockClosePhoneSheet = jest.fn();
const mockOrderState: { isLoading: boolean; error: string | null; orderWaiting: boolean } = {
  isLoading: false,
  error: null,
  orderWaiting: false,
};

/** What checkout handed the order hook: its callbacks are checkout's own code. */
type OrderOptions = { onSuccess?: (order: unknown) => void; onError?: (error: Error) => void };
const mockOrderOptions: { current: OrderOptions } = { current: {} };

jest.mock('../../hooks/useCreateOrder', () => ({
  useCreateOrder: (options: OrderOptions) => {
    mockOrderOptions.current = options;
    return {
      createOrder: mockCreateOrder,
      isLoading: mockOrderState.isLoading,
      error: mockOrderState.error,
      phoneVerificationModal: {
        isVisible: false,
        requiresPhoneSetup: false,
        requiresPhoneVerification: false,
        orderWaiting: mockOrderState.orderWaiting,
      },
      openPhoneSetupModal: jest.fn(),
      closePhoneVerificationModal: mockClosePhoneSheet,
    };
  },
}));

const goBack = jest.fn();
const dispatch = jest.fn();
const navigation = {
  navigate: jest.fn(),
  popToTop: jest.fn(),
  goBack,
  dispatch,
  addListener: () => () => undefined,
  setOptions: jest.fn(),
} as unknown as NativeStackNavigationProp<MainStackParamList, 'Checkout'>;

const route = {
  key: 'Checkout-1',
  name: 'Checkout',
  params: { offerId: 'offer-1', quantity: 1 },
} as unknown as RouteProp<MainStackParamList, 'Checkout'>;

/** The fixture's shop, Avenue Habib Bourguiba ([lng, lat] in the offer). */
const SHOP = { lat: 36.8008, lng: 10.1817 };
/** About 3 km north of the shop. */
const HOME = { latitude: 36.8278, longitude: 10.1817, accuracy: 12 };

const hapticMock = haptic as jest.MockedFunction<typeof haptic>;

let client: QueryClient | null = null;

const checkoutTree = (queryClient: QueryClient) => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider>
      <CheckoutScreen navigation={navigation} route={route} />
    </ThemeProvider>
  </QueryClientProvider>
);

/** `cached`: the offer as offer details left it in the cache. */
function renderCheckout(cached?: ReturnType<typeof makeOffer>) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: 0 } },
  });
  if (cached !== undefined) client.setQueryData(offerDetailQueryKey('offer-1'), cached);
  return render(checkoutTree(client));
}

/** The same screen and cache again, after a mocked hook's state changed. */
const rerenderCheckout = () => {
  if (client !== null) screen.rerender(checkoutTree(client));
};

/** Rendered and past the offer query. */
async function openCheckout() {
  renderCheckout();
  await screen.findByTestId('checkout-confirm');
}

const confirmLabel = (total: string) => `${en.checkout.confirmOrder} · ${total}`;
const styleOf = (text: string) => StyleSheet.flatten(screen.getByText(text).props['style']);
const fontOf = (text: string) => styleOf(text).fontFamily;
const { role } = typographyTokens.styles;
const isChecked = (testID: string) =>
  screen.getByTestId(testID).props['accessibilityState']?.checked === true;

beforeEach(() => {
  mockOffer.current = Promise.resolve(liveOffer());
  mockFix.current = () => new Promise(() => undefined);
  Object.assign(mockFlags, makeFeatureFlags());
  mockReduceMotion.current = false;
  mockCreateOrder.mockReset();
  mockCreateOrder.mockResolvedValue(undefined);
  mockOrderState.isLoading = false;
  mockOrderState.error = null;
  mockOrderState.orderWaiting = false;
  mockClosePhoneSheet.mockReset();
  hapticMock.mockClear();
  goBack.mockClear();
  dispatch.mockClear();
  jest
    .mocked(nearbyOffersService.reverseGeocode)
    .mockReset()
    .mockResolvedValue({
      formattedAddress: '12 Rue de Marseille, Tunis',
    } as never);
  mockAnimateToRegion.mockClear();
  jest.mocked(check).mockReset().mockResolvedValue('granted');
  jest.mocked(request).mockReset().mockResolvedValue('granted');
  jest.mocked(openSettings).mockClear();
  jest.mocked(checkLocationAccuracy).mockReset().mockResolvedValue('full');
  jest.mocked(requestLocationAccuracy).mockReset().mockResolvedValue('full');
  jest.mocked(isLocationEnabled).mockReset().mockResolvedValue(true);
});

describe('checkout design C - what is being bought', () => {
  it('opens on the store, the pickup slot and the bag before any choice', async () => {
    await openCheckout();

    expect(screen.getByText('Boulangerie du Lac')).toBeTruthy();
    expect(screen.getByTestId('checkout-slot').props['children']).toMatch(/14:00 - 16:00$/);
    expect(screen.getByTestId('checkout-bag-line').props['children']).toBe('Surprise Bag × 1');
  });

  it('shows the loading shape past 300 ms while the offer is on its way, Close usable at once', async () => {
    mockOffer.current = new Promise(() => undefined);
    renderCheckout();

    // DESIGN.md §15.3: nothing flashes inside the first 300 ms, but the way out is there.
    expect(screen.queryByTestId('checkout-skeleton')).toBeNull();
    expect(screen.getByTestId('checkout-skeleton-close')).toBeTruthy();

    await act(() => new Promise<void>(resolve => setTimeout(resolve, LOADING_STATE_DELAY_MS + 20)));
    expect(screen.getByTestId('checkout-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('checkout-confirm')).toBeNull();
  });

  it('says the offer is gone, without a retry, and leads to the offers on Home', async () => {
    mockOffer.current = Promise.reject(Object.assign(new Error('Not found'), { httpStatus: 404 }));
    renderCheckout();

    fireEvent.press(await screen.findByText(en.checkout.seeOtherOffers));

    expect(screen.getByText(en.checkout.offerGoneTitle)).toBeTruthy();
    expect(screen.getByText(en.checkout.offerGoneBody)).toBeTruthy();
    expect(screen.queryByTestId('checkout-retry')).toBeNull();
    expect(dispatch).toHaveBeenCalledWith(StackActions.popTo('MainTabs', { screen: 'Home' }));
  });

  it('fetches the offer again on open, even fresh from offer details', async () => {
    renderCheckout(liveOffer());

    expect(screen.getByTestId('checkout-confirm')).toBeTruthy();
    await waitFor(() => expect(offersService.getOfferById).toHaveBeenCalledTimes(1));
  });

  it('says the offer is gone when that fetch finds it removed, over the copy it had', async () => {
    mockOffer.current = Promise.reject(Object.assign(new Error('Not found'), { httpStatus: 404 }));
    renderCheckout(liveOffer());

    expect(await screen.findByTestId('checkout-offer-gone')).toBeTruthy();
    expect(screen.queryByTestId('checkout-confirm')).toBeNull();
  });

  it('says it could not load while offline, instead of loading forever', async () => {
    onlineManager.setOnline(false);
    try {
      renderCheckout();

      expect(await screen.findByTestId('checkout-load-failed')).toBeTruthy();

      // Back online, the waiting load goes through by itself.
      act(() => onlineManager.setOnline(true));
      expect(await screen.findByTestId('checkout-confirm')).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('keeps the connection message and Retry for a retry tapped offline, then loads once online', async () => {
    onlineManager.setOnline(false);
    try {
      renderCheckout();
      await screen.findByTestId('checkout-load-failed');

      fireEvent.press(screen.getByTestId('checkout-retry'));
      // Past the skeleton's reveal: a retry that cannot leave the phone never
      // swaps the message for a loading shape with no way to try again.
      await act(
        () => new Promise<void>(resolve => setTimeout(resolve, LOADING_STATE_DELAY_MS + 20)),
      );

      expect(screen.getByTestId('checkout-load-failed')).toBeTruthy();
      expect(screen.getByText(en.checkout.loadFailedTitle)).toBeTruthy();
      expect(screen.getByText(en.checkout.loadFailedBody)).toBeTruthy();
      expect(screen.getByTestId('checkout-retry')).toBeEnabled();
      expect(screen.queryByTestId('checkout-skeleton')).toBeNull();
      expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
      expect(offersService.getOfferById).not.toHaveBeenCalled();

      // The retry is not lost: back online, it goes through.
      act(() => onlineManager.setOnline(true));
      expect(await screen.findByTestId('checkout-confirm')).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('says a failed load failed, not that the offer is gone, and loads it on retry', async () => {
    const offline = Object.assign(new Error('Network Error'), { isNetworkFailure: true });
    mockOffer.current = Promise.reject(offline);
    renderCheckout();

    await screen.findByTestId('checkout-load-failed');
    expect(screen.getByText(en.checkout.loadFailedTitle)).toBeTruthy();
    expect(screen.getByText(en.checkout.loadFailedBody)).toBeTruthy();
    expect(screen.queryByText(en.checkout.offerGoneTitle)).toBeNull();

    mockOffer.current = Promise.resolve(liveOffer());
    fireEvent.press(screen.getByTestId('checkout-retry'));

    expect(await screen.findByTestId('checkout-confirm')).toBeTruthy();
  });

  it('shows the loading shape for a retry, through the same 300 ms reveal, never a spinner', async () => {
    const offline = Object.assign(new Error('Network Error'), { isNetworkFailure: true });
    mockOffer.current = Promise.reject(offline);
    renderCheckout();
    await screen.findByTestId('checkout-load-failed');

    mockOffer.current = new Promise(() => undefined);
    fireEvent.press(screen.getByTestId('checkout-retry'));

    // The failed face goes with the retry's first update; the shape follows past
    // 300 ms, as on the first load.
    await waitFor(() => expect(screen.queryByTestId('checkout-load-failed')).not.toBeOnTheScreen());
    expect(screen.queryByTestId('checkout-retry')).toBeNull();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
    expect(screen.getByTestId('checkout-skeleton-close')).toBeTruthy();
    expect(screen.queryByTestId('checkout-skeleton')).toBeNull();

    await act(() => new Promise<void>(resolve => setTimeout(resolve, LOADING_STATE_DELAY_MS + 20)));
    expect(screen.getByTestId('checkout-skeleton')).toBeTruthy();
  });

  it('tries a failed load again by itself before saying it failed', async () => {
    const offline = Object.assign(new Error('Network Error'), { isNetworkFailure: true });
    jest.mocked(offersService.getOfferById).mockImplementationOnce(() => Promise.reject(offline));
    renderCheckout();

    expect(await screen.findByTestId('checkout-confirm')).toBeTruthy();
    expect(screen.queryByTestId('checkout-load-failed')).toBeNull();
  });

  it('closes back to the offer from the hero button', async () => {
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-close'));

    expect(goBack).toHaveBeenCalledTimes(1);
  });
});

describe('checkout design C - pickup', () => {
  it('shows the shop address, no fee line, and the total on the button', async () => {
    await openCheckout();

    const where = screen.getByTestId('checkout-shop-address');
    expect(within(where).getByText('4 Avenue Habib Bourguiba, Tunis')).toBeTruthy();
    expect(screen.queryByTestId('checkout-fee-line')).toBeNull();
    expect(within(screen.getByTestId('checkout-total-line')).getByText('6.00 TND')).toBeTruthy();
    expect(screen.getByText(confirmLabel('6.00 TND'))).toBeTruthy();
  });

  it('marks the pickup tile as chosen, with its tick, and the delivery one not', async () => {
    await openCheckout();

    expect(isChecked('checkout-pickup')).toBe(true);
    expect(isChecked('checkout-delivery')).toBe(false);
    expect(screen.getByTestId('checkout-pickup-tick')).toBeTruthy();
    expect(screen.queryByTestId('checkout-delivery-tick')).toBeNull();
  });

  it('says the shop is paid', async () => {
    await openCheckout();

    expect(screen.getByText(en.checkout.cashAtPickup)).toBeTruthy();
    expect(screen.getByText(en.checkout.payShopDirectly)).toBeTruthy();
    expect(screen.queryByText(en.checkout.payDriverAtDoor)).toBeNull();
  });
});

describe('checkout design C - delivery', () => {
  it('quotes no fee and cannot be confirmed until the delivery point is known', async () => {
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    const fee = screen.getByTestId('checkout-fee-line');
    expect(within(fee).getByText(en.checkout.calculatingFee)).toBeTruthy();
    expect(
      within(screen.getByTestId('checkout-total-line')).getByText(en.checkout.calculatingFee),
    ).toBeTruthy();
    // Never the cheapest band shown as if it were the price.
    expect(within(fee).queryByText(/TND/)).toBeNull();
    // The map is there at once, while GPS is still looking.
    expect(screen.getByTestId('checkout-map')).toBeTruthy();
    expect(
      within(screen.getByTestId('checkout-delivery-status')).getByText(en.checkout.gettingLocation),
    ).toBeTruthy();

    const confirm = screen.getByTestId('checkout-confirm');
    expect(within(confirm).getByText(en.checkout.waitingForLocation)).toBeTruthy();
    expect(confirm.props['accessibilityState']).toMatchObject({ disabled: true });
    fireEvent.press(confirm);
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('prices the fee from the shared function once the point is known', async () => {
    mockFix.current = async () => HOME;
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByTestId('checkout-delivery-address');

    // The map moved to the fix.
    expect(mockAnimateToRegion).toHaveBeenCalledWith(
      expect.objectContaining({ latitude: HOME.latitude, longitude: HOME.longitude }),
      expect.any(Number),
    );
    const km = haversineKm(SHOP, { lat: HOME.latitude, lng: HOME.longitude });
    const fee = calculateDeliveryFee(km);
    const total = `${(6 + fee).toFixed(2)} TND`;
    expect(
      within(screen.getByTestId('checkout-fee-line')).getByText(`${fee.toFixed(2)} TND`),
    ).toBeTruthy();
    expect(within(screen.getByTestId('checkout-total-line')).getByText(total)).toBeTruthy();
    expect(screen.getByText(confirmLabel(total))).toBeTruthy();
    expect(
      screen.getByText(en.checkout.distanceFromMerchant.replace('{{distance}}', km.toFixed(1))),
    ).toBeTruthy();

    fireEvent.press(screen.getByText(confirmLabel(total)));
    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({
      deliveryMode: 'delivery',
      paymentMethod: 'pay_on_delivery',
    });
  });

  it('says the driver is paid, and the shop again after switching back', async () => {
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    expect(screen.getByText(en.checkout.cashOnDelivery)).toBeTruthy();
    expect(screen.getByText(en.checkout.payDriverAtDoor)).toBeTruthy();

    fireEvent.press(screen.getByTestId('checkout-pickup'));
    expect(screen.getByText(en.checkout.payShopDirectly)).toBeTruthy();
    expect(screen.queryByTestId('checkout-fee-line')).toBeNull();
    expect(screen.getByText(confirmLabel('6.00 TND'))).toBeTruthy();
  });
});

describe('checkout - delivery switched off on the server (FEATURE_DELIVERY_ORDERS)', () => {
  it('offers pickup only, says delivery is not available, and orders as pickup', async () => {
    mockFlags.deliveryOrders = false;
    await openCheckout();

    expect(screen.queryByTestId('checkout-delivery')).toBeNull();
    expect(screen.getByText(en.checkout.deliveryUnavailable)).toBeTruthy();
    expect(isChecked('checkout-pickup')).toBe(true);

    fireEvent.press(screen.getByText(confirmLabel('6.00 TND')));
    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({
      deliveryMode: 'pickup',
      paymentMethod: 'cash_on_pickup',
    });
  });

  it('walks a delivery choice back to pickup when the switch goes off mid-checkout', async () => {
    await openCheckout();
    fireEvent.press(screen.getByTestId('checkout-delivery'));
    expect(screen.getByText(en.checkout.cashOnDelivery)).toBeTruthy();

    mockFlags.deliveryOrders = false;
    rerenderCheckout();

    await waitFor(() => expect(isChecked('checkout-pickup')).toBe(true));
    expect(screen.queryByTestId('checkout-delivery')).toBeNull();
    expect(screen.queryByTestId('checkout-fee-line')).toBeNull();
    expect(screen.getByText(en.checkout.payShopDirectly)).toBeTruthy();
    expect(screen.getByText(confirmLabel('6.00 TND'))).toBeTruthy();
  });

  it('shows no note while delivery is on', async () => {
    await openCheckout();

    expect(screen.getByTestId('checkout-delivery')).toBeTruthy();
    expect(screen.queryByText(en.checkout.deliveryUnavailable)).toBeNull();
  });
});

describe('checkout - setting the delivery point', () => {
  /** About 1.5 km east of the shop. */
  const DOOR = { latitude: 36.8008, longitude: 10.1987 };

  const dragMapTo = (to: { latitude: number; longitude: number }) => {
    const map = screen.getByTestId('checkout-map');
    fireEvent(map, 'panDrag');
    fireEvent(map, 'regionChangeComplete', { ...to, latitudeDelta: 0.005, longitudeDelta: 0.005 });
  };

  it('says location is off when it is refused, and waits for the user to set the point', async () => {
    jest.mocked(check).mockResolvedValue('denied');
    jest.mocked(request).mockResolvedValue('denied');
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    const status = await screen.findByText(en.checkout.locationOff);
    expect(status).toBeTruthy();
    expect(screen.getByText(en.checkout.useMyLocation)).toBeTruthy();
    expect(screen.getByTestId('checkout-map')).toBeTruthy();
    const confirm = screen.getByTestId('checkout-confirm');
    expect(within(confirm).getByText(en.checkout.setDeliveryPoint)).toBeTruthy();
    expect(confirm.props['accessibilityState']).toMatchObject({ disabled: true });
  });

  it('asks again when the user taps "use my location" after refusing', async () => {
    jest.mocked(check).mockResolvedValue('denied');
    jest.mocked(request).mockResolvedValueOnce('denied').mockResolvedValue('granted');
    mockFix.current = async () => HOME;
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    fireEvent.press(await screen.findByTestId('checkout-locate-action'));

    expect(await screen.findByTestId('checkout-delivery-address')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('offers the settings when only they can allow location', async () => {
    jest.mocked(check).mockResolvedValue('blocked');
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    fireEvent.press(await screen.findByText(en.checkout.openSettings));

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it('says no location was found when GPS gives up, and offers to try again', async () => {
    mockFix.current = () => Promise.reject({ code: 3, message: 'timeout' });
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    expect(await screen.findByText(en.checkout.locationNotFound)).toBeTruthy();
    expect(screen.getByText(en.common.tryAgain)).toBeTruthy();
  });

  it('prices and orders to the point the user dragged the map to', async () => {
    jest.mocked(check).mockResolvedValue('denied');
    jest.mocked(request).mockResolvedValue('denied');
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByText(en.checkout.locationOff);
    dragMapTo(DOOR);

    const km = haversineKm(SHOP, { lat: DOOR.latitude, lng: DOOR.longitude });
    const total = `${(6 + calculateDeliveryFee(km)).toFixed(2)} TND`;
    fireEvent.press(await screen.findByText(confirmLabel(total)));

    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({
      deliveryMode: 'delivery',
      deliveryAddress: { coordinates: { lat: DOOR.latitude, lng: DOOR.longitude } },
    });
  });

  it('takes a short drag as the delivery point, a few metres from where it opened', async () => {
    jest.mocked(check).mockResolvedValue('denied');
    jest.mocked(request).mockResolvedValue('denied');
    await openCheckout();
    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByText(en.checkout.locationOff);

    // About 5 m: too close to tell from the map settling, so the drag says it.
    dragMapTo({ latitude: SHOP.lat + 0.00005, longitude: SHOP.lng });

    expect(await screen.findByTestId('checkout-delivery-address')).toBeTruthy();
  });

  it('does not take the map settling where it opened as the delivery point', async () => {
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    // No stored location: the map opens on the shop.
    fireEvent(screen.getByTestId('checkout-map'), 'regionChangeComplete', {
      latitude: SHOP.lat,
      longitude: SHOP.lng,
      latitudeDelta: 0.005,
      longitudeDelta: 0.005,
    });

    expect(screen.queryByTestId('checkout-delivery-address')).toBeNull();
    expect(
      within(screen.getByTestId('checkout-confirm')).getByText(en.checkout.waitingForLocation),
    ).toBeTruthy();
  });

  it("keeps the user's point when GPS answers after they moved the map", async () => {
    let answer: (fix: { latitude: number; longitude: number }) => void = () => undefined;
    mockFix.current = () =>
      new Promise(resolve => {
        answer = resolve;
      });
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByTestId('checkout-delivery-status');
    dragMapTo(DOOR);
    await act(async () => answer(HOME));

    // The map stays where the user put it.
    expect(mockAnimateToRegion).not.toHaveBeenCalled();
    const km = haversineKm(SHOP, { lat: DOOR.latitude, lng: DOOR.longitude });
    expect(
      screen.getByText(en.checkout.distanceFromMerchant.replace('{{distance}}', km.toFixed(1))),
    ).toBeTruthy();
  });
});

describe('checkout - the delivery address sent', () => {
  const A = { latitude: 36.8008, longitude: 10.1987 };
  const B = { latitude: 36.8108, longitude: 10.1987 };
  const SLOW = { timeout: 3000 };

  function deferredAddress() {
    let resolve: (street: string) => void = () => undefined;
    const promise = new Promise<{ formattedAddress: string }>(r => {
      resolve = street => r({ formattedAddress: street });
    });
    return { promise, resolve };
  }

  const settleAt = (to: { latitude: number; longitude: number }) => {
    const map = screen.getByTestId('checkout-map');
    fireEvent(map, 'panDrag');
    fireEvent(map, 'regionChangeComplete', { ...to, latitudeDelta: 0.005, longitudeDelta: 0.005 });
  };

  async function deliveryWithLocationOff() {
    jest.mocked(check).mockResolvedValue('denied');
    jest.mocked(request).mockResolvedValue('denied');
    await openCheckout();
    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByText(en.checkout.locationOff);
  }

  it('asks for no location at all while pickup is chosen', async () => {
    const { getCurrentPositionOnce } = jest.requireMock(
      '@/services/location/getCurrentPositionOnce',
    );
    await openCheckout();

    expect(check).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(getCurrentPositionOnce).not.toHaveBeenCalled();
  });

  it('clears the old street the moment the point moves', async () => {
    await deliveryWithLocationOff();
    settleAt(A);
    await screen.findByText('12 Rue de Marseille, Tunis', {}, SLOW);

    jest
      .mocked(nearbyOffersService.reverseGeocode)
      .mockImplementation(() => new Promise(() => undefined));
    settleAt(B);

    expect(screen.queryByText('12 Rue de Marseille, Tunis')).toBeNull();
  });

  it('drops a street that answers for a point the user has left', async () => {
    const forA = deferredAddress();
    jest
      .mocked(nearbyOffersService.reverseGeocode)
      .mockImplementationOnce(() => forA.promise as never)
      .mockResolvedValueOnce({ formattedAddress: 'Rue B' } as never);
    await deliveryWithLocationOff();

    settleAt(A);
    await waitFor(() => expect(nearbyOffersService.reverseGeocode).toHaveBeenCalledTimes(1), SLOW);
    settleAt(B);
    await screen.findByText('Rue B', {}, SLOW);
    await act(async () => forA.resolve('Rue A'));

    expect(screen.queryByText('Rue A')).toBeNull();
    expect(screen.getByText('Rue B')).toBeTruthy();
  });

  it('sends the same address again when the order is retried for the same point', async () => {
    await deliveryWithLocationOff();
    settleAt(A);

    // Confirmed before the street is known: the coordinates stand in for it.
    const total = await screen.findByText(new RegExp(en.checkout.confirmOrder));
    fireEvent.press(total);
    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    await screen.findByText('12 Rue de Marseille, Tunis', {}, SLOW);

    fireEvent.press(screen.getByText(new RegExp(en.checkout.confirmOrder)));
    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(2));

    const first = mockCreateOrder.mock.calls[0]?.[0].deliveryAddress;
    const retry = mockCreateOrder.mock.calls[1]?.[0].deliveryAddress;
    expect(first.city).toBe('36.80080, 10.19870');
    expect(retry).toEqual(first);
  });

  it('opens the map on the city, not at 0,0, when the shop has half a location', async () => {
    const shop = makeOffer().establishmentId as unknown as Record<string, unknown>;
    const address = shop['address'] as Record<string, unknown>;
    mockOffer.current = Promise.resolve(
      liveOffer({
        establishmentId: {
          ...shop,
          address: { ...address, coordinates: { type: 'Point', coordinates: [] } },
        } as never,
      }),
    );
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    expect(screen.getByTestId('checkout-map').props['initialRegion']).toMatchObject({
      latitude: 36.8065,
      longitude: 10.1815,
    });
  });

  it('forgets a drag the previous map was in the middle of', async () => {
    await deliveryWithLocationOff();
    fireEvent(screen.getByTestId('checkout-map'), 'panDrag');

    fireEvent.press(screen.getByTestId('checkout-pickup'));
    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByText(en.checkout.locationOff);
    // The new map settling where it opened is not the user's choice.
    fireEvent(screen.getByTestId('checkout-map'), 'regionChangeComplete', {
      latitude: 36.8008,
      longitude: 10.1817,
      latitudeDelta: 0.005,
      longitudeDelta: 0.005,
    });

    expect(screen.queryByTestId('checkout-delivery-address')).toBeNull();
  });

  it('holds the map still while the order is being placed', async () => {
    await deliveryWithLocationOff();
    settleAt(A);
    expect(screen.getByTestId('checkout-map').props['scrollEnabled']).toBe(true);

    mockOrderState.isLoading = true;
    rerenderCheckout();

    const map = screen.getByTestId('checkout-map');
    expect(map.props['scrollEnabled']).toBe(false);
    expect(map.props['zoomEnabled']).toBe(false);
  });
});

describe('checkout design C - payment', () => {
  it('shows cash as a plain statement and no online row when the server has it off', async () => {
    await openCheckout();

    expect(screen.queryByTestId('checkout-pay-online')).toBeNull();
    const cash = screen.getByTestId('checkout-pay-cash');
    expect(cash.props['accessibilityRole']).not.toBe('radio');
  });

  it('lets the user choose online when the server allows it, and orders with it', async () => {
    mockFlags.onlinePayment = true;
    await openCheckout();

    expect(isChecked('checkout-pay-cash')).toBe(true);
    fireEvent.press(screen.getByTestId('checkout-pay-online'));
    expect(isChecked('checkout-pay-online')).toBe(true);
    expect(isChecked('checkout-pay-cash')).toBe(false);

    fireEvent.press(screen.getByText(confirmLabel('6.00 TND')));
    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({ paymentMethod: 'online' });
  });
});

describe('checkout design C - feedback', () => {
  it('ticks only when a choice actually changes', async () => {
    mockFlags.onlinePayment = true;
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-pickup'));
    fireEvent.press(screen.getByTestId('checkout-pay-cash'));
    expect(hapticMock).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    fireEvent.press(screen.getByTestId('checkout-pay-online'));
    expect(hapticMock).toHaveBeenCalledTimes(2);
    expect(hapticMock).toHaveBeenNthCalledWith(1, 'selection');
    expect(hapticMock).toHaveBeenNthCalledWith(2, 'selection');
  });

  it('puts a refusal right above the button, in the footer, and refreshes the offer', async () => {
    const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
    mockOffer.current = Promise.resolve(
      liveOffer({ availableFrom: at(-180), availableUntil: at(-1) }),
    );
    await openCheckout();

    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });

    const footer = screen.getByTestId('checkout-footer');
    expect(within(footer).getByTestId('checkout-error')).toBeTruthy();
    expect(within(footer).getByText(en.checkout.offerExpired)).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: offerDetailQueryKey('offer-1') });
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });
});

describe('checkout design C - type and motion', () => {
  it('sets the store name as the screen title, the price large and the button as a button', async () => {
    await openCheckout();

    expect(styleOf('Boulangerie du Lac')).toMatchObject(role.screenTitle);
    expect(fontOf('Boulangerie du Lac')).toBe(BUNDLED_FACES.heading);
    // The sheet's price comes first; the receipt repeats it as a plain price.
    const [sheetPrice] = screen.getAllByText('6.00 TND');
    expect(StyleSheet.flatten(sheetPrice?.props['style'])).toMatchObject(role.priceLarge);
    const totalLine = within(screen.getByTestId('checkout-total-line'));
    expect(StyleSheet.flatten(totalLine.getByText('6.00 TND').props['style'])).toMatchObject(
      role.price,
    );
    expect(styleOf(confirmLabel('6.00 TND'))).toMatchObject(role.button);
    expect(fontOf(confirmLabel('6.00 TND'))).toBe(BUNDLED_FACES.latin.semibold);
  });

  // The type is the roles' (DESIGN.md §3.4): a font, size, weight or line
  // height in the screen's styles would override the role and drift.
  it('keeps layout and colour only in its styles, no type of their own', () => {
    const { styles } = jest.requireActual<typeof import('../CheckoutScreen.styles')>(
      '../CheckoutScreen.styles',
    );
    for (const [name, style] of Object.entries(styles)) {
      for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight']) {
        expect([name, key, key in (StyleSheet.flatten(style) ?? {})]).toEqual([name, key, false]);
      }
    }
  });

  it('sets a store name in Arabic script in Noto Sans Arabic in the English app', async () => {
    const shop = makeOffer().establishmentId as unknown as Record<string, unknown>;
    mockOffer.current = Promise.resolve(
      liveOffer({ establishmentId: { ...shop, name: 'مخبزة البحيرة' } as never }),
    );
    await openCheckout();

    expect(fontOf('مخبزة البحيرة')).toBe(BUNDLED_FACES.arabic.bold);
    expect(styleOf('مخبزة البحيرة').fontSize).toBe(role.screenTitle.fontSize);
    expect(fontOf(confirmLabel('6.00 TND'))).toBe(BUNDLED_FACES.latin.semibold);
  });

  it('shows the bag already in place with reduced motion', async () => {
    mockReduceMotion.current = true;
    await openCheckout();

    const bag = StyleSheet.flatten(screen.getByTestId('checkout-hero-bag').props['style']);
    expect(bag.opacity).toBe(1);
  });

  it('starts the bag out of view so it can drop in', async () => {
    jest.useFakeTimers();
    try {
      await openCheckout();
      const bag = StyleSheet.flatten(screen.getByTestId('checkout-hero-bag').props['style']);
      expect(bag.opacity).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('checkout design C - the status bar (DESIGN.md §19-E48)', () => {
  const setOptions = navigation.setOptions as jest.Mock;
  const band = () =>
    StyleSheet.flatten(
      screen.getByTestId('status-bar-protection', { includeHiddenElements: true }).props['style'],
    ) as Record<string, unknown>;
  const scrollTo = (y: number) =>
    fireEvent.scroll(screen.getByTestId('checkout-scroll'), {
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: 2000 },
        layoutMeasurement: { width: 390, height: 800 },
      },
    });

  it('draws the band over the bar in the sheet white, clear over the hero', async () => {
    await openCheckout();
    expect(band()).toMatchObject({ backgroundColor: '#FFFFFF', opacity: 0 });
  });

  it('sets dark icons once - both the pale hero and the sheet are light - and not per frame', async () => {
    await openCheckout();
    expect(setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);
    setOptions.mockClear();

    // No inset in this suite: the sheet (170 - 32) reaches the bar at 138.
    [40, 137, 138, 600, 0].forEach(scrollTo);
    expect(setOptions).not.toHaveBeenCalled();
  });

  it('keeps the round close button on the hero', async () => {
    await openCheckout();
    expect(screen.getByTestId('checkout-close')).toBeTruthy();
  });
});

describe('checkout design C - the rest of each state', () => {
  it('keeps a way out while the offer loads, with no navigator header', () => {
    mockOffer.current = new Promise(() => undefined);
    renderCheckout();

    fireEvent.press(screen.getByTestId('checkout-skeleton-close'));

    expect(goBack).toHaveBeenCalledTimes(1);
  });

  it('holds the fee when the point is known but the shop has no coordinates', async () => {
    // The shop as a bare id: no distance, so no fee the backend would charge.
    mockOffer.current = Promise.resolve(liveOffer({ establishmentId: 'establishment-1' as never }));
    mockFix.current = async () => HOME;
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByTestId('checkout-delivery-address');

    expect(
      within(screen.getByTestId('checkout-fee-line')).getByText(en.checkout.calculatingFee),
    ).toBeTruthy();
    expect(screen.queryByText('0.00 TND')).toBeNull();
    expect(screen.getByTestId('checkout-confirm').props['accessibilityState']).toMatchObject({
      disabled: true,
    });
  });

  it('cannot be closed or confirmed again while the order is being placed', async () => {
    mockOrderState.isLoading = true;
    await openCheckout();

    const confirm = screen.getByTestId('checkout-confirm');
    expect(within(confirm).getByText(en.checkout.placingOrder)).toBeTruthy();
    expect(confirm.props['accessibilityState']).toMatchObject({ disabled: true, busy: true });

    fireEvent.press(screen.getByTestId('checkout-close'));
    fireEvent.press(confirm);
    expect(goBack).not.toHaveBeenCalled();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('shows the server refusal in the footer, above the button', async () => {
    mockOrderState.error = 'Only 1 bag left';
    await openCheckout();

    const footer = screen.getByTestId('checkout-footer');
    expect(within(footer).getByText('Only 1 bag left')).toBeTruthy();
  });

  it('names tomorrow when the pickup opens tomorrow', async () => {
    // Tomorrow at 10:00 in Tunis, the calendar the screen reads. Built from the
    // test machine's own calendar it failed whenever the two disagree on the
    // date: 23:00-24:00 UTC on a UTC runner.
    const [month, day, year] = new Date(Date.now() + 86_400_000)
      .toLocaleDateString('en-US', { timeZone: 'Africa/Tunis' })
      .split('/');
    const opens = new Date(
      `${year}-${month?.padStart(2, '0')}-${day?.padStart(2, '0')}T10:00:00+01:00`,
    );
    mockOffer.current = Promise.resolve(
      liveOffer({
        availableFrom: opens.toISOString(),
        availableUntil: new Date(opens.getTime() + 4 * 3_600_000).toISOString(),
      }),
    );
    await openCheckout();

    expect(screen.getByTestId('checkout-slot').props['children']).toBe(
      `${en.offers.pickupDayTomorrow} · 14:00 - 16:00`,
    );
  });

  it('says today from Tunis midnight with checkout still open', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-28T22:59:30.000Z') }); // 23:59:30 in Tunis
    try {
      mockOffer.current = Promise.resolve(
        liveOffer({
          availableFrom: '2026-10-28T23:00:00.000Z', // 00:00 on the 29th in Tunis
          availableUntil: '2026-10-29T20:00:00.000Z',
        }),
      );
      await openCheckout();
      expect(screen.getByTestId('checkout-slot').props['children']).toBe(
        `${en.offers.pickupDayTomorrow} · 14:00 - 16:00`,
      );

      act(() => {
        jest.advanceTimersByTime(60_000);
      });

      expect(screen.getByTestId('checkout-slot').props['children']).toBe(
        `${en.offers.pickupDayToday} · 14:00 - 16:00`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('says only the day when the offer has no pickup times', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ pickupTimeSlots: [] }));
    await openCheckout();

    expect(screen.getByTestId('checkout-slot').props['children']).toBe(en.offers.pickupDayToday);
  });
});

describe('checkout design C - Arabic', () => {
  const families = () =>
    screen
      .getAllByText(/.+/)
      .map(node => String(StyleSheet.flatten(node.props['style'])?.fontFamily ?? ''));

  afterEach(async () => {
    resetAppDirectionForTests();
    await i18n.changeLanguage('en');
  });

  it('uses Latin faces in English, so the check below can see them', async () => {
    await openCheckout();
    expect(families().some(f => f.startsWith('Inter-'))).toBe(true);
  });

  it('says in Arabic that location is off, with its action', async () => {
    jest.mocked(check).mockResolvedValue('blocked');
    await i18n.changeLanguage('ar');
    renderCheckout();
    await screen.findByTestId('checkout-confirm');

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    expect(await screen.findByText(ar.checkout.locationOff)).toBeTruthy();
    expect(screen.getByText(ar.checkout.openSettings)).toBeTruthy();
  });

  it('says in Arabic that the offer is gone, and where to go', async () => {
    mockOffer.current = Promise.reject(Object.assign(new Error('Not found'), { httpStatus: 404 }));
    await i18n.changeLanguage('ar');
    renderCheckout();

    expect(await screen.findByText(ar.checkout.offerGoneTitle)).toBeTruthy();
    expect(screen.getByText(ar.checkout.offerGoneBody)).toBeTruthy();
    expect(screen.getByText(ar.checkout.seeOtherOffers)).toBeTruthy();
  });

  it('sets every bundled text in Noto Sans Arabic when the app is in Arabic', async () => {
    setAppDirection('rtl');
    await i18n.changeLanguage('ar');
    await openCheckout();

    expect(fontOf(`${ar.checkout.confirmOrder} · 6.00 TND`)).toBe(BUNDLED_FACES.arabic.semibold);
    const latin = [...Object.values(BUNDLED_FACES.latin), BUNDLED_FACES.heading] as string[];
    expect(families().filter(f => latin.includes(f))).toEqual([]);
  });
});

describe('checkout - a location that is only approximate, or not available', () => {
  it('moves the map near the user but leaves the point to them (Precise off)', async () => {
    jest.mocked(checkLocationAccuracy).mockResolvedValue('reduced');
    mockFix.current = async () => HOME;
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    expect(await screen.findByText(en.checkout.locationApproximate)).toBeTruthy();
    // iOS: a tap asks for temporary full accuracy, for this session.
    expect(screen.getByTestId('checkout-locate-action')).toHaveTextContent(
      en.checkout.usePreciseLocation,
    );
    await waitFor(() => expect(mockAnimateToRegion).toHaveBeenCalled());
    const confirm = screen.getByTestId('checkout-confirm');
    expect(within(confirm).getByText(en.checkout.setDeliveryPoint)).toBeTruthy();
    expect(confirm.props['accessibilityState']).toMatchObject({ disabled: true });
    // Never asked without the tap.
    expect(requestLocationAccuracy).not.toHaveBeenCalled();
  });

  it('asks iOS for temporary full accuracy on the tap, and takes the fix once it is granted', async () => {
    jest.mocked(checkLocationAccuracy).mockResolvedValue('reduced');
    mockFix.current = async () => HOME;
    await openCheckout();
    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByText(en.checkout.locationApproximate);

    fireEvent.press(screen.getByTestId('checkout-locate-action'));

    await waitFor(() =>
      expect(requestLocationAccuracy).toHaveBeenCalledWith({ purposeKey: 'PreciseDeliveryPoint' }),
    );
    await waitFor(() =>
      expect(screen.queryByText(en.checkout.locationApproximate)).not.toBeOnTheScreen(),
    );
    expect(
      within(screen.getByTestId('checkout-confirm')).queryByText(en.checkout.setDeliveryPoint),
    ).toBeNull();
  });

  it('stays approximate when the user keeps Precise off at the prompt', async () => {
    jest.mocked(checkLocationAccuracy).mockResolvedValue('reduced');
    jest.mocked(requestLocationAccuracy).mockResolvedValue('reduced');
    mockFix.current = async () => HOME;
    await openCheckout();
    fireEvent.press(screen.getByTestId('checkout-delivery'));
    await screen.findByText(en.checkout.locationApproximate);

    fireEvent.press(screen.getByTestId('checkout-locate-action'));

    await waitFor(() => expect(requestLocationAccuracy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(en.checkout.locationApproximate)).toBeTruthy();
    const confirm = screen.getByTestId('checkout-confirm');
    expect(within(confirm).getByText(en.checkout.setDeliveryPoint)).toBeTruthy();
  });

  it('says location is off for the whole phone, and offers to turn it on', async () => {
    jest.mocked(isLocationEnabled).mockResolvedValue(false);
    mockFix.current = async () => HOME;
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    expect(await screen.findByText(en.checkout.locationServicesOff)).toBeTruthy();
    expect(screen.getByTestId('checkout-locate-action')).toHaveTextContent(
      en.checkout.turnOnLocation,
    );
    expect(mockAnimateToRegion).not.toHaveBeenCalled();
  });

  it('offers the precise upgrade prompt on Android (Approximate chosen)', async () => {
    const select = jest
      .spyOn(Platform, 'select')
      .mockImplementation(
        (spec: Record<string, unknown>) =>
          ('android' in spec ? spec['android'] : spec['default']) as never,
      );
    jest.mocked(checkMultiple).mockResolvedValue({
      'android.permission.ACCESS_FINE_LOCATION': 'denied',
      'android.permission.ACCESS_COARSE_LOCATION': 'granted',
    } as never);
    mockFix.current = async () => HOME;
    try {
      await openCheckout();
      fireEvent.press(screen.getByTestId('checkout-delivery'));

      expect(await screen.findByText(en.checkout.locationApproximate)).toBeTruthy();
      expect(screen.getByTestId('checkout-locate-action')).toHaveTextContent(
        en.checkout.usePreciseLocation,
      );
    } finally {
      select.mockRestore();
    }
  });

  it('says location is not available on the phone, and offers no action', async () => {
    jest.mocked(check).mockResolvedValue('unavailable');
    await openCheckout();

    fireEvent.press(screen.getByTestId('checkout-delivery'));

    expect(await screen.findByText(en.checkout.locationRestricted)).toBeTruthy();
    expect(screen.queryByTestId('checkout-locate-action')).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('words both in Arabic', async () => {
    jest.mocked(check).mockResolvedValue('unavailable');
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    try {
      await openCheckout();
      fireEvent.press(screen.getByTestId('checkout-delivery'));
      expect(await screen.findByText(ar.checkout.locationRestricted)).toBeTruthy();
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });
});

/** Checkout opened for `quantity` bags. */
function renderBags(quantity: number) {
  const bags = { ...route, params: { offerId: 'offer-1', quantity } } as typeof route;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <CheckoutScreen navigation={navigation} route={bags} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('checkout - confirming against the offer as it is now', () => {
  it('refuses an offer that sold out since offer details showed it', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 0, isSoldOut: true }));
    renderCheckout(liveOffer({ availableQuantity: 4 }));
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(2),
    );

    fireEvent.press(screen.getByTestId('checkout-confirm'));

    expect(await screen.findByText(en.checkout.offerSoldOut)).toBeTruthy();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('says how many bags are left when fewer than chosen, and holds confirm', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 1 }));
    renderBags(2);

    const notice = await screen.findByTestId('checkout-stock');
    expect(within(notice).getByText('Only 1 bag is left.')).toBeTruthy();
    expect(screen.getByTestId('checkout-stock-action')).toHaveTextContent('Take the last one');
    expect(screen.getByTestId('checkout-confirm').props['accessibilityState']).toMatchObject({
      disabled: true,
    });

    // Tapped anyway (twice): no order the server would refuse.
    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('takes the bags left on a tap, and orders that many without losing the rest of checkout', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 2 }));
    renderBags(3);
    await screen.findByTestId('checkout-stock');
    expect(screen.getByText('Only 2 bags are left.')).toBeTruthy();

    fireEvent.press(screen.getByTestId('checkout-stock-action'));

    expect(screen.queryByTestId('checkout-stock')).toBeNull();
    expect(screen.getByText(/× 2$/)).toBeTruthy();
    expect(hapticMock).toHaveBeenCalledWith('selection');
    fireEvent.press(screen.getByTestId('checkout-confirm'));
    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
    expect(mockCreateOrder.mock.calls[0]?.[0]).toMatchObject({
      items: [{ offerId: 'offer-1', quantity: 2 }],
    });
  });

  it('offers the way back to other offers when none are left', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 0, isSoldOut: false }));
    await openCheckout();

    const notice = await screen.findByTestId('checkout-stock');
    expect(within(notice).getByText(en.checkout.offerSoldOut)).toBeTruthy();
    fireEvent.press(screen.getByTestId('checkout-stock-action'));

    expect(dispatch).toHaveBeenCalledWith(StackActions.popTo('MainTabs', { screen: 'Home' }));
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('notices bags taken by someone else while checkout is open', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 3 }));
    renderBags(2);
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(1),
    );
    expect(screen.queryByTestId('checkout-stock')).toBeNull();

    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 1 }));
    await act(async () => {
      await client?.refetchQueries({ queryKey: offerDetailQueryKey('offer-1') });
    });

    expect(await screen.findByText('Only 1 bag is left.')).toBeTruthy();
    expect(screen.getByTestId('checkout-confirm').props['accessibilityState']).toMatchObject({
      disabled: true,
    });
  });

  it('fetches the offer again when the order is refused, so the footer shows what is left', async () => {
    await openCheckout();
    await waitFor(() => expect(offersService.getOfferById).toHaveBeenCalledTimes(1));
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 0, isSoldOut: true }));

    await act(async () => {
      mockOrderOptions.current.onError?.(new Error('INSUFFICIENT_STOCK'));
    });

    await waitFor(() => expect(offersService.getOfferById).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('checkout-stock')).toBeTruthy();
  });

  it('words the bags left with the Arabic dual', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 2 }));
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    try {
      renderBags(3);
      expect(await screen.findByText(ar.checkout.onlyBagsLeft_two)).toBeTruthy();
      expect(screen.getByTestId('checkout-stock-action')).toHaveTextContent(
        ar.checkout.takeBagsLeft_two,
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it("does not confirm on offer details' copy before this open's own fetch is in", async () => {
    mockOffer.current = new Promise(() => undefined);
    renderCheckout(liveOffer());
    await screen.findByTestId('checkout-confirm');

    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });

    expect(screen.getByText(en.checkout.offerNotLoaded)).toBeTruthy();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('refuses an offer with no bags left even when it is not flagged sold out', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 0, isSoldOut: false }));
    await openCheckout();
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(1),
    );

    fireEvent.press(screen.getByTestId('checkout-confirm'));

    expect(await screen.findByText(en.checkout.offerSoldOut)).toBeTruthy();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it.each([
    ['sold_out', en.checkout.offerSoldOut],
    ['expired', en.checkout.offerExpired],
    ['cancelled', en.checkout.offerGoneTitle],
    ['suspended', en.checkout.offerGoneTitle],
    ['draft', en.checkout.offerGoneTitle],
  ] as const)('refuses an offer the API still returns as %s', async (status, message) => {
    mockOffer.current = Promise.resolve(liveOffer({ status, availableQuantity: 3 } as never));
    await openCheckout();
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(1),
    );

    fireEvent.press(screen.getByTestId('checkout-confirm'));

    expect(await screen.findByText(message)).toBeTruthy();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it("does not confirm on offer details' copy when this open's fetch failed", async () => {
    const serverError = Object.assign(new Error('x'), { httpStatus: 503 });
    jest.mocked(offersService.getOfferById).mockImplementation(() => Promise.reject(serverError));
    renderCheckout(liveOffer({ availableQuantity: 4 }));
    await waitFor(
      () =>
        expect(
          client?.getQueryState(offerDetailQueryKey('offer-1'))?.errorUpdateCount,
        ).toBeGreaterThan(0),
      { timeout: 10_000 },
    );

    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });

    expect(screen.getByText(en.checkout.offerNotLoaded)).toBeTruthy();
    expect(mockCreateOrder).not.toHaveBeenCalled();
    jest.mocked(offersService.getOfferById).mockImplementation(() => mockOffer.current);
  });

  it('joins the fetch already running instead of starting it over on every tap', async () => {
    mockOffer.current = new Promise(() => undefined);
    renderCheckout(liveOffer());
    await screen.findByTestId('checkout-confirm');
    await waitFor(() => expect(offersService.getOfferById).toHaveBeenCalledTimes(1));

    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('checkout-confirm'));
    });

    expect(offersService.getOfferById).toHaveBeenCalledTimes(1);
  });

  // Asked at checkout entry, nobody has confirmed anything yet: the number is
  // saved and the review stays on screen.
  it('places no order when the number was asked for at checkout entry', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 3 }));
    renderBags(2);
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(1),
    );

    await act(async () => {
      await mockVerification.current.onVerificationComplete?.();
    });

    expect(mockClosePhoneSheet).toHaveBeenCalledTimes(1);
    expect(mockCreateOrder).not.toHaveBeenCalled();
    expect(screen.getByTestId('checkout-confirm')).toBeTruthy();
  });

  // An order refused for the number confirms on its own, with no tap on a
  // disabled button: the stock check in the handler is what stops it.
  it('places no order after phone verification when fewer bags are left', async () => {
    mockOrderState.orderWaiting = true;
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 1 }));
    renderBags(2);
    await screen.findByTestId('checkout-stock');

    await act(async () => {
      await mockVerification.current.onVerificationComplete?.();
    });

    expect(mockCreateOrder).not.toHaveBeenCalled();
    // The footer already says what to do; no second message on top of it.
    expect(screen.queryByText(en.checkout.orderFailed)).toBeNull();
  });

  it('places the order after phone verification when the bags are there', async () => {
    mockOrderState.orderWaiting = true;
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 3 }));
    renderBags(2);
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(1),
    );

    await act(async () => {
      await mockVerification.current.onVerificationComplete?.();
    });

    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
  });

  it('places the order once the fresh offer has the bags', async () => {
    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 3 }));
    renderCheckout(liveOffer({ availableQuantity: 0, isSoldOut: true }));
    await waitFor(() =>
      expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.dataUpdateCount).toBe(2),
    );

    fireEvent.press(screen.getByTestId('checkout-confirm'));

    await waitFor(() => expect(mockCreateOrder).toHaveBeenCalledTimes(1));
  });
});

describe('checkout - stock after the order', () => {
  it('refreshes the bags left everywhere when the online payment answers', async () => {
    await openCheckout();
    client?.setQueryData([...NEARBY_OFFERS_QUERY_ROOT, 'offers', null], []);
    act(() =>
      mockOrderOptions.current.onSuccess?.({
        _id: 'order-1',
        orderNumber: 'A1',
        pricing: {},
        payUrl: 'https://pay.example/1',
      }),
    );

    act(() => mockSheet.current.onResult?.('closed'));

    expect(
      client?.getQueryState([...NEARBY_OFFERS_QUERY_ROOT, 'offers', null])?.isInvalidated,
    ).toBe(true);
    expect(dispatch).toHaveBeenCalled();
  });

  it('keeps the payment open when the offer is gone meanwhile (the last bag was this one)', async () => {
    await openCheckout();
    act(() =>
      mockOrderOptions.current.onSuccess?.({
        _id: 'order-1',
        orderNumber: 'A1',
        pricing: {},
        payUrl: 'https://pay.example/1',
      }),
    );
    const gone = Object.assign(new Error('x'), { httpStatus: 404 });
    jest.mocked(offersService.getOfferById).mockImplementation(() => Promise.reject(gone));
    await act(async () => {
      await client?.refetchQueries({ queryKey: offerDetailQueryKey('offer-1') });
    });
    // The screen hears of the error on the next tick, after the query has it.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(client?.getQueryState(offerDetailQueryKey('offer-1'))?.status).toBe('error');
    expect(screen.queryByTestId('checkout-offer-gone')).toBeNull();
    expect(screen.getByTestId('checkout-confirm')).toBeTruthy();
    jest.mocked(offersService.getOfferById).mockImplementation(() => mockOffer.current);
  });

  it('does not call the order this user just placed sold out (it took the last bag)', async () => {
    await openCheckout();
    act(() =>
      mockOrderOptions.current.onSuccess?.({
        _id: 'order-1',
        orderNumber: 'A1',
        pricing: {},
        payUrl: 'https://pay.example/1',
      }),
    );

    mockOffer.current = Promise.resolve(liveOffer({ availableQuantity: 0, isSoldOut: true }));
    await act(async () => {
      await client?.refetchQueries({ queryKey: offerDetailQueryKey('offer-1') });
    });

    // The screen hears of the new data on the next tick, after the query has it.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(client?.getQueryData(offerDetailQueryKey('offer-1'))).toMatchObject({
      isSoldOut: true,
    });
    expect(screen.queryByTestId('checkout-stock')).toBeNull();
  });

  it('refreshes the bags left on Search as well as the offer itself', async () => {
    await openCheckout();
    client?.setQueryData([...NEARBY_OFFERS_QUERY_ROOT, 'offers', null], []);

    act(() =>
      mockOrderOptions.current.onSuccess?.({ _id: 'order-1', orderNumber: 'A1', pricing: {} }),
    );

    expect(
      client?.getQueryState([...NEARBY_OFFERS_QUERY_ROOT, 'offers', null])?.isInvalidated,
    ).toBe(true);
  });
});
