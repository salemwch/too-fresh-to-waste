/**
 * CheckoutScreen, design C (DESIGN.md §19-E44).
 *
 * What the redesign changed in what the user is told and asked: what is being
 * bought first, the fee and total held at "Calculating…" until the delivery
 * point is known (§16), who receives the cash, the online row only when the
 * server allows it, a light tick only for a real change, the error right above
 * the button, and the store name's face in Arabic.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import i18n from 'i18next';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { typographyTokens } from '@/design-system/tokens/typography';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import { makeOffer } from '@/test-utils/fixtures/offer';
import { haversineKm } from '@/utils/geo';
import { haptic } from '@/utils/haptics';
import { calculateDeliveryFee } from '@foodwaste/shared';

import { CheckoutScreen } from '../CheckoutScreen';

import type { MainStackParamList } from '@/navigation/types';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('react-native-maps', () => {
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: View, Marker: View, PROVIDER_GOOGLE: 'google' };
});

// Jest runs as iOS, where the display tokens fall back to the platform face.
// The Android names make the face each text takes visible to the assertions.
jest.mock('@/design-system/tokens/typography', () => {
  const actual = jest.requireActual<typeof import('@/design-system/tokens/typography')>(
    '@/design-system/tokens/typography',
  );
  return {
    ...actual,
    typographyTokens: {
      ...actual.typographyTokens,
      fontFamily: {
        ...actual.typographyTokens.fontFamily,
        display: 'Fraunces9pt-SemiBold',
        displayStrong: 'Fraunces9pt-Bold',
      },
    },
  };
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

jest.mock('@/services/location/getCurrentPositionOnce', () => ({
  getCurrentPositionOnce: jest.fn(() => mockFix.current()),
}));

jest.mock('@/hooks/useLocation', () => ({
  useLocation: () => ({ coordinates: { latitude: 36.8008, longitude: 10.1817 } }),
}));

const mockFlags = { onlinePayment: false };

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

const mockCreateOrder = jest.fn();
const mockOrderState: { isLoading: boolean; error: string | null } = {
  isLoading: false,
  error: null,
};

jest.mock('../../hooks/useCreateOrder', () => ({
  useCreateOrder: () => ({
    createOrder: mockCreateOrder,
    isLoading: mockOrderState.isLoading,
    error: mockOrderState.error,
    phoneVerificationModal: {
      isVisible: false,
      requiresPhoneSetup: false,
      requiresPhoneVerification: false,
    },
    openPhoneSetupModal: jest.fn(),
    closePhoneVerificationModal: jest.fn(),
  }),
}));

const goBack = jest.fn();
const navigation = {
  navigate: jest.fn(),
  goBack,
  dispatch: jest.fn(),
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
const HOME = { latitude: 36.8278, longitude: 10.1817 };

const hapticMock = haptic as jest.MockedFunction<typeof haptic>;

function renderCheckout() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <CheckoutScreen navigation={navigation} route={route} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/** Rendered and past the offer query. */
async function openCheckout() {
  renderCheckout();
  await screen.findByTestId('checkout-confirm');
}

const confirmLabel = (total: string) => `${en.checkout.confirmOrder} · ${total}`;
const fontOf = (text: string) =>
  StyleSheet.flatten(screen.getByText(text).props['style']).fontFamily;
const isChecked = (testID: string) =>
  screen.getByTestId(testID).props['accessibilityState']?.checked === true;

beforeEach(() => {
  mockOffer.current = Promise.resolve(liveOffer());
  mockFix.current = () => new Promise(() => undefined);
  mockFlags.onlinePayment = false;
  mockReduceMotion.current = false;
  mockCreateOrder.mockReset();
  mockCreateOrder.mockResolvedValue(undefined);
  mockOrderState.isLoading = false;
  mockOrderState.error = null;
  hapticMock.mockClear();
  goBack.mockClear();
});

describe('checkout design C - what is being bought', () => {
  it('opens on the store, the pickup slot and the bag before any choice', async () => {
    await openCheckout();

    expect(screen.getByText('Boulangerie du Lac')).toBeTruthy();
    expect(screen.getByTestId('checkout-slot').props['children']).toMatch(/14:00 - 16:00$/);
    expect(screen.getByTestId('checkout-bag-line').props['children']).toBe('Surprise Bag × 1');
  });

  it('shows the loading shape while the offer is on its way', () => {
    mockOffer.current = new Promise(() => undefined);
    renderCheckout();

    expect(screen.getByTestId('checkout-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('checkout-confirm')).toBeNull();
  });

  it('says the offer was not found and goes back when it cannot be loaded', async () => {
    mockOffer.current = Promise.reject(new Error('404'));
    renderCheckout();

    fireEvent.press(await screen.findByText(en.common.goBack));

    expect(screen.getByText(en.offers.offerNotFound)).toBeTruthy();
    expect(goBack).toHaveBeenCalledTimes(1);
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
    expect(screen.getByTestId('checkout-locating')).toBeTruthy();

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
    await screen.findByTestId('checkout-delivery-map');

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

  it('puts a refusal right above the button, in the footer', async () => {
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
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });
});

describe('checkout design C - type and motion', () => {
  it('sets a Latin store name in Fraunces and an Arabic one in the primary family', async () => {
    await openCheckout();
    expect(String(fontOf('Boulangerie du Lac'))).toMatch(/^Fraunces/);
    screen.unmount();

    const shop = makeOffer().establishmentId as unknown as Record<string, unknown>;
    mockOffer.current = Promise.resolve(
      liveOffer({ establishmentId: { ...shop, name: 'مخبزة البحيرة' } as never }),
    );
    await openCheckout();
    expect(fontOf('مخبزة البحيرة')).toBe(typographyTokens.fontFamily.primary);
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
    await screen.findByTestId('checkout-delivery-map');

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
    const opens = new Date();
    opens.setDate(opens.getDate() + 1);
    opens.setHours(10, 0, 0, 0);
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
    await i18n.changeLanguage('en');
  });

  it('uses Fraunces somewhere in English, so the check below can see it', async () => {
    await openCheckout();
    expect(families().some(f => f.startsWith('Fraunces'))).toBe(true);
  });

  it('sets no text in Fraunces when the app is in Arabic', async () => {
    await i18n.changeLanguage('ar');
    await openCheckout();

    expect(screen.getByText(`${ar.checkout.confirmOrder} · 6.00 TND`)).toBeTruthy();
    expect(families().filter(f => f.startsWith('Fraunces'))).toEqual([]);
  });
});
