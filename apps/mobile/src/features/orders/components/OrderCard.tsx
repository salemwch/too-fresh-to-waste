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

import { offerVisual } from '@foodwaste/shared';
import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable, Platform, Animated } from 'react-native';
import FastImage from 'react-native-fast-image';

import { Icon, Text } from '@/design-system/components/atoms';
import { OfferCover } from '@/design-system/components/molecules/OfferCover';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { colorTokens } from '@/design-system/tokens/colors';
import { usePressGuard } from '@/hooks/usePressGuard';
import { useTunisToday } from '@/hooks/useTunisToday';
import { serverNow } from '@/services/serverClock';
import { Logger } from '@/utils/logger';
import { pickupDateLabel, relativeDay } from '@/utils/pickupDay';
import { DAY_MS, tunisDay, tunisMsIntoDay } from '@/utils/tunisCalendar';

import { OrderStatus, getEstablishmentName, getOfferImage } from '../types/order.types';

import { getStatusBadge } from '../utils/orderStatus';

import type { Order } from '../types/order.types';
import type { Translate } from '@/i18n/translate';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

const NO_ITEMS: readonly never[] = Object.freeze([]);
/** No thumbnail has failed to load yet (frozen: no new array per render). */
const NO_FAILED_URLS: readonly string[] = Object.freeze([]);

// ---------------------------------------------------------------------------
// Status config - badge colours (labels are translated: getStatusBadge)
// ---------------------------------------------------------------------------

interface StatusConfig {
  bg: string;
  text: string;
}

/* One tint per meaning, so a status joins a meaning instead of restating a pair. */
const WAITING_TINT: StatusConfig = { bg: '#FEF3C7', text: '#92400E' };
const IN_PROGRESS_TINT: StatusConfig = { bg: '#DBEAFE', text: '#1E40AF' };
const SUCCESS_TINT: StatusConfig = { bg: '#D1FAE5', text: '#065F46' };
const CLOSED_TINT: StatusConfig = { bg: '#FEE2E2', text: '#991B1B' };
const NEUTRAL_TINT: StatusConfig = {
  bg: colorTokens.base.neutral[100],
  text: colorTokens.base.neutral[700],
};

/**
 * Every status, so one added to the shared enum does not compile until it has
 * a tint. The delivery chain reads like the pickup one: a driver on the way is
 * progress (blue, like confirmed), and delivered is the customer having the
 * food (green, like picked up).
 */
const STATUS_CONFIG: Readonly<Record<OrderStatus, StatusConfig>> = Object.freeze({
  [OrderStatus.PENDING]: WAITING_TINT,
  [OrderStatus.PENDING_PAYMENT]: WAITING_TINT,
  [OrderStatus.RESERVED]: IN_PROGRESS_TINT,
  [OrderStatus.CONFIRMED]: IN_PROGRESS_TINT,
  [OrderStatus.DRIVER_ASSIGNED]: IN_PROGRESS_TINT,
  [OrderStatus.OUT_FOR_DELIVERY]: IN_PROGRESS_TINT,
  [OrderStatus.READY_FOR_PICKUP]: SUCCESS_TINT,
  [OrderStatus.PICKED_UP]: SUCCESS_TINT,
  [OrderStatus.DELIVERED]: SUCCESS_TINT,
  [OrderStatus.COMPLETED]: SUCCESS_TINT,
  [OrderStatus.CANCELLED]: CLOSED_TINT,
  [OrderStatus.EXPIRED]: NEUTRAL_TINT,
  [OrderStatus.REFUNDED]: NEUTRAL_TINT,
});

/** A status this build does not know (a newer backend). */
const DEFAULT_STATUS: StatusConfig = NEUTRAL_TINT;
/*
 * Status tints stay literal - audit M18. The theme's own on*Container /
 * *Container pairs fail AA on four of eight combinations, so migrating these
 * would swap a hardcoded palette for a measurably worse tokenised one. They are
 * light-only, which is why this card is theme-aware and its badges are not yet.
 */
const SUCCESS_SOFT = SUCCESS_TINT.bg;
const SUCCESS_TEXT = SUCCESS_TINT.text;
const SHADOW = '#000';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DAY_MINUTES = DAY_MS / 60_000;

/** The order DTO's slot pattern, as the backend reads it (`pickup-time.util.ts`). */
const SLOT_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/u;

/** Minutes after midnight of an "HH:mm" slot time, or null when it is not one. */
function slotMinutes(time: string): number | null {
  const match = SLOT_TIME.exec(time);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Whether the order's slot is open now, by the server's clock on the Tunis
 * calendar. The slot is a wall-clock time at the shop on the Tunis day of
 * `scheduledDate`, which is how the backend reads it (`pickupSlotInstant`):
 * `scheduledDate` is the slot's start for a new order, but a bare date after
 * an approved pickup extension. Slots never cross midnight; an end of "00:00"
 * is the end of the day (`offer.schema.ts`), so the window runs to midnight.
 */
export function isWithinPickupWindow(order: Order, now: Date = serverNow()): boolean {
  const timeSlot = order.pickupDetails?.timeSlot;
  const scheduledDate = order.pickupDetails?.scheduledDate;
  if (!timeSlot?.startTime || !timeSlot?.endTime || !scheduledDate) return false;

  const day = tunisDay(new Date(scheduledDate));
  if (day === null || day !== tunisDay(now)) return false;

  const start = slotMinutes(timeSlot.startTime);
  const end = timeSlot.endTime === '00:00' ? DAY_MINUTES : slotMinutes(timeSlot.endTime);
  const msIntoDay = tunisMsIntoDay(now);
  if (start === null || end === null || msIntoDay === null) return false;

  const nowMinutes = Math.floor(msIntoDay / 60_000);
  return nowMinutes >= start && nowMinutes <= end;
}

/**
 * Pickup date label: "Today", "Tomorrow", or a short date in the viewer's
 * locale, on the Tunis calendar against today's key (`useTunisToday`), the
 * rule the offer cards use. Takes `t` and the locale rather than hardcoding
 * English, so the pickup row reads "Retrait Aujourd'hui" in French, not
 * "Retrait Today".
 */
export function formatPickupDate(
  scheduledDate: string | undefined,
  t: Translate,
  locale: string,
  today: string,
): string {
  if (!scheduledDate) return '';
  const date = new Date(scheduledDate);
  if (Number.isNaN(date.getTime())) return scheduledDate;

  const day = relativeDay(date, today);
  if (day.kind === 'today') return t('orders.pickupDayToday', {});
  if (day.kind === 'tomorrow') return t('orders.pickupDayTomorrow', {});
  return pickupDateLabel(day.date, locale, today);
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
  // `?? DEFAULT_STATUS`: a newer backend can send a status this build lacks.
  const statusConfig = STATUS_CONFIG[order.status] ?? DEFAULT_STATUS;
  // The label is translated (same keys as the OrderDetails badge); the tints
  // stay in STATUS_CONFIG (audit M18, see below).
  const statusLabel = t(getStatusBadge(order.status).labelKey);
  const establishmentName = getEstablishmentName(order);

  // The offer's photo (the copy taken at order time first), else the shop's,
  // else the automatic cover (DESIGN.md §13.18): decided by `offerVisual`.
  // A photo that fails to load is skipped; failures are kept per URL, so a
  // recycled cell showing another order is not affected by them.
  const [failedUrls, setFailedUrls] = useState<readonly string[]>(NO_FAILED_URLS);
  const offerImage = getOfferImage(order);
  const visual = useMemo(
    () =>
      offerVisual(
        offerImage === undefined ? null : { image: offerImage },
        order.establishmentId,
        failedUrls,
      ),
    [offerImage, order.establishmentId, failedUrls],
  );
  const thumbnailUrl = visual.kind === 'photo' ? visual.url : null;
  const handleThumbnailError = useCallback(() => {
    if (thumbnailUrl !== null) setFailedUrls(prev => [...prev, thumbnailUrl]);
  }, [thumbnailUrl]);

  if (__DEV__) {
    Logger.debug(`[OrderCard] #${order.orderNumber} image debug`, {
      visual,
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
  const today = useTunisToday();
  const pickupDayLabel = useMemo(
    () => formatPickupDate(pickupDetails?.scheduledDate, t, i18n.language, today),
    [pickupDetails?.scheduledDate, t, i18n.language, today],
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
        <Text variant='badge' style={{ color: statusConfig.text }}>
          {statusLabel}
        </Text>
      </View>

      {/* ── Top Row: Image + Info ── */}
      <View style={styles.topRow}>
        {/* Thumbnail: offer photo, else shop photo, else the compact cover */}
        {thumbnailUrl !== null ? (
          <FastImage
            source={{
              uri: thumbnailUrl,
              priority: FastImage.priority.normal,
              cache: FastImage.cacheControl.immutable,
            }}
            style={styles.thumbnail}
            resizeMode={FastImage.resizeMode.cover}
            accessibilityIgnoresInvertColors
            onError={handleThumbnailError}
          />
        ) : (
          visual.kind === 'cover' && (
            // The card is one labelled button, so the cover is decorative.
            <View style={styles.thumbnail}>
              <OfferCover
                type={visual.type}
                name={visual.name}
                size='compact'
                decorative
                testID='order-card-cover'
              />
            </View>
          )
        )}

        {/* Info */}
        <View style={styles.infoColumn}>
          <Text variant='cardTitle' style={styles.offerTitle} numberOfLines={1}>
            {firstItem?.offerTitle ?? t('offers.types.surprise_bag')}
          </Text>
          <Text variant='body.small' style={styles.establishmentName} numberOfLines={1}>
            {establishmentName}
          </Text>
          <Text variant='label.medium' style={styles.orderNumber}>
            #{order.orderNumber}
          </Text>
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
          <Text variant='body.small' style={styles.pickupText}>
            {t('orders.pickupWindow', {
              date: pickupDayLabel,
              start: startTime,
              end: endTime,
            })}
          </Text>
          {withinPickupWindow && (
            <View style={styles.goNowContainer}>
              <PulsingDot />
              <Text variant='badge' style={styles.goNowText}>
                {t('orders.goNow')}
              </Text>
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
          <Text variant='body.small' style={styles.pickupText}>
            {t('orders.pickupTimePending')}
          </Text>
        </View>
      )}

      {/* ── Dashed Divider ── */}
      <View style={styles.dashedDivider} />

      {/* ── Bottom Row: Quantity + Pricing ── */}
      <View style={styles.bottomRow}>
        <Text variant='number' style={styles.quantityText}>
          {t('orders.bagQuantity', { count: totalQuantity })}
        </Text>

        <View style={styles.priceContainer}>
          {hasDiscount && (
            <Text variant='priceOriginal' style={styles.originalPrice}>
              {originalTotal.toFixed(2)}
            </Text>
          )}
          <Text variant='price' style={styles.activePrice}>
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
      overflow: 'hidden',
      backgroundColor: c.surfaceVariant,
    },
    infoColumn: {
      flex: 1,
      marginStart: sp[3],
      justifyContent: 'center',
    },
    offerTitle: {
      color: c.onBackground,
    },
    establishmentName: {
      color: c.onSurfaceVariant,
      marginTop: 2,
    },
    orderNumber: {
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
      color: SUCCESS_TEXT,
      marginStart: 4,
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
      color: c.onSurfaceVariant,
    },
    priceContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    originalPrice: {
      color: colorTokens.light.onSurfaceVariant,
      textDecorationLine: 'line-through',
    },
    activePrice: {
      color: c.primary,
    },
  }),
);
