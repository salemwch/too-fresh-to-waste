/**
 * Home Screen
 * Main dashboard displaying featured offers, nearby offers, and quick actions.
 *
 * Structure:
 * - Data fetching lives in useHomeOffers; filter state in useHomeFilters;
 *   first-run location setup in useLocationSetup.
 * - The screen renders the section descriptors (`SECTIONS`) in a ScrollView,
 *   with each section's content produced by the `renderSection` closure.
 *
 * ⚠️ A ScrollView, not a FlashList, on purpose. Home is seven fixed sections of
 * different kinds, all mounted at once: there is nothing to virtualise or
 * recycle. FlashList v1 sized the scroll area from its own JS copy of each
 * cell's height, and that copy went stale while four carousels grew from
 * skeleton to data at different moments: recyclerlistview ignores a cell's
 * onLayout when its y differs from the cell's current JS y, which is the case
 * when JS has already moved the cell since the commit that event measured, and
 * nothing re-sends that size. On a real phone the content was 3607px, the list
 * believed 2545px, and Pickup Tomorrow could not be scrolled to. A ScrollView's
 * content height is the real layout, so there is no copy to go stale. Pinned
 * by `__tests__/HomeScreen.sections.test.tsx`.
 */

import { useScrollToTop } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useState, useMemo, useLayoutEffect, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  StyleSheet,
  RefreshControl,
  Pressable,
  Image,
  ScrollView,
  type ScrollViewInstance,
} from 'react-native';
import { useSelector } from 'react-redux';

import { useTheme } from '@/design-system/providers';
import { DONATION_STATS_QUERY_KEY } from '@/features/donations/hooks/useDonations';
import { FilterBottomSheet } from '@/features/search/components';
import { useAppDispatch } from '@/hooks/redux';
import { useLocation } from '@/hooks/useLocation';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { LocationPickerBottomSheet, LocationHeader } from '@/navigation/components';
import { reverseGeocodeAsync } from '@/store/slices/locationSlice';
import { Logger } from '@/utils/logger';

import heartInHandsImg from '../../../assets/images/heart-in-hands.webp';
import surpriseBoxImg from '../../../assets/images/surprise-box.webp';
import {
  HomeSearchBar,
  HomeCategoryRail,
  HomeOfferSection,
  HomeHeroCarousel,
  SkeletonHomeSearchBar,
  CharityDonationBottomSheet,
} from '../components';
import { LocationSelectionModal } from '../components/LocationSelectionModal';
import { HOME_OFFER_SECTIONS } from '../constants/homeConstants';
import { buildHomeSections } from '../constants/homeSections';

import type { HomeSection as Section } from '../constants/homeSections';

import type { HomeOfferSectionId } from '../constants/homeConstants';
import {
  useHomeFilters,
  useHomeOffers,
  useLocationPicker,
  useLocationSetup,
  useRecentLocations,
  MONTHLY_BAG_GOAL_QUERY_KEY,
} from '../hooks';
import { usePrefetchOffer } from '@/features/offers/hooks/useOffers';
import { FloatingVoteTab } from '@/features/voting/components/FloatingVoteTab';

import type { HomeScreenNavigationProp } from '@/navigation/types';
import type { RootState } from '@/types';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useFloatingTabBarContentInset } from '@/navigation/hooks/useFloatingTabBarInset';

const { base: sp } = spacingTokens;

// New imports for refactored structure

// ============================================================================
// Constants
// ============================================================================

// ============================================================================
// Header sub-components (defined outside HomeScreen to avoid re-mount on render)
// ============================================================================

interface HeaderRightProps {
  onCharityPress: () => void;
  onLeaderboardPress: () => void;
}

const HomeHeaderRight: React.FC<HeaderRightProps> = ({ onCharityPress, onLeaderboardPress }) => {
  const { t } = useTranslation();

  return (
    <View style={headerRightStyles.row}>
      <Pressable
        onPress={onCharityPress}
        style={headerRightStyles.button}
        accessibilityLabel={t('home.a11yCharity')}
        accessibilityHint={t('home.a11yCharityHint')}
        accessibilityRole='button'
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      >
        <Image
          source={heartInHandsImg}
          style={headerRightStyles.icon}
          accessibilityIgnoresInvertColors
        />
      </Pressable>
      <Pressable
        onPress={onLeaderboardPress}
        style={headerRightStyles.button}
        accessibilityLabel={t('home.a11yLeaderboard')}
        accessibilityHint={t('home.a11yLeaderboardHint')}
        accessibilityRole='button'
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      >
        <Image
          source={surpriseBoxImg}
          style={[headerRightStyles.icon, headerRightStyles.surpriseIcon]}
          accessibilityIgnoresInvertColors
        />
      </Pressable>
    </View>
  );
};

const headerRightStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    marginEnd: sp[3],
    paddingTop: 8,
    paddingBottom: 4,
  },
  button: { padding: 8, marginStart: 8 },
  icon: { width: 28, height: 28 },
  surpriseIcon: { width: 24, height: 24 },
});

// ============================================================================
// Types
// ============================================================================

interface HomeScreenProps {
  navigation: HomeScreenNavigationProp;
}

// ============================================================================
// Main Component
// ============================================================================

/**
 * HomeScreen Component
 *
 * Responsibilities:
 * - Orchestrate child components
 * - Manage modal visibility
 * - Handle navigation
 * - Coordinate location setup
 *
 * Best Practice: Keep parent component thin - delegate logic to hooks and components
 */
/** The sections never change, so one list for every render. */
const SECTIONS = buildHomeSections();

/** Config by section id, so renderSection is a lookup rather than a switch. */
const OFFER_SECTION_BY_ID = Object.fromEntries(
  HOME_OFFER_SECTIONS.map(section => [section.id, section]),
) as Record<HomeOfferSectionId, (typeof HOME_OFFER_SECTIONS)[number]>;

export const HomeScreen: React.FC<HomeScreenProps> = ({ navigation }) => {
  // Content runs under the absolutely-positioned tab bar, so the list has to
  // pad itself or its last row can never be scrolled clear of the shape.
  const tabBarInset = useFloatingTabBarContentInset(styles.scrollContent);
  const theme = useTheme();
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const queryClient = useQueryClient();
  const prefetchOffer = usePrefetchOffer();

  // ──────────────────────────────────────────────────────────────────────────
  // Location Picker State & Search
  // ──────────────────────────────────────────────────────────────────────────

  const [isCharitySheetVisible, setIsCharitySheetVisible] = useState(false);

  // ============================================================================
  // Custom Hooks - Centralized Logic
  // ============================================================================

  /**
   * Location hook - GPS and manual location management
   * (Must be above useLocationSearch so coordinates are available for geo-ranking)
   */
  const {
    coordinates,
    hasLocation,
    isLoading: isLocationLoading,
    requestLocation,
    setManualLocationValue,
    manualLocationName,
    gpsLocationName,
    source,
  } = useLocation();

  // Stable coords for geo-ranking. Depending on raw lat/lng would recompute on
  // every GPS sample — the receiver jitters by metres while standing still, and
  // each change refires the offer queries. Rounding to one decimal (~11km) means
  // the identity only changes when the user has meaningfully moved.
  //
  // Extracted to named variables because the rule cannot statically check an
  // expression written inline in the dependency array.
  const isAuthenticated = useSelector((state: RootState) => state.auth.isAuthenticated);

  /**
   * Filters hook - Centralized filter state management
   * Handles: filter state, search query, debouncing, persistence, analytics
   */
  const {
    filters,
    searchQuery,
    filterParams,
    setSearchQuery,
    handleApplyFilters,
    handleClearAllFilters,
    handleRemoveOfferType,
    handleToggleEstablishmentCategory,
    handleRemoveCuisineType,
    handleRemoveCategory,
  } = useHomeFilters();

  /**
   * Offers hook - Centralized data fetching with lazy loading
   * Features: priority-based loading, request cancellation, centralized refetch
   */
  const {
    urgentOffers,
    hottestDeals,
    pickupTodayOffers,
    pickupTomorrowOffers,
    isLoading,
    errors,
    refetch,
  } = useHomeOffers(coordinates ?? undefined, filterParams);

  /**
   * Location setup hook - First-time setup and cross-device sync
   * Features: backend restoration, GPS fallback, modal management
   */
  const { showLocationSelectionModal, locationError, handleLocationSelection } = useLocationSetup(
    hasLocation,
    isAuthenticated,
    requestLocation,
    setManualLocationValue,
  );

  // ============================================================================
  // Local State - UI Control
  // ============================================================================

  const { recentLocations, saveToRecentLocations } = useRecentLocations();

  const locationPicker = useLocationPicker({
    coordinates,
    requestLocation,
    setManualLocationValue,
    saveToRecentLocations,
    dispatch,
  });

  const [isFilterVisible, setIsFilterVisible] = useState(false);
  const scrollRef = useRef<ScrollViewInstance>(null);

  /**
   * Re-tapping the Home tab while Home is on screen scrolls to the top
   * (React Navigation's own useScrollToTop) and refreshes the offers.
   *
   * `tabPress` also fires for the press that brings the user back from another
   * tab. That press only switches tabs: Home keeps its scroll position and its
   * cache, as every tab app does. It used to scroll to the top and refetch
   * everything on every return.
   */
  useScrollToTop(scrollRef);
  useEffect(() => {
    // HomeScreen is a grandchild of BottomTab (HomeStack > HomeScreen), and
    // tabPress only fires on direct BottomTab children, so we listen on the parent.
    const tabNavigator = navigation.getParent();
    if (!tabNavigator) return;

    const unsubscribe = (
      tabNavigator as unknown as {
        addListener: (event: string, callback: () => void) => () => void;
      }
    ).addListener('tabPress', () => {
      // tabPress fires before the tab switches, so focused here means Home was
      // already the screen on show; a press arriving from another tab is not.
      if (!navigation.isFocused()) return;
      refetch.all().catch(() => undefined);
      queryClient.invalidateQueries({ queryKey: DONATION_STATS_QUERY_KEY }).catch(() => undefined);
      queryClient
        .invalidateQueries({ queryKey: MONTHLY_BAG_GOAL_QUERY_KEY })
        .catch(() => undefined);
    });
    return unsubscribe;
  }, [navigation, refetch, queryClient]);

  // ============================================================================
  // Effects
  // ============================================================================

  /**
   * Trigger reverse geocoding on mount if GPS location exists but name is missing
   * This handles cases where:
   * - App is restarted with persisted GPS coordinates
   * - Location was set before reverse geocoding feature was added
   * - Previous reverse geocoding attempt failed
   */
  useEffect(() => {
    if (source === 'gps' && coordinates && gpsLocationName == null) {
      Logger.debug(
        '[HomeScreen] GPS location exists but name missing, triggering reverse geocoding',
      );
      dispatch(reverseGeocodeAsync(coordinates))
        .unwrap()
        .then(() => {
          Logger.debug('[HomeScreen] ✅ Reverse geocoding completed on mount');
        })
        .catch((error: unknown) => {
          Logger.warn('[HomeScreen] ⚠️ Reverse geocoding failed on mount', {
            error: String(error),
          });
        });
    }
  }, [source, coordinates, gpsLocationName, dispatch]);

  /**
   * 🆕 Load recent locations from AsyncStorage on mount
   * Non-blocking: Runs in background, doesn't affect UI render
   */

  // ============================================================================
  // Header Override - Control LocationHeader from this screen
  // ============================================================================

  /**
   * Override the header to control location picker from this screen
   * Add notification and surprise box icons on the right
   * Uses useLayoutEffect to update synchronously before paint
   */
  const handleCharityPress = useCallback(() => setIsCharitySheetVisible(true), []);
  const handleLeaderboardPress = useCallback(
    () => navigation.navigate('Leaderboard'),
    [navigation],
  );
  const handleLocationPress = locationPicker.open;

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: () => <LocationHeader onPress={handleLocationPress} />,
      headerRight: () => (
        <HomeHeaderRight
          onCharityPress={handleCharityPress}
          onLeaderboardPress={handleLeaderboardPress}
        />
      ),
    });
  }, [navigation, handleCharityPress, handleLeaderboardPress, handleLocationPress]);

  // ============================================================================
  // Callbacks - Event Handlers
  // ============================================================================

  /**
   * 🆕 Save location to recent locations (non-blocking)
   * Deduplicates by coordinates, keeps max 5, persists to AsyncStorage as side effect
   */

  /**
   * Handle pull-to-refresh
   * Wrapped to prevent returning promise to event handler
   */
  const refreshAll = useCallback(
    () =>
      Promise.all([
        refetch.all(),
        queryClient.invalidateQueries({ queryKey: DONATION_STATS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: MONTHLY_BAG_GOAL_QUERY_KEY }),
      ]),
    [refetch, queryClient],
  );
  const { refreshing, onRefresh: handleRefresh } = usePullToRefresh(refreshAll);

  /**
   * Navigate to offer details — prefetch before navigate so data is in cache during transition
   */
  const handleOfferPress = useCallback(
    (offerId: string) => {
      if (__DEV__) {
        Logger.debug('[HomeScreen] handleOfferPress called', { offerId });
      }
      prefetchOffer(offerId);
      navigation.navigate('OfferDetails', { offerId });
    },
    [navigation, prefetchOffer],
  );

  /**
   * Navigate to search with "See All"
   */
  const handleSeeAll = useCallback(() => {
    navigation.navigate('Search');
  }, [navigation]);

  /**
   * Wrapped location selection handler
   * Prevents returning promise to event handler
   */
  const handleLocationSelectionWrapper = useCallback(
    (selected: { latitude: number; longitude: number }, name: string) => {
      void handleLocationSelection(selected, name);
    },
    [handleLocationSelection],
  );

  // ============================================================================
  // Location Picker Handlers
  // ============================================================================

  // ============================================================================
  // Section Data
  // ============================================================================

  /**
   * The per-section query state, keyed the same way as HOME_OFFER_SECTIONS.
   *
   * Its identity changes whenever any offer data does, which is what makes
   * renderSection's identity change — and that is the signal that rebuilds the
   * section elements (see `sectionElements` below).
   */
  const offerSectionData = useMemo(
    () => ({
      urgentOffers: {
        offers: urgentOffers,
        isLoading: isLoading.urgent,
        error: errors.urgent,
        onRefetch: refetch.urgent,
      },
      hottestDeals: {
        offers: hottestDeals?.data,
        isLoading: isLoading.hottest,
        error: errors.hottest,
        onRefetch: refetch.hottest,
      },
      pickupToday: {
        offers: pickupTodayOffers,
        isLoading: isLoading.pickupToday,
        error: errors.pickupToday,
        onRefetch: refetch.pickupToday,
      },
      pickupTomorrow: {
        offers: pickupTomorrowOffers,
        isLoading: isLoading.pickupTomorrow,
        error: errors.pickupTomorrow,
        onRefetch: refetch.pickupTomorrow,
      },
    }),
    [
      urgentOffers,
      hottestDeals,
      pickupTodayOffers,
      pickupTomorrowOffers,
      isLoading,
      errors,
      refetch,
    ],
  );

  /**
   * Every section still loading with nothing cached — a genuine cold start
   * rather than a refetch. Only then is the skeleton right; showing it while
   * cached offers exist would blank content the user can already see.
   */
  const isInitialLoading = useMemo(
    () =>
      Object.values(offerSectionData).every(
        section => section.isLoading && section.offers?.length == null,
      ),
    [offerSectionData],
  );

  const openFilters = useCallback(() => setIsFilterVisible(true), []);

  // ============================================================================
  // Section Rendering
  // ============================================================================

  /**
   * Render each section based on its type
   * Single switch statement handles all section types
   */
  const renderSection = useCallback(
    (item: Section) => {
      switch (item.type) {
        case 'searchBar': {
          if (isInitialLoading) {
            return <SkeletonHomeSearchBar testID='skeleton-home-search-bar' />;
          }

          return (
            <HomeSearchBar
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              filters={filters}
              onFilterPress={openFilters}
              onRemoveOfferType={handleRemoveOfferType}
              onRemoveCuisineType={handleRemoveCuisineType}
              onRemoveCategory={handleRemoveCategory}
              onClearAllFilters={handleClearAllFilters}
            />
          );
        }

        case 'categoryRail': {
          /*
           * Deliberately NOT gated on `isInitialLoading`.
           *
           * The rail has no data dependency — eight frozen categories and
           * bundled artwork — so a skeleton here would be a loading state for
           * something that never loads. It also withheld the control during
           * exactly the window where using it pays most: a category tapped
           * before the first fetch narrows that fetch, instead of forcing a
           * second one afterwards.
           *
           * `SkeletonHomeCategoryRail` was deleted as unused (knip). If a
           * surface ever composes this rail with genuinely remote data
           * (per-category counts), restore it from git history rather than
           * gating this rail on the offer queries.
           */
          return (
            <HomeCategoryRail
              selectedTypes={filters.establishmentTypes}
              onToggleCategory={handleToggleEstablishmentCategory}
            />
          );
        }

        case 'heroCarousel':
          return (
            <HomeHeroCarousel
              onImpactPress={handleCharityPress}
              onPrizePress={handleLeaderboardPress}
            />
          );

        // All four carousels take the same shape; only their copy and data
        // differ, and both come from the table. See HOME_OFFER_SECTIONS.
        case 'urgentOffers':
        case 'hottestDeals':
        case 'pickupToday':
        case 'pickupTomorrow': {
          const config = OFFER_SECTION_BY_ID[item.type];
          const data = offerSectionData[item.type];

          return (
            <HomeOfferSection
              title={t(config.titleKey) + config.titleSuffix}
              offers={data.offers}
              isLoading={data.isLoading}
              error={data.error}
              onRefetch={data.onRefetch}
              onOfferPress={handleOfferPress}
              onSeeAllPress={handleSeeAll}
              emptyMessage={t(config.emptyKey)}
              emptySubtext={t(config.subtextKey)}
              testIDPrefix={config.section.testIDPrefix}
              mascotVariant={config.mascotVariant}
              mascotCopy={t(config.mascotCopyKey)}
            />
          );
        }

        default:
          return null;
      }
    },
    [
      searchQuery,
      setSearchQuery,
      filters,
      handleRemoveOfferType,
      handleToggleEstablishmentCategory,
      handleRemoveCuisineType,
      handleRemoveCategory,
      handleClearAllFilters,
      openFilters,
      isInitialLoading,
      offerSectionData,
      handleOfferPress,
      handleSeeAll,
      handleCharityPress,
      handleLeaderboardPress,
      t,
    ],
  );

  /**
   * The sections as elements, rebuilt only when `renderSection` changes - the
   * signal FlashList's `extraData` used. The section components are memoised
   * themselves; this saves calling `renderSection` and allocating seven
   * elements on renders that change nothing in them (a sheet opening, the
   * refresh spinner).
   */
  const sectionElements = useMemo(
    () =>
      SECTIONS.map(section => (
        <React.Fragment key={section.id}>{renderSection(section)}</React.Fragment>
      )),
    [renderSection],
  );

  // ============================================================================
  // Render
  // ============================================================================

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <FloatingVoteTab />
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={tabBarInset}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={theme.colors.primary}
            accessibilityLabel={refreshing ? t('home.a11yRefreshing') : t('home.a11yPullRefresh')}
            accessibilityHint={t('home.a11yPullRefreshHint')}
          />
        }
        accessibilityLabel={t('home.a11yHomeContent')}
        accessibilityHint={t('home.a11yHomeContentHint')}
        testID='home-screen-scroll'
      >
        {sectionElements}
      </ScrollView>

      {/* Location Selection Modal - First time setup */}
      <LocationSelectionModal
        visible={showLocationSelectionModal}
        onLocationSelect={handleLocationSelectionWrapper}
        isLoading={isLocationLoading}
        error={locationError ? t(`location.errors.${locationError}`) : null}
        testID='location-selection-modal'
      />

      {/* Filter Bottom Sheet */}
      <FilterBottomSheet
        visible={isFilterVisible}
        filters={filters}
        onClose={() => setIsFilterVisible(false)}
        onApply={handleApplyFilters}
        onClear={handleClearAllFilters}
      />

      {/* Charity Donation Info Bottom Sheet */}
      <CharityDonationBottomSheet
        visible={isCharitySheetVisible}
        onClose={() => setIsCharitySheetVisible(false)}
      />

      {/* Location Picker Bottom Sheet */}
      <LocationPickerBottomSheet
        visible={locationPicker.isVisible}
        currentLocation={manualLocationName}
        recentLocations={recentLocations}
        searchResults={locationPicker.searchResults}
        isLoadingGPS={locationPicker.isLoadingGPS}
        isSearching={locationPicker.isSearching}
        searchQuery={locationPicker.searchQuery}
        onClose={locationPicker.close}
        onUseCurrentLocation={locationPicker.onUseCurrentLocation}
        onSelectLocation={locationPicker.onSelectLocation}
        onSearchChange={locationPicker.onSearchChange}
      />
    </View>
  );
};

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 32,
  },
});
