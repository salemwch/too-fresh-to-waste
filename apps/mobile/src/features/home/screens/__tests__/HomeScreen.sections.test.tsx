/**
 * HomeScreen - every section is laid out, on the first render and after data.
 *
 * WHY THIS EXISTS
 * ---------------
 * Home renders seven fixed sections. They were the cells of a FlashList v1,
 * which keeps its own JS copy of every cell's size and sizes the scroll area
 * from that copy. recyclerlistview (FlashList v1's engine) ignores a cell's
 * onLayout when its y differs from the cell's current JS y - the case when JS
 * has moved the cell again since the commit that event measured - and nothing
 * re-sends that size. With four carousels growing from skeleton to data at
 * different moments, sizes were lost (FlashList's AutoLayoutView still drew
 * the cells at their real heights, at draw time only): on an OPPO CPH1937 on
 * 2026-10-29 the cells reached 3607px while the
 * list believed 2545px, so scrolling stopped inside Pickup Today and Pickup
 * Tomorrow, rendered with its offer, could never be reached. A pull to refresh
 * resynced it; a tab switch did not.
 *
 * A ScrollView has no size copy to go stale: its content height is the real
 * layout. The device race itself cannot run under Jest, so this pins the
 * property that makes it impossible - every section is a plain child mounted
 * on the first render, with no virtualisation window and no layout pass needed.
 * A FlashList fails the first test here (it renders no cells without a native
 * layout), which is the point: putting Home back on a recycler is the change
 * that has to be argued for, not slipped in.
 */

import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react-native';
import React from 'react';
import { RefreshControl, ScrollView } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { DONATION_STATS_QUERY_KEY } from '@/features/donations/hooks/useDonations';

import { HomeScreen } from '../HomeScreen';

import type { HomeScreenNavigationProp } from '@/navigation/types';

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

// HomeScreen reads only `useSelector` from react-redux.
jest.mock('react-redux', () => ({
  useSelector: (selector: (s: unknown) => unknown) => selector({ auth: { isAuthenticated: true } }),
}));

// Stable function identities, as the real hooks return (see the hooks mock below).
jest.mock('@/hooks/redux', () => {
  const dispatch = jest.fn();
  return { useAppDispatch: () => dispatch };
});
// Only dispatched for a GPS location without a name; these tests use a manual one.
jest.mock('@/store/slices/locationSlice', () => ({ reverseGeocodeAsync: jest.fn() }));

jest.mock('@/hooks/useLocation', () => {
  const location = {
    coordinates: { latitude: 35.76, longitude: 10.81 },
    hasLocation: true,
    isLoading: false,
    requestLocation: jest.fn(),
    setManualLocationValue: jest.fn(),
    manualLocationName: 'Messadine',
    gpsLocationName: null,
    source: 'manual',
  };
  return { useLocation: () => location };
});

// Sheets and modals are closed in every test here; none of them is a section.
jest.mock('../../components/LocationSelectionModal', () => ({
  LocationSelectionModal: () => null,
}));
jest.mock('@/features/search/components', () => ({ FilterBottomSheet: () => null }));
jest.mock('@/navigation/components', () => ({
  LocationPickerBottomSheet: () => null,
  LocationHeader: () => null,
}));
jest.mock('@/features/voting/components/FloatingVoteTab', () => ({ FloatingVoteTab: () => null }));
jest.mock('@/features/offers/hooks/useOffers', () => {
  const prefetch = jest.fn();
  return { usePrefetchOffer: () => prefetch };
});
// The padding that keeps the last section clear of the floating tab bar.
jest.mock('@/navigation/hooks/useFloatingTabBarInset', () => {
  const inset = { paddingBottom: 144 };
  return { useFloatingTabBarContentInset: () => inset };
});

/** `refetch.all`, which both pull-to-refresh and the Home tab press call. */
const mockRefetchAll = jest.fn(() => Promise.resolve());

/**
 * Each section stands in as one Text with a testID, so a test can find it.
 * The offer section prints its offer count: that is what proves new data
 * reached the cell rather than the cell staying frozen on its first render.
 */
jest.mock('../../components', () => {
  const { Text: MockText } = jest.requireActual<typeof import('react-native')>('react-native');
  const stub = (id: string) => () => <MockText testID={id}>{id}</MockText>;
  return {
    HomeSearchBar: stub('section-searchBar'),
    SkeletonHomeSearchBar: stub('section-searchBar'),
    HomeCategoryRail: stub('section-categoryRail'),
    HomeHeroCarousel: stub('section-heroCarousel'),
    CharityDonationBottomSheet: () => null,
    HomeOfferSection: ({
      testIDPrefix,
      offers,
      isLoading,
    }: {
      testIDPrefix: string;
      offers?: readonly unknown[];
      isLoading: boolean;
    }) => (
      <MockText testID={`section-${testIDPrefix}`}>
        {isLoading ? 'loading' : `${offers?.length ?? 0} offers`}
      </MockText>
    ),
  };
});

type Offers = { id: string }[] | undefined;

/**
 * What `useHomeOffers` returns; a test replaces it, then re-renders.
 *
 * `hottest` holds the `{ data }` page as the real hook does, so its identity is
 * the test's to control too.
 */
let mockOffers: {
  urgent: Offers;
  hottest: { data: { id: string }[] } | undefined;
  pickupToday: Offers;
  pickupTomorrow: Offers;
  loading: boolean;
};

/*
 * Every mocked hook returns stable objects, as the real hooks' memos do: only
 * the section whose data changed gets a new identity. A fresh `filters` or
 * `isLoading` object per call would rebuild every memo in HomeScreen on every
 * render and hide a dependency dropped from one of them.
 */
jest.mock('../../hooks', () => {
  const sections = ['urgent', 'hottest', 'pickupToday', 'pickupTomorrow'] as const;
  const all = <T,>(v: T) => Object.fromEntries(sections.map(s => [s, v])) as Record<string, T>;
  const loading = { yes: all(true), no: all(false) };
  const noErrors = all(null);
  // Read at call time: this factory runs before `mockRefetchAll` is initialised.
  const refetch = { ...all(jest.fn()), all: () => mockRefetchAll() };
  const filters = {
    filters: { establishmentTypes: [] },
    searchQuery: '',
    filterParams: {},
    setSearchQuery: jest.fn(),
    handleApplyFilters: jest.fn(),
    handleClearAllFilters: jest.fn(),
    handleRemoveOfferType: jest.fn(),
    handleToggleEstablishmentCategory: jest.fn(),
    handleRemoveCuisineType: jest.fn(),
    handleRemoveCategory: jest.fn(),
  };
  const locationSetup = {
    showLocationSelectionModal: false,
    locationError: null,
    handleLocationSelection: jest.fn(),
  };
  const recentLocations = { recentLocations: [], saveToRecentLocations: jest.fn() };
  const locationPicker = {
    open: jest.fn(),
    close: jest.fn(),
    isVisible: false,
    searchResults: [],
    isLoadingGPS: false,
    isSearching: false,
    searchQuery: '',
    onUseCurrentLocation: jest.fn(),
    onSelectLocation: jest.fn(),
    onSearchChange: jest.fn(),
  };
  return {
    MONTHLY_BAG_GOAL_QUERY_KEY: ['monthly-bag-goal'],
    useHomeFilters: () => filters,
    useHomeOffers: () => ({
      urgentOffers: mockOffers.urgent,
      hottestDeals: mockOffers.hottest,
      pickupTodayOffers: mockOffers.pickupToday,
      pickupTomorrowOffers: mockOffers.pickupTomorrow,
      isLoading: mockOffers.loading ? loading.yes : loading.no,
      errors: noErrors,
      refetch,
    }),
    useLocationSetup: () => locationSetup,
    useRecentLocations: () => recentLocations,
    useLocationPicker: () => locationPicker,
  };
});

/**
 * The `tabPress` listeners on the Home tab: HomeScreen's own (the refresh) and
 * React Navigation's useScrollToTop (the scroll), which runs for real here.
 */
const tabPressListeners: ((event: object) => void)[] = [];
/** Whether Home is the screen on show when the tab is pressed. */
let homeIsFocused = true;

/** The Home tab in the bottom tab navigator - what HomeScreen's getParent() returns. */
const homeTab = {
  getState: () => ({ type: 'tab' }),
  getParent: () => undefined,
  addListener: (event: string, listener: (event: object) => void) => {
    if (event === 'tabPress') tabPressListeners.push(listener);
    return () => undefined;
  },
};

const HOME_ROUTE = { key: 'HomeMain-key', name: 'HomeMain' };

/** HomeScreen's navigation: the first screen of HomeStack. */
const navigation = {
  getParent: () => homeTab,
  getState: () => ({ type: 'stack', routes: [HOME_ROUTE] }),
  isFocused: () => homeIsFocused,
  addListener: () => () => undefined,
  setOptions: jest.fn(),
  navigate: jest.fn(),
} as unknown as HomeScreenNavigationProp;

const queryClient = new QueryClient();

const ui = () => (
  <NavigationContext.Provider value={navigation as never}>
    <NavigationRouteContext.Provider value={HOME_ROUTE as never}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <HomeScreen navigation={navigation} />
        </ThemeProvider>
      </QueryClientProvider>
    </NavigationRouteContext.Provider>
  </NavigationContext.Provider>
);

/** Presses the Home tab, then lets useScrollToTop's next-frame scroll run. */
const pressHomeTab = async () => {
  act(() => tabPressListeners.forEach(listener => listener({})));
  await act(async () => {
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
};

const scrollToOf = () =>
  // The jest ScrollView mock's instance method; a ref left unattached never reaches it.
  (screen.UNSAFE_getByType(ScrollView).instance as unknown as { scrollTo: jest.Mock }).scrollTo;

/** Display order, as `buildHomeSections` declares it. */
const SECTION_IDS = [
  'section-searchBar',
  'section-categoryRail',
  'section-heroCarousel',
  'section-urgent',
  'section-hottest',
  'section-pickup-today',
  'section-pickup-tomorrow',
];

beforeEach(() => {
  jest.clearAllMocks();
  tabPressListeners.length = 0;
  homeIsFocused = true;
  mockOffers = {
    urgent: undefined,
    hottest: undefined,
    pickupToday: undefined,
    pickupTomorrow: undefined,
    loading: true,
  };
});

describe('HomeScreen sections', () => {
  it('mounts every section, Pickup Tomorrow included, before any layout pass', () => {
    render(ui());

    for (const id of SECTION_IDS) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it('keeps the sections in display order inside the scroll content', () => {
    render(ui());

    const order = within(screen.getByTestId('home-screen-scroll'))
      .getAllByTestId(/^section-/)
      .map(node => node.props['testID'] as string);

    expect(order).toEqual(SECTION_IDS);
  });

  it('paints offers that arrive after mount, in the last section too', () => {
    const view = render(ui());
    expect(screen.getByTestId('section-pickup-tomorrow')).toHaveTextContent('loading');

    // The four queries resolve after the first render, at different sizes -
    // the cold-start sequence that left FlashList's sizes stale on the device.
    mockOffers = {
      urgent: [],
      hottest: { data: [{ id: 'h1' }, { id: 'h2' }] },
      pickupToday: [{ id: 't1' }, { id: 't2' }],
      pickupTomorrow: [{ id: 'm1' }],
      loading: false,
    };
    view.rerender(ui());

    expect(screen.getByTestId('section-urgent')).toHaveTextContent('0 offers');
    expect(screen.getByTestId('section-hottest')).toHaveTextContent('2 offers');
    expect(screen.getByTestId('section-pickup-today')).toHaveTextContent('2 offers');
    expect(screen.getByTestId('section-pickup-tomorrow')).toHaveTextContent('1 offers');
  });

  it('repaints Pickup Tomorrow when only its data changes', () => {
    mockOffers = {
      urgent: [],
      hottest: { data: [{ id: 'h1' }] },
      pickupToday: [{ id: 't1' }],
      pickupTomorrow: [],
      loading: false,
    };
    const view = render(ui());
    expect(screen.getByTestId('section-pickup-tomorrow')).toHaveTextContent('0 offers');

    // A refetch of one section: every other value keeps its identity, so only
    // the Pickup Tomorrow dependency can carry the change to the screen.
    mockOffers = { ...mockOffers, pickupTomorrow: [{ id: 'm1' }, { id: 'm2' }] };
    view.rerender(ui());

    expect(screen.getByTestId('section-pickup-tomorrow')).toHaveTextContent('2 offers');
    expect(screen.getByTestId('section-pickup-today')).toHaveTextContent('1 offers');
  });
});

describe('HomeScreen scroll view', () => {
  it('pads the content clear of the floating tab bar, so the last section can be reached', () => {
    render(ui());

    expect(screen.UNSAFE_getByType(ScrollView).props['contentContainerStyle']).toEqual({
      paddingBottom: 144,
    });
  });

  it('a re-tap on the Home tab while Home is on screen scrolls to the top and refetches', async () => {
    render(ui());
    expect(tabPressListeners).toHaveLength(2);

    await pressHomeTab();

    await waitFor(() => expect(scrollToOf()).toHaveBeenCalledWith({ y: 0, animated: true }));
    expect(mockRefetchAll).toHaveBeenCalledTimes(1);
  });

  /*
   * The key `useDonationStats` reads, imported, not retyped: a literal in
   * HomeScreen that drifted from it would refresh nothing the banner shows.
   */
  it('the Home tab re-tap and the pull to refresh both mark the impact banner stats stale', async () => {
    queryClient.setQueryData(DONATION_STATS_QUERY_KEY, { goals: [] });
    render(ui());

    await pressHomeTab();
    expect(queryClient.getQueryState(DONATION_STATS_QUERY_KEY)?.isInvalidated).toBe(true);

    queryClient.setQueryData(DONATION_STATS_QUERY_KEY, { goals: [] });
    expect(queryClient.getQueryState(DONATION_STATS_QUERY_KEY)?.isInvalidated).toBe(false);
    await act(async () => {
      (screen.UNSAFE_getByType(RefreshControl).props['onRefresh'] as () => void)();
      await Promise.resolve();
    });
    expect(queryClient.getQueryState(DONATION_STATS_QUERY_KEY)?.isInvalidated).toBe(true);
    queryClient.removeQueries({ queryKey: DONATION_STATS_QUERY_KEY });
  });

  it('coming back to Home from another tab keeps the scroll position and the cache', async () => {
    render(ui());
    // The press that switches tabs fires while another tab is still on show.
    homeIsFocused = false;

    await pressHomeTab();

    expect(scrollToOf()).not.toHaveBeenCalled();
    expect(mockRefetchAll).not.toHaveBeenCalled();
  });

  it('pull to refresh refetches every section and stops the spinner when it is done', async () => {
    let finish: () => void = () => undefined;
    mockRefetchAll.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    render(ui());
    const refresh = () => screen.UNSAFE_getByType(RefreshControl);
    expect(refresh().props['refreshing']).toBe(false);

    act(() => (refresh().props['onRefresh'] as () => void)());

    expect(refresh().props['refreshing']).toBe(true);
    expect(mockRefetchAll).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish();
      await Promise.resolve();
    });

    expect(refresh().props['refreshing']).toBe(false);
  });
});
