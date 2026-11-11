/**
 * Orders Screen
 * Displays the authenticated consumer's orders in two tabs: Active / History.
 *
 * Data flow:
 *   useOrders → ordersService.getMyOrdersCursor → FlashList<OrderCard>
 *
 * Design spec: apps/check.md
 *   - Pill-style segmented control with count badge
 *   - OrderCard with absolute status badge, strikethrough price, "Go now!" pulse
 *   - Skeleton loading state
 *   - Contextual empty states per tab
 */

import { FlashList } from '@shopify/flash-list';
import React, { useCallback, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  StyleSheet,
  RefreshControl,
  Platform,
  Pressable,
  ScrollView,
  type RefreshControlProps,
} from 'react-native';

import { BusyIndicator, Text, Icon, Button } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { colorTokens } from '@/design-system/tokens/colors';

import { OrderCard } from '../components/OrderCard';
import { SkeletonOrderCard } from '../components/SkeletonOrderCard';
import { useOrders, usePrefetchOrder } from '../hooks/useOrders';

import type { Order } from '../types/order.types';
import type { OrdersScreenNavigationProp } from '@/navigation/types';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useFloatingTabBarContentInset } from '@/navigation/hooks/useFloatingTabBarInset';

const { base: sp } = spacingTokens;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type TabKey = 'active' | 'history';

interface OrdersScreenProps {
  navigation: OrdersScreenNavigationProp;
}

const TAB_BORDER = colorTokens.base.neutral[100];
const BRAND_PRIMARY = colorTokens.base.primary[500];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const WHITE = '#FFFFFF';
const BADGE_BACKGROUND = colorTokens.base.neutral[200];
const BADGE_ACTIVE_BACKGROUND = 'rgba(255, 255, 255, 0.25)';
const TEXT_TERTIARY = colorTokens.base.neutral[700];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const STEP_BACKGROUND = '#D1FAE5';

// ---------------------------------------------------------------------------
// Skeleton list (loading state)
// ---------------------------------------------------------------------------

const SKELETON_COUNT = 4;
const SKELETON_DATA = Array.from({ length: SKELETON_COUNT }, (_, i) => ({ key: String(i) }));

const SkeletonList: React.FC = () => (
  <View style={styles.listContent}>
    {SKELETON_DATA.map(item => (
      <SkeletonOrderCard key={item.key} />
    ))}
  </View>
);

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

/**
 * Shown when the orders request fails.
 *
 * Follows the same shape as the error card on FavoritesScreen: icon, what went
 * wrong, what to do, and a retry. The point of a distinct state is that a user
 * whose request failed must not be told they have no orders.
 */
const OrdersErrorState: React.FC<{ onRetry: () => void }> = ({ onRetry }) => {
  const { t } = useTranslation();

  return (
    <View style={styles.emptyState} testID='orders-error-state'>
      <Icon
        name='alert-circle-outline'
        family='Ionicons'
        size={48}
        color={colorTokens.base.error[500]}
      />
      <Text variant='sectionTitle' style={styles.emptyTitle}>
        {t('orders.failedToLoad')}
      </Text>
      <Text variant='body.medium' style={styles.emptySubtitle}>
        {t('orders.failedMessage')}
      </Text>
      <Button variant='primary' size='md' onPress={onRetry} testID='orders-error-retry'>
        {t('common.tryAgain')}
      </Button>
    </View>
  );
};

interface EmptyStateProps {
  tab: TabKey;
  onBrowse: () => void;
  /** The list's own pull-to-refresh, so an order placed elsewhere can be pulled in here too. */
  refreshControl: React.ReactElement<RefreshControlProps>;
}

/**
 * Scrolls, and clears the floating tab bar, like the list it replaces. It was a
 * fixed centred View: in French, or at a large font size, the "How it works"
 * card ran under the tab bar and its third step could not be reached.
 * `flexGrow` keeps it centred while it fits. It takes the list's pull to
 * refresh (usePullToRefresh): with no orders yet there was no way to read the
 * list again short of leaving the tab.
 */
const EmptyState: React.FC<EmptyStateProps> = ({ tab, onBrowse, refreshControl }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const contentStyle = useFloatingTabBarContentInset(styles.emptyScrollContent);

  return (
    <ScrollView
      contentContainerStyle={contentStyle}
      showsVerticalScrollIndicator={false}
      refreshControl={refreshControl}
      testID='orders-empty-scroll'
    >
      <View style={styles.emptyState}>
        <View style={[styles.emptyIconCircle, { backgroundColor: theme.colors.surfaceContainer }]}>
          <Icon
            name={tab === 'active' ? 'receipt-outline' : 'time-outline'}
            family='Ionicons'
            size={56}
            color={colorTokens.light.onSurfaceVariant}
          />
        </View>

        <Text variant='sectionTitle' style={styles.emptyTitle}>
          {tab === 'active' ? t('orders.noActiveOrders') : t('orders.noOrderHistory')}
        </Text>

        <Text variant='body.medium' style={styles.emptySubtitle}>
          {tab === 'active' ? t('orders.activeEmptyMessage') : t('orders.historyEmptyMessage')}
        </Text>

        {tab === 'active' && (
          <Button
            variant='primary'
            size='lg'
            onPress={onBrowse}
            leftIcon='restaurant-outline'
            leftIconFamily='Ionicons'
            style={styles.browseButton}
            accessibilityLabel={t('orders.browseOffers')}
            accessibilityHint={t('orders.a11yDiscoverOffersHint')}
          >
            {t('orders.browseOffers')}
          </Button>
        )}

        {/* How It Works card (only on active tab) */}
        {tab === 'active' && (
          <View style={styles.howItWorksCard}>
            <Text variant='cardTitle' style={styles.howItWorksTitle}>
              {t('orders.howItWorks')}
            </Text>

            <View style={styles.stepRow}>
              <View style={styles.stepDot}>
                <Text variant='number' style={styles.stepNum}>
                  1
                </Text>
              </View>
              <Text variant='body.medium' style={styles.stepText}>
                {t('orders.step1')}
              </Text>
            </View>
            <View style={styles.stepRow}>
              <View style={styles.stepDot}>
                <Text variant='number' style={styles.stepNum}>
                  2
                </Text>
              </View>
              <Text variant='body.medium' style={styles.stepText}>
                {t('orders.step2')}
              </Text>
            </View>
            <View style={styles.stepRow}>
              <View style={styles.stepDot}>
                <Text variant='number' style={styles.stepNum}>
                  3
                </Text>
              </View>
              <Text variant='body.medium' style={styles.stepText}>
                {t('orders.step3')}
              </Text>
            </View>
          </View>
        )}
      </View>
    </ScrollView>
  );
};

// ---------------------------------------------------------------------------
// Tab Pill
// ---------------------------------------------------------------------------

interface TabPillProps {
  label: string;
  count: number;
  isActive: boolean;
  onPress: () => void;
}

const TabPill: React.FC<TabPillProps> = ({ label, count, isActive, onPress }) => {
  const { t } = useTranslation();

  return (
    <Pressable
      onPress={onPress}
      style={[styles.tabPill, isActive && styles.tabPillActive]}
      android_ripple={{ color: 'rgba(0, 82, 80, 0.1)', borderless: false }}
      accessibilityRole='tab'
      accessibilityState={{ selected: isActive }}
      accessibilityLabel={t('orders.a11yOrderTab', { label, count })}
      accessibilityHint={t('orders.a11yOrderTabHint')}
    >
      <Text variant='button' style={[styles.tabPillText, isActive && styles.tabPillTextActive]}>
        {label}
      </Text>
      {count > 0 && (
        <View style={[styles.tabCountBadge, isActive && styles.tabCountBadgeActive]}>
          <Text
            variant='badge'
            style={[styles.tabCountText, isActive && styles.tabCountTextActive]}
          >
            {count}
          </Text>
        </View>
      )}
    </Pressable>
  );
};

// ---------------------------------------------------------------------------
// Main Screen
// ---------------------------------------------------------------------------

export const OrdersScreen: React.FC<OrdersScreenProps> = ({ navigation }) => {
  // Content runs under the absolutely-positioned tab bar, so the list has to
  // pad itself or its last row can never be scrolled clear of the shape.
  const tabBarInset = useFloatingTabBarContentInset(styles.listContent);
  const { t } = useTranslation();
  const theme = useTheme();
  const [selectedTab, setSelectedTab] = useState<TabKey>('active');

  const { activeOrders, historyOrders, isLoading, refetch, loadMore, isFetchingNextPage, error } =
    useOrders();
  const pull = usePullToRefresh(refetch);
  const prefetchOrder = usePrefetchOrder();

  const currentOrders = useMemo(
    () => (selectedTab === 'active' ? activeOrders : historyOrders),
    [selectedTab, activeOrders, historyOrders],
  );

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const handleOrderPress = useCallback(
    (order: Order) => {
      prefetchOrder(order._id);
      navigation.navigate('OrderDetails', { orderId: order._id });
    },
    [navigation, prefetchOrder],
  );

  const handleBrowseOffers = useCallback(() => {
    navigation.jumpTo('Home');
  }, [navigation]);

  const handleRefresh = useCallback(() => {
    void refetch();
  }, [refetch]);

  // ---------------------------------------------------------------------------
  // Render helpers
  // ---------------------------------------------------------------------------

  const renderOrderCard = useCallback(
    ({ item }: { item: Order }) => <OrderCard order={item} onPress={handleOrderPress} />,
    [handleOrderPress],
  );

  const keyExtractor = useCallback((item: Order) => item._id, []);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  // One pull-to-refresh for the list and its empty state: it spins only for a pull.
  const refreshControl = (
    <RefreshControl
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
      tintColor={theme.colors.primary}
      colors={[theme.colors.primary]}
    />
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* ── Tab Bar ── */}
      <View style={styles.tabBar}>
        <TabPill
          label={t('orders.active')}
          count={activeOrders.length}
          isActive={selectedTab === 'active'}
          onPress={() => setSelectedTab('active')}
        />
        <TabPill
          label={t('orders.history')}
          count={historyOrders.length}
          isActive={selectedTab === 'history'}
          onPress={() => setSelectedTab('history')}
        />
      </View>

      {/* ── Content ── */}
      {isLoading ? (
        <SkeletonList />
      ) : error ? (
        /*
         * Checked before the empty case on purpose. A failed fetch leaves
         * `currentOrders` empty, so without this branch a network error renders
         * as "you have no orders" - the user is told a falsehood about their
         * own data and given no way to retry.
         */
        <OrdersErrorState onRetry={handleRefresh} />
      ) : currentOrders.length === 0 ? (
        <EmptyState
          tab={selectedTab}
          onBrowse={handleBrowseOffers}
          refreshControl={refreshControl}
        />
      ) : (
        <FlashList
          data={currentOrders}
          renderItem={renderOrderCard}
          keyExtractor={keyExtractor}
          estimatedItemSize={152}
          contentContainerStyle={tabBarInset}
          showsVerticalScrollIndicator={false}
          onEndReached={selectedTab === 'history' ? loadMore : undefined}
          onEndReachedThreshold={0.5}
          ListFooterComponent={
            isFetchingNextPage && selectedTab === 'history' ? (
              // The footer holds its height; the indicator shows only past 300 ms.
              <View style={styles.loadingFooter}>
                <BusyIndicator busy testID='orders-next-page-busy' />
              </View>
            ) : null
          }
          refreshControl={refreshControl}
        />
      )}
    </View>
  );
};

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },

  // Tab bar
  tabBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: sp[3],
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: TAB_BORDER,
  },
  tabPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: TAB_BORDER,
    gap: 6,
  },
  tabPillActive: {
    backgroundColor: BRAND_PRIMARY,
  },
  tabPillText: {
    color: TEXT_SECONDARY,
  },
  tabPillTextActive: {
    color: WHITE,
  },
  tabCountBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: BADGE_BACKGROUND,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  tabCountBadgeActive: {
    backgroundColor: BADGE_ACTIVE_BACKGROUND,
  },
  tabCountText: {
    color: TEXT_TERTIARY,
  },
  tabCountTextActive: {
    color: WHITE,
  },

  // List
  listContent: {
    padding: 16,
    paddingBottom: 32,
  },
  loadingFooter: {
    paddingVertical: 16,
    // A small ActivityIndicator's height, held while the indicator waits its 300 ms.
    minHeight: 16 * 2 + 20,
  },

  // Empty state
  emptyScrollContent: {
    flexGrow: 1,
  },
  emptyState: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
    paddingBottom: 40,
  },
  emptyIconCircle: {
    width: 112,
    height: 112,
    borderRadius: 56,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  emptyTitle: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: 8,
  },
  emptySubtitle: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: 24,
  },
  browseButton: {
    minWidth: 200,
    marginBottom: 32,
  },

  // How it works
  howItWorksCard: {
    width: '100%',
    backgroundColor: WHITE,
    borderRadius: 16,
    padding: sp[5],
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 12,
      },
      android: { elevation: 2 },
    }),
  },
  howItWorksTitle: {
    color: TEXT_PRIMARY,
    marginBottom: 16,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: sp[3],
  },
  stepDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: STEP_BACKGROUND,
    alignItems: 'center',
    justifyContent: 'center',
    marginEnd: sp[3],
  },
  stepNum: {
    color: BRAND_PRIMARY,
  },
  stepText: {
    color: TEXT_TERTIARY,
    flex: 1,
  },
});
