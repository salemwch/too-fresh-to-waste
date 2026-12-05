/**
 * Driver Earnings & History
 *
 * Answers the two questions a driver opens the app to ask: what have I made,
 * and what did I deliver. Earnings buckets come from the server (which owns the
 * week/month boundaries) so the client never re-derives money.
 */

import { FlashList } from '@shopify/flash-list';
import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, RefreshControl, StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { DriverLoadingSkeleton } from '../components/DriverLoadingSkeleton';
import { DriverNotificationsCard } from '../components/DriverNotificationsCard';
import { useDriverEarnings, useDriverOrderHistory } from '../hooks/useDriverOrders';
import type { DriverAvailableOrder, DriverEarningsSummary } from '../services/driver.service';

import { useTheme } from '@/design-system/providers';
import { MISSING_VALUE } from '@/utils/strings';

import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const { base: sp, radius } = spacingTokens;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string | undefined): string {
  if (!iso) return MISSING_VALUE;
  try {
    return new Date(iso).toLocaleDateString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return MISSING_VALUE;
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

interface EarningsSummaryProps {
  summary: DriverEarningsSummary;
}

const EarningsSummary: React.FC<EarningsSummaryProps> = ({ summary }) => {
  const styles = useStyles();
  const { t } = useTranslation();

  return (
    <View style={styles.summaryWrapper}>
      {/* Today is the number drivers check most, so it gets the hero treatment. */}
      <View style={styles.heroCard}>
        <Text
          variant='label.medium'
          weight='semibold'
          transform='uppercase'
          color='white'
          style={styles.heroLabel}
        >
          {t('driver.earnedToday')}
        </Text>
        <Text variant='stat' color='white' style={styles.heroAmount}>
          {summary.today.toFixed(3)}{' '}
          <Text variant='title.medium' color='white' style={styles.heroCurrency}>
            {summary.currency}
          </Text>
        </Text>
        <Text variant='body.small' color='white' style={styles.heroMeta}>
          {t('driver.deliveryCount', { count: summary.deliveriesToday })}
        </Text>
      </View>

      <View style={styles.statRow}>
        <View style={styles.statCard}>
          <Text variant='label.medium' transform='uppercase' style={styles.statLabel}>
            {t('driver.thisWeek')}
          </Text>
          <Text variant='price' style={styles.statValue}>
            {summary.thisWeek.toFixed(3)}
          </Text>
        </View>
        <View style={styles.statCard}>
          <Text variant='label.medium' transform='uppercase' style={styles.statLabel}>
            {t('driver.thisMonth')}
          </Text>
          <Text variant='price' style={styles.statValue}>
            {summary.thisMonth.toFixed(3)}
          </Text>
        </View>
      </View>

      <View style={styles.allTimeCard}>
        <View style={styles.allTimeItem}>
          <Text variant='label.medium' transform='uppercase' style={styles.statLabel}>
            {t('driver.allTime')}
          </Text>
          <Text variant='price' style={styles.statValue}>
            {summary.allTime.toFixed(3)} {t('common.currency')}
          </Text>
        </View>
        <View style={styles.allTimeDivider} />
        <View style={styles.allTimeItem}>
          <Text variant='label.medium' transform='uppercase' style={styles.statLabel}>
            {t('driver.deliveries')}
          </Text>
          <Text variant='price' style={styles.statValue}>
            {summary.deliveriesAllTime}
          </Text>
        </View>
      </View>

      <DriverNotificationsCard style={styles.notificationsCard} />

      <Text variant='sectionTitle' style={styles.sectionHeading}>
        {t('driver.pastDeliveries')}
      </Text>
    </View>
  );
};

// ---------------------------------------------------------------------------
// History row
// ---------------------------------------------------------------------------

const HistoryRow: React.FC<{ item: DriverAvailableOrder }> = ({ item }) => {
  const styles = useStyles();
  const { t } = useTranslation();

  return (
    <View style={styles.historyCard}>
      <View style={styles.historyBody}>
        <Text variant='cardTitle' style={styles.historyCity} numberOfLines={1}>
          {item.deliveryAddress?.city ??
            item.establishmentAddress?.city ??
            t('driver.deliveryFallback')}
        </Text>
        <Text variant='body.small' style={styles.historyDate}>
          {formatDate(item.deliveredAt)}
        </Text>
      </View>
      <Text variant='price' style={styles.historyEarnings}>
        +{(item.driverEarnings ?? 0).toFixed(3)}{' '}
        <Text variant='label.medium' weight='semibold' color='success'>
          {t('common.currency')}
        </Text>
      </Text>
    </View>
  );
};

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

export default function DriverEarningsScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const { t } = useTranslation();

  const {
    data: earnings,
    isLoading: earningsLoading,
    refetch: refetchEarnings,
  } = useDriverEarnings();

  const {
    data: history,
    isLoading: historyLoading,
    refetch: refetchHistory,
  } = useDriverOrderHistory(1);

  const refreshAll = useCallback(
    () => Promise.all([refetchEarnings(), refetchHistory()]),
    [refetchEarnings, refetchHistory],
  );
  const { refreshing, onRefresh: handleRefresh } = usePullToRefresh(refreshAll);

  const keyExtractor = useCallback((item: DriverAvailableOrder) => item._id, []);
  const renderItem = useCallback(
    ({ item }: { item: DriverAvailableOrder }) => <HistoryRow item={item} />,
    [],
  );

  if (earningsLoading || historyLoading) {
    return (
      <DriverLoadingSkeleton label={t('driver.loadingEarnings')} testID='driver-earnings-loading' />
    );
  }

  if (!earnings) {
    return (
      <View style={styles.centerContainer}>
        <Text variant='display.medium' style={styles.emptyIcon}>
          ⚠️
        </Text>
        <Text variant='sectionTitle' style={styles.emptyTitle}>
          {t('driver.earningsUnavailable')}
        </Text>
        <Text variant='body.medium' style={styles.emptySubtitle}>
          {t('driver.pullToRetry')}
        </Text>
      </View>
    );
  }

  return (
    <FlashList
      style={styles.container}
      data={history?.orders ?? []}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      ListHeaderComponent={<EarningsSummary summary={earnings} />}
      estimatedItemSize={100}
      ListEmptyComponent={
        <View style={styles.emptyContainer}>
          <Text variant='display.medium' style={styles.emptyIcon}>
            🛵
          </Text>
          <Text variant='sectionTitle' style={styles.emptyTitle}>
            {t('driver.noDeliveriesYet')}
          </Text>
          <Text variant='body.medium' style={styles.emptySubtitle}>
            {t('driver.emptyHistorySubtitle')}
          </Text>
        </View>
      }
      contentContainerStyle={styles.listContent}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={handleRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
        />
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const CARD_SHADOW = Platform.select({
  ios: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
  },
  android: { elevation: 2 },
});

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: c.surfaceVariant },
    listContent: { padding: sp.md, paddingBottom: sp['2xl'] },
    centerContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: sp.lg,
      backgroundColor: c.surfaceVariant,
    },
    loadingTitle: {
      marginTop: sp.md,
      color: c.onSurface,
      textAlign: 'center',
    },

    summaryWrapper: { gap: sp.sm },

    // ── Hero: today ──
    heroCard: {
      backgroundColor: c.primary,
      borderRadius: radius.lg,
      padding: sp.lg,
      ...CARD_SHADOW,
    },
    heroLabel: { opacity: 0.75 },
    heroAmount: { marginTop: sp.xs },
    heroCurrency: { opacity: 0.8 },
    heroMeta: { marginTop: sp.xxs, opacity: 0.8 },

    // ── Week / month ──
    statRow: { flexDirection: 'row', gap: sp.sm },
    statCard: {
      flex: 1,
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      padding: sp.md,
      ...CARD_SHADOW,
    },
    statLabel: {
      color: c.onSurfaceVariant,
    },
    statValue: { marginTop: sp.xxs, color: c.onSurface },

    // ── All time ──
    allTimeCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      padding: sp.md,
      ...CARD_SHADOW,
    },
    allTimeItem: { flex: 1 },
    allTimeDivider: {
      width: 1,
      alignSelf: 'stretch',
      backgroundColor: c.outlineVariant,
      marginEnd: sp.md,
    },

    notificationsCard: { ...CARD_SHADOW },

    sectionHeading: {
      marginTop: sp.md,
      marginBottom: sp.xxs,
      color: c.onSurfaceVariant,
    },

    // ── History ──
    historyCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      padding: sp.md,
      marginBottom: sp.sm,
      ...CARD_SHADOW,
    },
    historyBody: { flex: 1 },
    historyCity: { color: c.onSurface },
    historyDate: { marginTop: 2, color: c.onSurfaceVariant },
    historyEarnings: { color: c.success },

    // ── Empty ──
    emptyContainer: { alignItems: 'center', paddingVertical: sp['2xl'], paddingHorizontal: sp.lg },
    emptyIcon: { marginBottom: sp.sm },
    emptyTitle: {
      color: c.onSurface,
      marginBottom: sp.xxs,
      textAlign: 'center',
    },
    emptySubtitle: {
      color: c.onSurfaceVariant,
      textAlign: 'center',
    },
  }),
);
