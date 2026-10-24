/**
 * Order Details Screen
 * Displays a full order fetched from the API and provides the confirm-pickup flow.
 *
 * Data flow:
 *   useQueryWithFocus → ordersService.getOrderById → Order
 *   useMutation        → ordersService.confirmPickup → invalidate order query
 *
 * The screen owns data fetching, the confirm-pickup mutation, payment retry and
 * the modal/overlay sequencing. Everything it renders lives in its own file:
 *
 *   components/OrderDetailCards    header, items, pricing, pickup details
 *   components/ConfirmPickupSection  code entry + confirmed/expired states
 *   components/OrderSupportSection   cancel (30-min online window) + report a problem
 *   components/PaymentStatusCard     online payment: waiting, confirming, not finished, not completed
 *   hooks/usePaymentConfirmation     checks the payment with the server (Konnect) until it settles
 *   utils/orderStatus              status badges, expiry, pickup errors
 *   hooks/useOncePerOrderFlag      per-order "already shown" persistence
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, ScrollView } from 'react-native';

import { KonnectPaymentSheet } from '../components/KonnectPaymentSheet';
import { OrderSuccessModal } from '../components/OrderSuccessModal';
import { ReviewModal } from '../components/ReviewModal';

import { Text, Button, Card, Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { ImpactMoment, useDonationStats } from '@/features/donations';
import { useQueryWithFocus } from '@/lib/react-query';
import { analytics } from '@/utils/analytics';

import { ConfirmPickupSection } from '../components/ConfirmPickupSection';
import {
  OrderHeader,
  OrderItemsCard,
  OrderPricingCard,
  PickupDetailsCard,
} from '../components/OrderDetailCards';
import { OrderSupportSection } from '../components/OrderSupportSection';
import { PaymentStatusCard } from '../components/PaymentStatusCard';
import { SkeletonOrderDetailsScreen } from '../components/SkeletonOrderDetailsScreen';
import { REVIEWED_ORDERS_KEY, useOncePerOrderFlag } from '../hooks/useOncePerOrderFlag';
import { usePaymentConfirmation } from '../hooks/usePaymentConfirmation';
import { ordersService } from '../services/ordersService';
import { OrderStatus, isPickupError } from '../types/order.types';
import { orderDetailQueryKey } from '../utils/orderQueryKeys';
import { isPaymentConfirmed, isUnpaidClosedOrder } from '../utils/paymentConfirmation';
import {
  canConfirmPickup,
  canReviewOrder,
  getEstablishmentId,
  isOrderExpired,
  isPickedUp,
} from '../utils/orderStatus';

import type { Order, PickupErrorCode } from '../types/order.types';
import type {
  MainStackParamList,
  OrdersStackParamList,
  PaymentReturn,
  TabParamList,
} from '@/navigation/types';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { CompositeNavigationProp } from '@react-navigation/native';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useFloatingTabBarContentInset } from '@/navigation/hooks/useFloatingTabBarInset';

const { base: sp } = spacingTokens;

type InlinePickupError = PickupErrorCode | 'INVALID_CODE';

// ---------------------------------------------------------------------------
// Navigation types
// ---------------------------------------------------------------------------

// Composite: "Try again" after an unpaid order opens Checkout, in MainStack.
type OrderDetailsScreenNavigationProp = CompositeNavigationProp<
  NativeStackNavigationProp<OrdersStackParamList, 'OrderDetails'>,
  CompositeNavigationProp<
    BottomTabNavigationProp<TabParamList, 'Orders'>,
    NativeStackNavigationProp<MainStackParamList>
  >
>;

type OrderDetailsScreenRouteProp = RouteProp<OrdersStackParamList, 'OrderDetails'>;

interface OrderDetailsScreenProps {
  navigation: OrderDetailsScreenNavigationProp;
  route: OrderDetailsScreenRouteProp;
}

const SUCCESS_COLOR = colorTokens.base.success[500];

export const OrderDetailsScreen: React.FC<OrderDetailsScreenProps> = ({ navigation, route }) => {
  // Content runs under the absolutely-positioned tab bar, so the list has to
  // pad itself or its last row can never be scrolled clear of the shape.
  const tabBarInset = useFloatingTabBarContentInset(styles.scrollContent);
  const theme = useTheme();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { orderId, paymentReturn } = route.params;

  // ---------------------------------------------------------------------------
  // Data
  // ---------------------------------------------------------------------------

  const queryKey = useMemo(() => orderDetailQueryKey(orderId), [orderId]);

  const {
    data: order,
    isLoading: isLoadingOrder,
    error: orderError,
    refetch: refetchOrder,
  } = useQueryWithFocus<Order>(queryKey, () => ordersService.getOrderById(orderId));

  // Confirms an online payment with the server until it settles (see the hook).
  const { session: paymentSession, onReturn: onPaymentReturn } = usePaymentConfirmation({
    orderId,
    order,
    initialReturn: paymentReturn,
  });

  // ---------------------------------------------------------------------------
  // Retry payment
  // ---------------------------------------------------------------------------

  const [isRetryingPayment, setIsRetryingPayment] = useState(false);
  const [retryPayUrl, setRetryPayUrl] = useState<string | null>(null);
  const [paymentOpenFailed, setPaymentOpenFailed] = useState(false);

  const handleRetryPayment = useCallback(async () => {
    setIsRetryingPayment(true);
    setPaymentOpenFailed(false);
    try {
      const { payUrl } = await ordersService.retryPayment(orderId);
      setRetryPayUrl(payUrl);
    } catch {
      // Offline, or the order moved on (paid meanwhile, closed): say so kindly
      // and show what the server has now.
      setPaymentOpenFailed(true);
      void queryClient.invalidateQueries({ queryKey });
    } finally {
      setIsRetryingPayment(false);
    }
  }, [orderId, queryClient, queryKey]);

  const handleRetryPaymentPress = useCallback(() => {
    void handleRetryPayment();
  }, [handleRetryPayment]);

  const handleRetrySheetResult = useCallback(
    (result: PaymentReturn) => {
      setRetryPayUrl(null);
      onPaymentReturn(result);
    },
    [onPaymentReturn],
  );

  // The order is closed unpaid: order the same food again, from Checkout.
  const retryOffer = useMemo(() => {
    const item = order?.items[0];
    if (item === undefined) return null;
    const offerId = typeof item.offerId === 'string' ? item.offerId : item.offerId._id;
    return offerId ? { offerId, quantity: item.quantity } : null;
  }, [order?.items]);

  const handleTryAgain = useCallback(() => {
    if (retryOffer === null) {
      navigation.goBack();
      return;
    }
    navigation.navigate('Checkout', retryOffer);
  }, [navigation, retryOffer]);

  // ---------------------------------------------------------------------------
  // Payment confirmed - the one success moment
  // ---------------------------------------------------------------------------

  // Shown when this screen saw the order wait for payment (or was opened from
  // the payment page) and then saw it confirmed. Once per order, ever: an
  // order opened later, already paid, never shows it again.
  const [watchingPayment, setWatchingPayment] = useState(paymentReturn !== undefined);
  const orderStatus = order?.status;
  useEffect(() => {
    if (orderStatus === OrderStatus.PENDING_PAYMENT) setWatchingPayment(true);
  }, [orderStatus]);
  const [paymentSuccessShown, markPaymentSuccessShown] = useOncePerOrderFlag(
    'payment_success_shown_orders',
    orderId,
  );
  const showPaymentSuccess = watchingPayment && isPaymentConfirmed(order) && !paymentSuccessShown;

  // ---------------------------------------------------------------------------
  // Confirm-pickup mutation
  // ---------------------------------------------------------------------------

  const [pickupError, setPickupError] = useState<InlinePickupError | null>(null);

  const confirmMutation = useMutation({
    mutationFn: (code: string) => ordersService.confirmPickup(orderId, { pickupCode: code }),
    onSuccess: () => {
      analytics.trackPickupConfirmed(orderId, order?.orderNumber ?? orderId);
      // Invalidate so the order refetches with PICKED_UP status
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: error => {
      if (isPickupError(error)) {
        setPickupError(error.code);
      } else {
        // Generic wrong code — show inline "invalid" message
        setPickupError('INVALID_CODE');
      }
    },
  });

  const handleConfirm = useCallback(
    (code: string) => {
      setPickupError(null);
      confirmMutation.mutate(code);
    },
    [confirmMutation],
  );

  // ---------------------------------------------------------------------------
  // Donation impact moment
  // ---------------------------------------------------------------------------

  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const reviewDismissedRef = React.useRef(false);

  // Both survive a remount: React Navigation keeps this screen mounted, and the
  // user can leave and return. Same shape, different keys — see the hook.
  const [hasReviewed, markOrderReviewed] = useOncePerOrderFlag(REVIEWED_ORDERS_KEY, orderId);
  const [impactMomentShown, markImpactMomentShown] = useOncePerOrderFlag(
    'impact_shown_orders',
    orderId,
  );

  const { data: donationStats } = useDonationStats();

  // ---------------------------------------------------------------------------
  // Derived state
  // ---------------------------------------------------------------------------

  const orderIsPickedUp = order != null && isPickedUp(order.status);
  // Picked up or delivered: the order reached the customer (orderStatus).
  const orderCanBeReviewed = order != null && canReviewOrder(order.status);

  // Time-based expiry check: if expiresAt has passed, the pickup code is no longer valid.
  // An order closed because its payment never completed is not a missed
  // pickup: PaymentStatusCard says that one, not the pickup-code notice.
  const orderClosedUnpaid = isUnpaidClosedOrder(order);
  const orderIsExpired = order != null && !orderClosedUnpaid && isOrderExpired(order);

  const canConfirm = order != null && canConfirmPickup(order.status);
  // Show ImpactMoment once per order (MMKV-persisted so it survives navigation/remount)
  const showImpactMoment = orderIsPickedUp && !impactMomentShown;

  // Auto-show review modal for picked-up or delivered orders that haven't been
  // reviewed. If there's a donation overlay, wait for it to dismiss first.
  useEffect(() => {
    if (!orderCanBeReviewed || hasReviewed || reviewModalVisible || reviewDismissedRef.current) {
      return;
    }
    if ((order?.donationAmount ?? 0) > 0 && showImpactMoment) return;
    const timer = setTimeout(() => setReviewModalVisible(true), 800);
    return () => clearTimeout(timer);
  }, [
    orderCanBeReviewed,
    showImpactMoment,
    hasReviewed,
    reviewModalVisible,
    order?.donationAmount,
  ]);

  const handleReportPress = useCallback(() => {
    navigation.navigate('ReportProblem', { orderId });
  }, [navigation, orderId]);

  const reviewEstablishmentId = useMemo(
    () => getEstablishmentId(order?.establishmentId as never),
    [order?.establishmentId],
  );

  // ---------------------------------------------------------------------------
  // Render – error
  // ---------------------------------------------------------------------------

  if (orderError && !order) {
    return (
      <View
        style={[
          styles.container,
          styles.centerContent,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <Icon name='alert-circle-outline' family='Ionicons' size={48} color={theme.colors.error} />
        <Text variant='title' size='lg' weight='semibold' style={styles.errorTitle}>
          {t('orders.orderNotFound')}
        </Text>
        <Text variant='body' size='md' color='secondary' align='center' style={styles.errorSubtext}>
          {t('orders.orderNotFoundMessage')}
        </Text>
        <Button
          variant='primary'
          size='md'
          onPress={() => {
            void refetchOrder();
          }}
          style={styles.retryButton}
          accessibilityLabel={t('common.retry')}
          accessibilityHint={t('orders.a11yReloadOrderHint')}
        >
          {t('common.retry')}
        </Button>
        <Button
          variant='ghost'
          size='sm'
          onPress={() => navigation.goBack()}
          style={styles.goBackButton}
          accessibilityLabel={t('common.goBack')}
          accessibilityHint={t('orders.a11yGoBackHint')}
        >
          {t('common.goBack')}
        </Button>
      </View>
    );
  }

  // ---------------------------------------------------------------------------
  // Render – loading
  // ---------------------------------------------------------------------------

  if (isLoadingOrder || !order) {
    return <SkeletonOrderDetailsScreen />;
  }

  // ---------------------------------------------------------------------------
  // Render – full screen
  // ---------------------------------------------------------------------------

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={tabBarInset} showsVerticalScrollIndicator={false}>
        <OrderHeader order={order} />
        <OrderItemsCard order={order} />
        <OrderPricingCard order={order} />
        <PickupDetailsCard order={order} />

        {(canConfirm || orderIsExpired) && (
          <ConfirmPickupSection
            onConfirm={handleConfirm}
            onClearError={() => setPickupError(null)}
            isLoading={confirmMutation.isPending}
            errorCode={pickupError}
            isConfirmed={confirmMutation.isSuccess}
            isExpired={orderIsExpired}
          />
        )}

        {/* Already picked up – show static success when arriving at screen after pickup */}
        {orderIsPickedUp && !confirmMutation.isSuccess && (
          <Card style={styles.card}>
            <View style={styles.successRow}>
              <Icon
                name='checkmark-circle'
                family='Ionicons'
                size={28}
                color={theme.colors.base?.success?.[500] ?? colorTokens.base.success[500]}
              />
              <Text variant='body' size='md' weight='semibold' style={styles.successText}>
                {t('orders.pickupConfirmed')}
              </Text>
            </View>
          </Card>
        )}

        {/* Online payment: waiting, confirming, not finished, or closed unpaid */}
        <PaymentStatusCard
          order={order}
          session={paymentSession}
          onPay={handleRetryPaymentPress}
          isOpeningPayment={isRetryingPayment}
          openFailed={paymentOpenFailed}
          onTryAgain={handleTryAgain}
        />

        {/* Rate your bag: picked-up, completed or delivered orders not reviewed on this phone */}
        {orderCanBeReviewed && !hasReviewed && (
          <Button
            variant='outline'
            size='md'
            onPress={() => setReviewModalVisible(true)}
            style={styles.goBackButton}
          >
            ⭐ {t('orders.rateBag')}
          </Button>
        )}

        {/* Cancel (online payment, first 30 min) and report a problem - see the component */}
        <OrderSupportSection order={order} onReportPress={handleReportPress} />

        {/* Go back button */}
        <Button
          variant='outline'
          size='md'
          onPress={() => navigation.goBack()}
          style={styles.goBackButton}
        >
          {t('common.goBack')}
        </Button>
      </ScrollView>

      {/* Donation impact overlay – shown once on mount when donation > 0 */}
      {(order.donationAmount ?? 0) > 0 && donationStats && (
        <ImpactMoment
          visible={showImpactMoment}
          donationAmount={order.donationAmount}
          totalDonations={donationStats.totalDonations}
          mealCount={donationStats.mealCount}
          onDismiss={markImpactMomentShown}
          currency={order.pricing?.currency ?? 'TND'}
        />
      )}

      {/* Konnect payment WebView for retry-payment */}
      {retryPayUrl ? (
        <KonnectPaymentSheet visible payUrl={retryPayUrl} onResult={handleRetrySheetResult} />
      ) : null}

      {/* Payment confirmed while this screen watched: the one success moment */}
      <OrderSuccessModal
        visible={showPaymentSuccess}
        order={order ?? null}
        onDismiss={markPaymentSuccessShown}
      />

      {/* Review bottom sheet */}
      <ReviewModal
        visible={reviewModalVisible}
        orderId={orderId}
        establishmentId={reviewEstablishmentId}
        {...(() => {
          const raw = order.items[0]?.offerId;
          const id =
            typeof raw === 'string'
              ? raw
              : ((raw as { _id?: string; id?: string } | null)?._id ??
                (raw as { _id?: string; id?: string } | null)?.id);
          return id ? { offerId: id } : {};
        })()}
        onClose={() => {
          reviewDismissedRef.current = true;
          setReviewModalVisible(false);
        }}
        onSuccess={() => {
          // Answered: no second auto-prompt on this visit, even if a review
          // queued offline is later refused and its flag cleared (the button
          // comes back; the prompt waits for the next visit).
          reviewDismissedRef.current = true;
          setReviewModalVisible(false);
          markOrderReviewed();
        }}
      />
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
  centerContent: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  errorTitle: {
    marginTop: 16,
  },
  errorSubtext: {
    marginTop: 8,
    maxWidth: 280,
  },
  retryButton: {
    marginTop: sp[5],
  },
  goBackButton: {
    marginTop: 8,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },

  // Header

  // Cards
  card: {
    padding: 16,
    marginBottom: sp[3],
  },

  // Item rows

  // Pricing rows

  // Pickup details

  // Confirm pickup

  // Success state
  successRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  successText: {
    color: SUCCESS_COLOR,
  },

  // Expired state
});
