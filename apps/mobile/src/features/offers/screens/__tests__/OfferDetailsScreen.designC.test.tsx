/**
 * OfferDetailsScreen, design C (DESIGN.md §19-E43).
 *
 * The footer holds the stepper and the reserve button now that the reserve
 * sheet is gone, so the quantity, its bounds, the total and the checkout
 * navigation are checked here, with every footer state and the data the
 * sheet's lines depend on (rating, distance, saving).
 */

import { StackActions } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import i18n from 'i18next';
import React from 'react';
import { Image, StyleSheet } from 'react-native';

import { ThemeProvider } from '../../../../design-system/providers';
import en from '../../../../i18n/locales/en.json';
import { makeOffer } from '../../../../test-utils/fixtures/offer';
import { BUNDLED_FACES, typographyTokens } from '@/design-system/tokens/typography';
import { Currency } from '@foodwaste/shared';

import { OfferStatus } from '../../types/offer.types';
import { OfferDetailsScreen } from '../OfferDetailsScreen';

import type { Offer } from '../../types/offer.types';

const mockOfferState: {
  data: Offer | undefined;
  isLoading: boolean;
  error: Error | null;
  refetch: jest.Mock;
} = { data: undefined, isLoading: false, error: null, refetch: jest.fn() };

const mockLocation: { coordinates: { latitude: number; longitude: number } | null } = {
  coordinates: null,
};

jest.mock('../../hooks/useOffers', () => ({
  useOffer: () => mockOfferState,
}));
// "Follow shop" has its own suite (OfferDetailsScreen.followShop.test.tsx).
jest.mock('@/features/favorites/components/FollowShopButton', () => ({
  FollowShopButton: () => null,
}));
jest.mock('@/features/favorites/hooks', () => ({
  useFavoriteToggle: () => ({ toggle: jest.fn(), isLoading: false, isFavorite: false }),
}));
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (select: (state: unknown) => unknown) => select({ location: mockLocation }),
}));
// Its own queries are covered by its own tests.
jest.mock('../../components/ReviewSummarySection', () => ({
  ReviewSummarySection: () => null,
}));
// Same (OfferAlertsRow.test); loading it would also load the app's i18n, with every locale.
jest.mock('../../components/OfferAlertsRow', () => ({ OfferAlertsRow: () => null }));
jest.mock('@/utils/analytics', () => ({ analytics: { trackOfferViewed: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
const mockDirection = { rtl: false };
jest.mock('@/i18n/direction', () => ({
  ...jest.requireActual<object>('@/i18n/direction'),
  isAppRTL: () => mockDirection.rtl,
}));
// Jest runs as iOS, where the roles keep the system face. The tokens read
// `Platform.OS` when they load, so loading them as Android makes the face each
// text takes (Inter, Comfortaa, Noto Sans Arabic) visible to the assertions.
jest.mock('@/design-system/tokens/typography', () => {
  const { Platform } = jest.requireActual<typeof import('react-native')>('react-native');
  const platform = Platform as { OS: string };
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

const navigate = jest.fn();
const goBack = jest.fn();
const dispatch = jest.fn();
const setOptions = jest.fn();
const navigation = { navigate, goBack, dispatch, setOptions } as unknown as React.ComponentProps<
  typeof OfferDetailsScreen
>['navigation'];
const route = {
  key: 'OfferDetails-1', // gitleaks:allow - a React Navigation route key, not a credential
  name: 'OfferDetails',
  params: { offerId: 'offer-1' },
} as React.ComponentProps<typeof OfferDetailsScreen>['route'];

const at = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();

const SHOP = {
  _id: 'establishment-1',
  name: 'Boulangerie du Lac',
  type: 'bakery',
  averageRating: 4.6,
  totalReviews: 128,
  address: {
    street: 'Rue du Lac Biwa',
    city: 'Les Berges du Lac',
    // GeoJSON [lng, lat]
    coordinates: { type: 'Point', coordinates: [10.1817, 36.8008] as [number, number] },
  },
};

const liveOffer = (overrides: Partial<Offer> = {}): Offer =>
  makeOffer({
    _id: 'offer-1',
    status: OfferStatus.ACTIVE,
    isActive: true,
    isExpired: false,
    isSoldOut: false,
    availableQuantity: 3,
    availableFrom: at(-60),
    availableUntil: at(240),
    categories: ['Bakery', 'Pastries'],
    pricing: {
      originalPrice: 25,
      discountedPrice: 9.9,
      discountPercentage: 60,
      currency: Currency.TND,
    },
    pickupTimeSlots: [{ startTime: '18:00', endTime: '19:30', currentOrders: 0 }],
    establishmentId: SHOP,
    ...overrides,
  });

const screenElement = () => (
  <ThemeProvider>
    <OfferDetailsScreen navigation={navigation} route={route} />
  </ThemeProvider>
);
const renderScreen = () => render(screenElement());
const ctaText = (total: string) => `${en.offers.reserve} · ${total}`;

beforeEach(() => {
  mockOfferState.data = liveOffer();
  mockOfferState.isLoading = false;
  mockOfferState.error = null;
  mockOfferState.refetch = jest.fn().mockResolvedValue(undefined);
  mockLocation.coordinates = null;
  mockDirection.rtl = false;
  navigate.mockClear();
  dispatch.mockClear();
});

const styleOf = (text: string | RegExp) =>
  StyleSheet.flatten(screen.getByText(text).props['style']);
const fontOf = (text: string | RegExp): unknown => styleOf(text).fontFamily;
const iconNames = (): string[] =>
  screen
    .UNSAFE_getAllByType('Icon' as unknown as React.ComponentType)
    .map(icon => (icon.props as { name: string }).name);

describe('OfferDetailsScreen - the sheet', () => {
  it('shows the store, the rating line with the categories on it, and the price', () => {
    renderScreen();

    expect(screen.getByText('Boulangerie du Lac')).toBeTruthy();
    const meta = screen.getByTestId('offer-meta-line');
    expect(meta).toHaveTextContent('4.6', { exact: false });
    expect(meta).toHaveTextContent('(128 reviews)', { exact: false });
    expect(meta).toHaveTextContent('Bakery · Pastries', { exact: false });
    expect(screen.getByText('9.90 TND')).toBeTruthy();
    expect(screen.getByText('25.00 TND')).toBeTruthy();
    expect(screen.getByText('Save 60%')).toBeTruthy();
    expect(screen.getByText('3 bags left')).toBeTruthy();
  });

  it('keeps the categories when the shop has no rating, without an empty "(0 reviews)"', () => {
    mockOfferState.data = liveOffer({
      establishmentId: { ...SHOP, averageRating: 0, totalReviews: 0 },
    });

    renderScreen();

    const meta = screen.getByTestId('offer-meta-line');
    expect(meta).toHaveTextContent('Bakery · Pastries');
    expect(screen.queryByText(/reviews?\)/)).toBeNull();
  });

  it('shows a single review in the singular', () => {
    mockOfferState.data = liveOffer({ establishmentId: { ...SHOP, totalReviews: 1 } });

    renderScreen();

    expect(screen.getByText('(1 review)')).toBeTruthy();
  });

  it('shows no strike-through or pill when there is no saving', () => {
    mockOfferState.data = liveOffer({
      pricing: {
        originalPrice: 9.9,
        discountedPrice: 9.9,
        discountPercentage: 0,
        currency: Currency.TND,
      },
    });

    renderScreen();

    expect(screen.queryByText(/^Save /)).toBeNull();
    expect(screen.getAllByText('9.90 TND')).toHaveLength(1);
  });

  it('shows the pickup day and slot, and the store type alone', () => {
    renderScreen();

    expect(screen.getByTestId('offer-fact-pickup')).toHaveTextContent('Pickup today18:00 - 19:30');
    expect(screen.getByTestId('offer-fact-store-type')).toHaveTextContent(
      en.establishmentCategories.bakery,
    );
  });

  it('shows the distance over the area once the user has a location', () => {
    mockLocation.coordinates = { latitude: 36.8065, longitude: 10.1815 };

    renderScreen();

    expect(screen.getByTestId('offer-fact-distance')).toHaveTextContent('0.6 kmLes Berges du Lac');
  });

  it('shows the area alone, not "NaN km", without a location', () => {
    renderScreen();

    expect(screen.getByTestId('offer-fact-distance')).toHaveTextContent('Les Berges du Lac');
    expect(screen.queryByText(/km/)).toBeNull();
  });

  it('opens "What you need to know" on a tap', () => {
    renderScreen();
    expect(screen.queryByText(mockOfferState.data?.description ?? '')).toBeNull();

    fireEvent.press(screen.getByText(en.offers.whatToKnow));

    expect(screen.getByText(mockOfferState.data?.description ?? '')).toBeTruthy();
  });
});

describe('OfferDetailsScreen - the sheet, edges', () => {
  it('says "Pickup tomorrow" for an offer that starts tomorrow', () => {
    mockOfferState.data = liveOffer({ availableFrom: at(24 * 60), availableUntil: at(72 * 60) });

    renderScreen();

    expect(screen.getByTestId('offer-fact-pickup')).toHaveTextContent(
      `${en.offers.pickupDayTomorrow}18:00 - 19:30`,
    );
  });

  it('says "Pickup today" from Tunis midnight with the screen still open', () => {
    jest.useFakeTimers({ now: new Date('2026-10-28T22:59:30.000Z') }); // 23:59:30 in Tunis
    try {
      mockOfferState.data = liveOffer({
        availableFrom: '2026-10-28T23:00:00.000Z', // 00:00 on the 29th in Tunis
        availableUntil: '2026-10-29T20:00:00.000Z',
      });
      renderScreen();
      expect(screen.getByTestId('offer-fact-pickup')).toHaveTextContent(
        `${en.offers.pickupDayTomorrow}18:00 - 19:30`,
      );

      act(() => {
        jest.advanceTimersByTime(60_000);
      });

      expect(screen.getByTestId('offer-fact-pickup')).toHaveTextContent(
        `${en.offers.pickupDayToday}18:00 - 19:30`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops the pickup card, not " - ", when a slot has no times', () => {
    mockOfferState.data = liveOffer({
      pickupTimeSlots: [{ startTime: '', endTime: '19:30', currentOrders: 0 }],
    });

    renderScreen();

    expect(screen.queryByTestId('offer-fact-pickup')).toBeNull();
  });

  it('leaves out the fact row entirely when there is nothing to put in it', () => {
    mockOfferState.data = liveOffer({
      pickupTimeSlots: [],
      establishmentId: { _id: 'establishment-1', name: 'Boulangerie du Lac' },
    });

    renderScreen();

    expect(screen.queryByTestId('offer-facts')).toBeNull();
  });

  it('names a shop with a blank name with the fallback, not an empty header', () => {
    mockOfferState.data = liveOffer({ establishmentId: { ...SHOP, name: '   ' } });

    renderScreen();

    expect(screen.getByRole('header')).toHaveTextContent(en.offers.establishmentFallback);
  });

  it('keeps the map row for an address with no street or city', () => {
    mockOfferState.data = liveOffer({
      establishmentId: {
        ...SHOP,
        address: {
          formattedAddress: 'Les Berges du Lac 2, Tunis',
          coordinates: SHOP.address.coordinates,
        },
      },
    });

    renderScreen();

    expect(screen.getByText('Les Berges du Lac 2, Tunis')).toBeTruthy();
    expect(screen.getByHintText(en.offers.tapToViewMap)).toBeTruthy();
  });

  it('shows the surprise bag copy when the offer has no description', () => {
    mockOfferState.data = liveOffer({ description: '' });

    renderScreen();
    fireEvent.press(screen.getByText(en.offers.whatToKnow));

    expect(screen.getByText(en.offers.surpriseBagTitle)).toBeTruthy();
    expect(screen.getByText(en.offers.surpriseBagDescription)).toBeTruthy();
  });

  it('opens the allergens and dietary info, and has no such section without them', () => {
    mockOfferState.data = liveOffer({
      nutritionalInfo: { allergens: ['gluten', 'eggs'], dietaryInfo: ['vegetarian'] },
    } as Partial<Offer>);
    const { unmount } = renderScreen();

    fireEvent.press(screen.getByText(en.offers.ingredientsAllergens));

    expect(screen.getByText('gluten, eggs')).toBeTruthy();
    expect(screen.getByText('Vegetarian')).toBeTruthy();
    unmount();

    mockOfferState.data = liveOffer();
    renderScreen();
    expect(screen.queryByText(en.offers.ingredientsAllergens)).toBeNull();
  });

  it('shows the per-offer limit when the slot has one', () => {
    mockOfferState.data = liveOffer({
      pickupTimeSlots: [{ startTime: '18:00', endTime: '19:30', currentOrders: 0, maxOrders: 2 }],
    });

    renderScreen();

    expect(screen.getByText(en.offers.slotLimit_other.replace('{{count}}', '2'))).toBeTruthy();
  });

  it('keeps showing the offer when a background refetch fails', () => {
    mockOfferState.error = new Error('offline');

    renderScreen();

    expect(screen.getByText('Boulangerie du Lac')).toBeTruthy();
    expect(screen.queryByText(en.common.retry)).toBeNull();
  });
});

describe('OfferDetailsScreen - type roles (DESIGN.md §3.4)', () => {
  const { role } = typographyTokens.styles;

  afterEach(async () => {
    mockDirection.rtl = false;
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('sets the store name as the screen title, the price large and the button as a button', () => {
    renderScreen();

    expect(styleOf('Boulangerie du Lac')).toMatchObject(role.screenTitle);
    expect(fontOf('Boulangerie du Lac')).toBe(BUNDLED_FACES.heading);
    expect(styleOf('9.90 TND')).toMatchObject(role.priceLarge);
    expect(fontOf('9.90 TND')).toBe(BUNDLED_FACES.latin.bold);
    expect(styleOf(ctaText('9.90 TND'))).toMatchObject(role.button);
    expect(fontOf(ctaText('9.90 TND'))).toBe(BUNDLED_FACES.latin.semibold);
  });

  it('sets a store name in Arabic script in Noto Sans Arabic, whatever the app language', () => {
    mockOfferState.data = liveOffer({ establishmentId: { ...SHOP, name: 'مخبزة البحيرة' } });

    renderScreen();

    expect(fontOf('مخبزة البحيرة')).toBe(BUNDLED_FACES.arabic.bold);
    expect(styleOf('مخبزة البحيرة').fontSize).toBe(role.screenTitle.fontSize);
    expect(fontOf('9.90 TND')).toBe(BUNDLED_FACES.latin.bold);
  });

  it('takes the Arabic face of each role when the app is in Arabic', async () => {
    mockDirection.rtl = true;
    await act(async () => {
      await i18n.changeLanguage('ar');
    });

    renderScreen();

    expect(fontOf('Boulangerie du Lac')).toBe(BUNDLED_FACES.arabic.bold);
    expect(fontOf('9.90 TND')).toBe(BUNDLED_FACES.arabic.bold);
    expect(fontOf(ctaText('9.90 TND'))).toBe(BUNDLED_FACES.arabic.semibold);
  });
});

describe('OfferDetailsScreen - right to left', () => {
  it('points the back, map and reserve arrows the reading way in RTL', () => {
    mockDirection.rtl = true;

    renderScreen();

    const names = iconNames();
    expect(names).toEqual(
      expect.arrayContaining(['chevron-forward', 'chevron-back', 'arrow-back']),
    );
    expect(names).not.toContain('arrow-forward');
  });

  it('keeps them pointing left to right otherwise', () => {
    renderScreen();

    const names = iconNames();
    expect(names).toEqual(
      expect.arrayContaining(['chevron-back', 'chevron-forward', 'arrow-forward']),
    );
    expect(names).not.toContain('arrow-back');
  });
});

describe('OfferDetailsScreen - the footer', () => {
  it('reserves one bag by default and goes to checkout with it', () => {
    renderScreen();

    fireEvent.press(screen.getByText(ctaText('9.90 TND')));

    expect(navigate).toHaveBeenCalledWith('Checkout', { offerId: 'offer-1', quantity: 1 });
  });

  it('counts up to the bags left, updating the total, and no further', () => {
    renderScreen();
    const plus = screen.getByLabelText(en.offers.a11yIncreaseQuantity);

    fireEvent.press(plus);
    expect(screen.getByText(ctaText('19.80 TND'))).toBeTruthy();
    fireEvent.press(plus);
    fireEvent.press(plus);

    expect(screen.getByText(ctaText('29.70 TND'))).toBeTruthy();
    expect(screen.getByLabelText(en.offers.a11yIncreaseQuantity)).toBeDisabled();
    fireEvent.press(screen.getByText(ctaText('29.70 TND')));
    expect(navigate).toHaveBeenCalledWith('Checkout', { offerId: 'offer-1', quantity: 3 });
  });

  it('never goes below one', () => {
    renderScreen();

    expect(screen.getByLabelText(en.offers.a11yDecreaseQuantity)).toBeDisabled();
    fireEvent.press(screen.getByLabelText(en.offers.a11yDecreaseQuantity));
    expect(screen.getByText(ctaText('9.90 TND'))).toBeTruthy();
  });

  it('brings the quantity down when bags sell out underneath it', () => {
    const { rerender } = renderScreen();
    fireEvent.press(screen.getByLabelText(en.offers.a11yIncreaseQuantity));
    fireEvent.press(screen.getByLabelText(en.offers.a11yIncreaseQuantity));

    mockOfferState.data = liveOffer({ availableQuantity: 1 });
    rerender(screenElement());

    fireEvent.press(screen.getByText(ctaText('9.90 TND')));
    expect(navigate).toHaveBeenCalledWith('Checkout', { offerId: 'offer-1', quantity: 1 });
  });

  it('shows "Opens at" with no stepper before the offer starts', () => {
    mockOfferState.data = liveOffer({ availableFrom: at(90), availableUntil: at(300) });

    renderScreen();

    expect(screen.getByText(/^Opens at \d{2}:\d{2}$/)).toBeTruthy();
    expect(screen.queryByLabelText(en.offers.a11yIncreaseQuantity)).toBeNull();
    expect(screen.queryByText(en.offers.termsConditions)).toBeNull();
  });

  it.each([
    ['sold out', { availableQuantity: 0, isSoldOut: true }],
    ['ended', { availableFrom: at(-300), availableUntil: at(-10) }],
    ['paused', { isActive: false }],
  ] as const)('shows sold out with nothing to press when the offer is %s', (_case, overrides) => {
    mockOfferState.data = liveOffer(overrides as Partial<Offer>);

    renderScreen();

    fireEvent.press(screen.getByText(en.offers.soldOut));
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(en.offers.a11yIncreaseQuantity)).toBeNull();
  });

  it('announces the total on the reserve button and what it does', () => {
    renderScreen();

    const cta = screen.getByLabelText(`${en.offers.reserve}, 9.90 TND`);
    expect(cta.props['accessibilityHint']).toBe(en.offers.a11yReserveHint);
  });

  it('does not bring back an old quantity when bags come back in stock', () => {
    const { rerender } = renderScreen();
    fireEvent.press(screen.getByLabelText(en.offers.a11yIncreaseQuantity));
    fireEvent.press(screen.getByLabelText(en.offers.a11yIncreaseQuantity));

    mockOfferState.data = liveOffer({ availableQuantity: 1 });
    rerender(screenElement());
    mockOfferState.data = liveOffer({ availableQuantity: 3 });
    rerender(screenElement());

    expect(screen.getByText(ctaText('9.90 TND'))).toBeTruthy();
  });

  it('shows no bags left beside a sold out footer, even with stock', () => {
    mockOfferState.data = liveOffer({ isActive: false, availableQuantity: 3 });

    renderScreen();

    expect(screen.getByText(en.offers.soldOut)).toBeTruthy();
    expect(screen.queryByText(/bags? left/)).toBeNull();
  });

  it('hides the bags-left chip when none are left', () => {
    mockOfferState.data = liveOffer({ availableQuantity: 0, isSoldOut: true });

    renderScreen();

    expect(screen.queryByText(/bags? left/)).toBeNull();
  });
});

describe('OfferDetailsScreen - before there is an offer', () => {
  it('shows an error with a retry when the offer fails to load', () => {
    mockOfferState.data = undefined;
    mockOfferState.error = new Error('network');

    renderScreen();
    fireEvent.press(screen.getByText(en.common.retry));

    expect(mockOfferState.refetch).toHaveBeenCalledTimes(1);
  });
});

describe('OfferDetailsScreen - an offer the API no longer has', () => {
  const notFound = () => Object.assign(new Error('Not found'), { httpStatus: 404 });

  it('says so even over the copy it had, and offers no way to reserve it', () => {
    // The copy from an earlier visit (cache, MMKV) still says 3 bags left.
    mockOfferState.data = liveOffer();
    mockOfferState.error = notFound();

    renderScreen();

    expect(screen.getByText(en.checkout.offerGoneTitle)).toBeTruthy();
    expect(screen.getByText(en.checkout.offerGoneBody)).toBeTruthy();
    expect(screen.queryByText(ctaText('9.90 TND'))).toBeNull();
    expect(screen.queryByText(en.common.retry)).toBeNull();
  });

  it('leads to the other offers on Home', () => {
    mockOfferState.data = undefined;
    mockOfferState.error = Object.assign(new Error('Gone'), { httpStatus: 410 });

    renderScreen();
    fireEvent.press(screen.getByText(en.checkout.seeOtherOffers));

    expect(dispatch).toHaveBeenCalledWith(StackActions.popTo('MainTabs', { screen: 'Home' }));
  });

  it('keeps showing the offer it had when a refresh fails for another reason', () => {
    mockOfferState.data = liveOffer();
    mockOfferState.error = Object.assign(new Error('Server'), { httpStatus: 503 });

    renderScreen();

    expect(screen.getByText(ctaText('9.90 TND'))).toBeTruthy();
    expect(screen.queryByText(en.checkout.offerGoneTitle)).toBeNull();
  });
});

describe('OfferDetailsScreen - the status bar (DESIGN.md §19-E48)', () => {
  const band = () =>
    StyleSheet.flatten(
      screen.getByTestId('status-bar-protection', { includeHiddenElements: true }).props['style'],
    ) as Record<string, unknown>;
  // No inset in this suite: the sheet (290 - 42) reaches the bar at 248.
  const scrollTo = (y: number) =>
    fireEvent.scroll(screen.getByTestId('offer-details-scroll'), {
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: 2000 },
        layoutMeasurement: { width: 390, height: 800 },
      },
    });

  it('draws the band over the bar in the sheet white, clear over the photo', () => {
    renderScreen();
    expect(band()).toMatchObject({ backgroundColor: '#FFFFFF', opacity: 0 });
  });

  it('keeps light icons over the photo and turns them dark once, when the sheet reaches the bar', () => {
    renderScreen();
    expect(setOptions.mock.calls).toEqual([[{ statusBarStyle: 'light' }]]);
    setOptions.mockClear();

    [100, 247].forEach(scrollTo);
    expect(setOptions).not.toHaveBeenCalled();
    [248, 400, 800].forEach(scrollTo);
    expect(setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);

    setOptions.mockClear();
    [200, 0].forEach(scrollTo);
    expect(setOptions.mock.calls).toEqual([[{ statusBarStyle: 'light' }]]);
  });

  it('keeps the round back and favourite buttons over the photo', () => {
    renderScreen();
    expect(screen.getByLabelText(en.offers.a11yBackButton)).toBeTruthy();
    expect(screen.getByLabelText(en.offers.addToFavorites)).toBeTruthy();
  });

  it.each([
    ['the offer is gone', () => Object.assign(new Error('Gone'), { httpStatus: 410 })],
    ['the offer failed to load', () => new Error('network')],
  ])('sets dark icons on the white view when %s', (_label, makeError) => {
    mockOfferState.data = undefined;
    mockOfferState.error = makeError();
    renderScreen();
    expect(setOptions.mock.calls).toEqual([[{ statusBarStyle: 'dark' }]]);
  });
});

describe('OfferDetailsScreen styles', () => {
  // The type is the roles' (DESIGN.md §3.4): a font, size, weight or line
  // height set here would override the role and drift from every other card.
  it('hold layout and colour only, no type of their own', () => {
    const { styles } = jest.requireActual<typeof import('../OfferDetailsScreen.styles')>(
      '../OfferDetailsScreen.styles',
    );
    for (const [name, style] of Object.entries(styles)) {
      for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight']) {
        expect([name, key, key in (StyleSheet.flatten(style) ?? {})]).toEqual([name, key, false]);
      }
    }
  });
});

/*
 * The hero (DESIGN.md §13.18): the offer's photo, else the shop's photo, else
 * the automatic cover drawn from the shop's type and name - never an empty
 * request for a picture.
 */
describe('OfferDetailsScreen - the hero image', () => {
  const SHOP_PHOTO = 'https://example.test/shop-front.jpg';
  const OFFER_PHOTO = 'https://example.test/bag.jpg';
  const HIDDEN = { includeHiddenElements: true } as const;
  const heroUris = (): unknown[] =>
    screen
      .UNSAFE_queryAllByType('FastImageView' as unknown as React.ComponentType)
      .concat(screen.UNSAFE_queryAllByType(Image))
      .map(el => (el.props['source'] as { uri?: unknown } | undefined)?.uri)
      .filter(uri => uri === OFFER_PHOTO || uri === SHOP_PHOTO || uri === '');

  it('shows the offer photo first, even when the shop has one', () => {
    mockOfferState.data = liveOffer({
      images: [OFFER_PHOTO],
      establishmentId: { ...SHOP, images: [SHOP_PHOTO] },
    });
    renderScreen();
    expect(heroUris()).toEqual([OFFER_PHOTO]);
    expect(screen.queryByTestId('offer-details-cover', HIDDEN)).toBeNull();
  });

  it('shows the shop photo when the offer has none', () => {
    mockOfferState.data = liveOffer({
      images: [],
      establishmentId: { ...SHOP, images: [SHOP_PHOTO] },
    });
    renderScreen();
    expect(heroUris()).toEqual([SHOP_PHOTO]);
  });

  it('draws the cover with the shop name and type, never an empty URL, when neither has one', () => {
    mockOfferState.data = liveOffer({ images: [], establishmentId: { ...SHOP, images: [] } });
    renderScreen();
    expect(heroUris()).toEqual([]);
    expect(screen.getByTestId('offer-details-cover-name', HIDDEN)).toHaveTextContent(SHOP.name);
    const type = screen.getByTestId('offer-details-cover-type', HIDDEN);
    expect(type).toHaveTextContent(en.establishmentTypes.bakery);
    expect(StyleSheet.flatten(type.props['style']).fontFamily).toBe(BUNDLED_FACES.hand);
  });

  it('falls from a broken offer photo to the shop photo, then to the cover', () => {
    mockOfferState.data = liveOffer({
      images: [OFFER_PHOTO],
      establishmentId: { ...SHOP, images: [SHOP_PHOTO] },
    });
    renderScreen();
    const fire = () =>
      fireEvent(
        screen
          .UNSAFE_getAllByType(Image)
          .find(el =>
            [OFFER_PHOTO, SHOP_PHOTO].includes((el.props['source'] as { uri: string }).uri),
          )!,
        'error',
      );
    fire();
    expect(heroUris()).toEqual([SHOP_PHOTO]);
    fire();
    expect(heroUris()).toEqual([]);
    expect(screen.getByTestId('offer-details-cover', HIDDEN)).toBeTruthy();
  });

  it('sets the cover type in the Arabic body face, not Caveat, in Arabic', () => {
    mockDirection.rtl = true;
    mockOfferState.data = liveOffer({ images: [], establishmentId: { ...SHOP, images: [] } });
    renderScreen();
    const type = screen.getByTestId('offer-details-cover-type', HIDDEN);
    const style = StyleSheet.flatten(type.props['style']);
    expect(style.fontFamily).toBe(BUNDLED_FACES.arabic.semibold);
    // The body role's size, not the handwriting's (Caveat would swap to the
    // same Arabic face, at 18).
    expect(style.fontSize).toBe(typographyTokens.styles.role.coverTypeBody.fontSize);
  });
});
