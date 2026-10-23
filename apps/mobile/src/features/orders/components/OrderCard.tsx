/**
 * OrderCard Component
 * Premium order list card matching the check.md design spec.
 *
 * Layout (top → bottom):
 *   ┌────────────────────────────────────────┐
 *   │ [IMG]  Title               [STATUS]    │  ← absolute badge top-right
 *   │        Establishment                   │
 *   │        #ORD-XXXX                       │
 *   │                                        │
 *   │  clock  Pickup Today: 14:00 - 16:00    │  ← pulsing dot if within window
 *   │  ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─  │
 *   │  2× Bags    ~~24.00~~  12.00 TND       │  ← strikethrough original
 *   └────────────────────────────────────────┘
 *
 * Interactions:
 *   - Android: Ripple effect via Pressable android_ripple
 *   - iOS: Opacity feedback via Pressable style callback
 */

import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable, Platform, Animated } from 'react-native';
import FastImage from 'react-native-fast-image';

import { Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { colorTokens } from '@/design-system/tokens/colors';
import { usePressGuard } from '@/hooks/usePressGuard';
import { Logger } from '@/utils/logger';

import {
  OrderStatus,
  getEstablishmentName,
  getEstablishmentImage,
  getOfferImage,
} from '../types/order.types';

import { getStatusBadge } from '../utils/orderStatus';

import type { Order } from '../types/order.types';
import type { Translate } from '@/i18n/translate';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

const NO_ITEMS: readonly never[] = Object.freeze([]);

// ---------------------------------------------------------------------------
// Status config - badge colours (labels are translated: getStatusBadge)
// ---------------------------------------------------------------------------

interface StatusConfig {
  bg: string;
  text: string;
}

const STATUS_CONFIG: Record<string, StatusConfig> = {
  [OrderStatus.PENDING]: { bg: '#FEF3C7', text: '#92400E' },
  [OrderStatus.RESERVED]: { bg: '#DBEAFE', text: '#1E40AF' },
  [OrderStatus.CONFIRMED]: { bg: '#DBEAFE', text: '#1E40AF' },
  [OrderStatus.READY_FOR_PICKUP]: { bg: '#D1FAE5', text: '#065F46' },
  [OrderStatus.PICKED_UP]: { bg: '#D1FAE5', text: '#065F46' },
  [OrderStatus.COMPLETED]: { bg: '#D1FAE5', text: '#065F46' },
  [OrderStatus.PENDING_PAYMENT]: { bg: '#FEF3C7', text: '#92400E' },
  [OrderStatus.CANCELLED]: { bg: '#FEE2E2', text: '#991B1B' },
  [OrderStatus.EXPIRED]: {
    bg: colorTokens.base.neutral[100],
    text: colorTokens.base.neutral[700],
  },
  [OrderStatus.REFUNDED]: {
    bg: colorTokens.base.neutral[100],
    text: colorTokens.base.neutral[700],
  },
};

const DEFAULT_STATUS: StatusConfig = {
  bg: colorTokens.base.neutral[100],
  text: colorTokens.base.neutral[700],
};
/*
 * Status tints stay literal - audit M18. The theme's own on*Container /
 * *Container pairs fail AA on four of eight combinations, so migrating these
 * would swap a hardcoded palette for a measurably worse tokenised one. They are
 * light-only, which is why this card is theme-aware and its badges are not yet.
 */
const SUCCESS_SOFT = '#D1FAE5';
const SUCCESS_TEXT = '#065F46';
const SHADOW = '#000';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Check if current time is within the pickup window */
export function isWithinPickupWindow(order: Order): boolean {
  try {
    const timeSlot = order.pickupDetails?.timeSlot;
    if (!timeSlot?.startTime || !timeSlot?.endTime || !order.pickupDetails?.scheduledDate) {
      return false;
    }

    const now = new Date();
    const scheduledDate = new Date(order.pickupDetails.scheduledDate);

    // Only check if it's the same day
    if (
      now.getFullYear() !== scheduledDate.getFullYear() ||
      now.getMonth() !== scheduledDate.getMonth() ||
      now.getDate() !== scheduledDate.getDate()
    ) {
      return false;
    }

    const startParts = timeSlot.startTime.split(':').map(Number);
    const endParts = timeSlot.endTime.split(':').map(Number);
    const startH = startParts[0];
    const startM = startParts[1];
    const endH = endParts[0];
    const endM = endParts[1];

    if (startH == null || startM == null || endH == null || endM == null) {
      return false;
    }

    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    return nowMinutes >= startMinutes && nowMinutes <= endMinutes;
  } catch {
    return false;
  }
}

/**
 * Pickup date label: "Today", "Tomorrow", or a short date in the viewer's
 * locale. Takes `t` and the locale rather than hardcoding English, so the
 * pickup row reads "Retrait Aujourd'hui" in French, not "Retrait Today".
 */
export function formatPickupDate(
  scheduledDate: string | undefined,
  t: Translate,
  locale: string,
): string {
  if (!scheduledDate) return '';
  try {
    const date = new Date(scheduledDate);
    if (Number.isNaN(date.getTime())) return scheduledDate;
    const now = new Date();

    const isToday =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();

    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow =
      date.getFullYear() === tomorrow.getFullYear() &&
      date.getMonth() === tomorrow.getMonth() &&
      date.getDate() === tomorrow.getDate();

    if (isToday) return t('orders.pickupDayToday', {});
    if (isTomorrow) return t('orders.pickupDayTomorrow', {});

    return date.toLocaleDateString(locale, {
      month: 'short',
      day: 'numeric',
      year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    });
  } catch {
    return scheduledDate;
  }
}

// ---------------------------------------------------------------------------
// Pulsing Dot (for "Go now!" indicator)
// ---------------------------------------------------------------------------

const PulsingDot: React.FC = () => {
  const styles = useStyles();
  const [pulseAnim] = useState(() => new Animated.Value(1));

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 0.3,
          duration: 800,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 800,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [pulseAnim]);

  return <Animated.View style={[styles.pulsingDot, { opacity: pulseAnim }]} />;
};

// ---------------------------------------------------------------------------
// OrderCard
// ---------------------------------------------------------------------------

interface OrderCardProps {
  order: Order;
  onPress: (order: Order) => void;
}

export const OrderCard: React.FC<OrderCardProps> = memo(({ order, onPress }) => {
  const styles = useStyles();
  const { t, i18n } = useTranslation();
  const rawPress = useCallback(() => onPress(order), [onPress, order]);
  const { guardedPress: handlePress } = usePressGuard(rawPress, 400);
  const statusConfig = STATUS_CONFIG[order.status] ?? DEFAULT_STATUS;
  // The label is translated (same keys as the OrderDetails badge); the tints
  // stay in STATUS_CONFIG (audit M18, see below).
  const statusLabel = t(getStatusBadge(order.status).labelKey);
  const establishmentName = getEstablishmentName(order);

  // Prefer offer image, fall back to establishment image
  const offerImage = getOfferImage(order);
  const establishmentImage = getEstablishmentImage(order);
  const cardImage = offerImage ?? establishmentImage;

  if (__DEV__) {
    Logger.debug(`[OrderCard] #${order.orderNumber} image debug`, {
      offerImage,
      establishmentImage,
      offerId: order.items?.[0]?.offerId,
      establishmentName,
    });
  }

  const items = order.items ?? NO_ITEMS;
  const firstItem = items[0];
  const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
  const currency = order.pricing?.currency ?? 'TND';

  const pickupDetails = order.pickupDetails;
  const timeSlot = pickupDetails?.timeSlot;
  const startTime = timeSlot?.startTime;
  const endTime = timeSlot?.endTime;

  const withinPickupWindow = useMemo(() => isWithinPickupWindow(order), [order]);
  const pickupDateLabel = useMemo(
    () => formatPickupDate(pickupDetails?.scheduledDate, t, i18n.language),
    [pickupDetails?.scheduledDate, t, i18n.language],
  );

  // Original price (before discount) for strikethrough
  const originalTotal = items.reduce((sum, item) => sum + item.originalPrice, 0);
  const hasDiscount =
    originalTotal > (order.pricing?.total ?? 0) && (order.pricing?.discountAmount ?? 0) > 0;

  return (
    <Pressable
      onPress={handlePress}
      android_ripple={{ color: 'rgba(0, 82, 80, 0.08)', borderless: false }}
      style={({ pressed }) => [styles.card, Platform.OS === 'ios' && pressed && styles.cardPressed]}
      accessibilityRole='button'
      accessibilityLabel={t('orders.a11yOrderCard', {
        orderNumber: order.orderNumber,
        title: firstItem?.offerTitle ?? t('orders.order'),
        status: statusLabel,
      })}
      accessibilityHint={t('orders.a11yOrderCardHint')}
    >
      {/* ── Status Badge (absolute top-right) ── */}
      <View style={[styles.statusBadge, { backgroundColor: statusConfig.bg }]}>
        <Text style={[styles.statusText, { color: statusConfig.text }]}>{statusLabel}</Text>
      </View>

      {/* ── Top Row: Image + Info ── */}
      <View style={styles.topRow}>
        {/* Thumbnail — offer image preferred, establishment image fallback */}
        {cardImage ? (
          <FastImage
            source={{
              uri: cardImage,
              priority: FastImage.priority.normal,
              cache: FastImage.cacheControl.immutable,
            }}
            style={styles.thumbnail}
            resizeMode={FastImage.resizeMode.cover}
            accessibilityIgnoresInvertColors
          />
        ) : (
          <View style={styles.thumbnailPlaceholder}>
            <Icon
              name='fast-food'
              family='Ionicons'
              size={28}
              color={colorTokens.light.onSurfaceVariant}
            />
          </View>
        )}

        {/* Info */}
        <View style={styles.infoColumn}>
          <Text style={styles.offerTitle} numberOfLines={1}>
            {firstItem?.offerTitle ?? t('offers.types.surprise_bag')}
          </Text>
          <Text style={styles.establishmentName} numberOfLines={1}>
            {establishmentName}
          </Text>
          <Text style={styles.orderNumber}>#{order.orderNumber}</Text>
        </View>
      </View>

      {/* ── Pickup Time Row ── */}
      {startTime && endTime ? (
        <View style={styles.pickupRow}>
          <Icon
            name='time-outline'
            family='Ionicons'
            size={16}
            color={colorTokens.base.neutral[700]}
          />
          <Text style={styles.pickupText}>
            {t('orders.pickupWindow', {
              date: pickupDateLabel,
              start: startTime,
              end: endTime,
            })}
          </Text>
          {withinPickupWindow && (
            <View style={styles.goNowContainer}>
              <PulsingDot />
              <Text style={styles.goNowText}>{t('orders.goNow')}</Text>
            </View>
          )}
        </View>
      ) : (
        <View style={styles.pickupRow}>
          <Icon
            name='time-outline'
            family='Ionicons'
            size={16}
            color={colorTokens.light.onSurfaceVariant}
          />
          <Text style={styles.pickupText}>{t('orders.pickupTimePending')}</Text>
        </View>
      )}

      {/* ── Dashed Divider ── */}
      <View style={styles.dashedDivider} />

      {/* ── Bottom Row: Quantity + Pricing ── */}
      <View style={styles.bottomRow}>
        <Text style={styles.quantityText}>{t('orders.bagQuantity', { count: totalQuantity })}</Text>

        <View style={styles.priceContainer}>
          {hasDiscount && <Text style={styles.originalPrice}>{originalTotal.toFixed(2)}</Text>}
          <Text style={styles.activePrice}>
            {(order.pricing?.total ?? 0).toFixed(2)} {currency}
          </Text>
        </View>
      </View>
    </Pressable>
  );
});

OrderCard.displayName = 'OrderCard';

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.surface,
      borderRadius: 16,
      padding: 16,
      marginBottom: sp[3],
      position: 'relative',
      ...Platform.select({
        ios: {
          overflow: 'hidden' as const,
          shadowColor: SHADOW,
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.06,
          shadowRadius: 12,
        },
        android: {
          elevation: 3,
        },
      }),
    },
    cardPressed: {
      opacity: 0.85,
    },

    // Status badge — absolute top-right
    statusBadge: {
      position: 'absolute',
      top: 12,
      insetInlineEnd: 12,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 8,
      zIndex: 1,
    },
    statusText: {
      fontSize: 11,
      fontWeight: '700',
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },

    // Top row
    topRow: {
      flexDirection: 'row',
      marginBottom: 14,
      paddingEnd: 80, // Space for absolute status badge
    },
    thumbnail: {
      width: 64,
      height: 64,
      borderRadius: 12,
      backgroundColor: c.surfaceVariant,
    },
    thumbnailPlaceholder: {
      width: 64,
      height: 64,
      borderRadius: 12,
      backgroundColor: c.surfaceVariant,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: c.outlineVariant,
    },
    infoColumn: {
      flex: 1,
      marginStart: sp[3],
      justifyContent: 'center',
    },
    offerTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: c.onBackground,
      lineHeight: 22,
    },
    establishmentName: {
      fontSize: 13,
      fontWeight: '500',
      color: c.onSurfaceVariant,
      marginTop: 2,
    },
    orderNumber: {
      fontSize: 12,
      fontWeight: '600',
      color: colorTokens.light.onSurfaceVariant,
      marginTop: 2,
    },

    // Pickup row
    pickupRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: sp[3],
    },
    pickupText: {
      fontSize: 13,
      fontWeight: '500',
      color: c.onSurfaceVariant,
      marginStart: 6,
      flex: 1,
    },
    goNowContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: SUCCESS_SOFT,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      marginStart: 8,
    },
    goNowText: {
      fontSize: 11,
      fontWeight: '800',
      color: SUCCESS_TEXT,
      marginStart: 4,
      textTransform: 'uppercase',
      letterSpacing: 0.3,
    },
    pulsingDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: c.success,
    },

    // Dashed divider
    dashedDivider: {
      height: 1,
      borderStyle: 'dashed',
      borderWidth: 0.8,
      borderColor: c.outlineVariant,
      marginBottom: sp[3],
    },

    // Bottom row
    bottomRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    quantityText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.onSurfaceVariant,
    },
    priceContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    originalPrice: {
      fontSize: 13,
      fontWeight: '500',
      color: colorTokens.light.onSurfaceVariant,
      textDecorationLine: 'line-through',
    },
    activePrice: {
      fontSize: 16,
      fontWeight: '800',
      color: c.primary,
    },
  }),
);
