/**
 * Order Details Screen
 * Displays a full order fetched from the API and provides the confirm-pickup flow.
 *
 * Data flow:
 *   useQueryWithFocus → ordersService.getOrderById → Order, every 30 s while a
 *                        driver has the order (`orderRefetchIntervalMs`)
 *   useMutation        → ordersService.confirmPickup → invalidate order query
 *
 * The screen owns data fetching, the confirm-pickup mutation, payment retry and
 * the modal/overlay sequencing. Everything it renders lives in its own file:
 *
 *   components/OrderDetailCards    header, items, pricing, pickup details
 *   components/ConfirmPickupSection  code entry + confirmed/expired states
 *   components/DeliveryCodeCard      delivery: the code the customer gives the driver
 *   components/OrderSupportSection   cancel (30-min online window) + report a problem
 *   components/PaymentStatusCard     online payment: waiting, confirming, not finished, not completed
 *   hooks/usePaymentConfirmation     checks the payment with the server (Konnect) until it settles
 *   utils/orderStatus              status badges, expiry, pickup errors
 *   hooks/useOncePerOrderFlag      per-order "already shown" persistence
 *   components/AfterPickupSheet    the one sheet when the bag reaches the customer
 *   components/ShareBagCard        shortcut to the link box, for its bag
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, ScrollView } from 'react-native';

import { AfterPickupSheet, type AfterPickupDonation } from '../components/AfterPickupSheet';
import { KonnectPaymentSheet } from '../components/KonnectPaymentSheet';
import { OrderSuccessModal } from '../components/OrderSuccessModal';
import { ReviewModal } from '../components/ReviewModal';
import { ShareBagCard } from '../components/ShareBagCard';

import { Text, Button, Card, Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { useDonationStats } from '@/features/donations';
import { isPoolRunning } from '@/features/donations/utils/poolStatus';
import { WriteReviewSheet } from '@/features/loyalty/components/WriteReviewSheet';
import { SOCIAL_POST_BOX_KEY } from '@/features/loyalty/hooks/useSocialPostBox';
import { useQueryWithFocus } from '@/lib/react-query';
import { analytics } from '@/utils/analytics';

import { ConfirmPickupSection } from '../components/ConfirmPickupSection';
import { DeliveryCodeCard } from '../components/DeliveryCodeCard';
import {
  OrderHeader,
  OrderItemsCard,
  OrderPricingCard,
  PickupDetailsCard,
} from '../components/OrderDetailCards';
import { OrderSupportSection } from '../components/OrderSupportSection';
import { PaymentStatusCard } from '../components/PaymentStatusCard';
import { SkeletonOrderDetailsScreen } from '../components/SkeletonOrderDetailsScreen';
import {
  AFTER_PICKUP_SHOWN_KEY,
  REVIEWED_ORDERS_KEY,
  useOncePerOrderFlag,
} from '../hooks/useOncePerOrderFlag';
import { usePaymentConfirmation } from '../hooks/usePaymentConfirmation';
import { ordersService } from '../services/ordersService';
import { OrderStatus, getEstablishmentName, isPickupError } from '../types/order.types';
import { orderDetailQueryKey } from '../utils/orderQueryKeys';
import { isPaymentConfirmed, isUnpaidClosedOrder } from '../utils/paymentConfirmation';
import {
  canConfirmPickup,
  canReviewOrder,
  getEstablishmentId,
  isDeliveryCodeLocked,
  isOrderExpired,
  orderRefetchIntervalMs,
  receivedConfirmationKey,
  visibleDeliveryCode,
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

/** The status comes from the cache, so the interval follows the order as it moves. */
const ORDER_QUERY_OPTIONS = {
  refetchInterval: (query: { state: { data?: Order | undefined } }) =>
    orderRefetchIntervalMs(query.state.data?.status),
};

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
  } = useQueryWithFocus<Order>(
    queryKey,
    () => ordersService.getOrderById(orderId),
    ORDER_QUERY_OPTIONS,
  );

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
      // Invalidate so the order refetches with PICKED_UP status, and the link
      // box moves to this bag.
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: SOCIAL_POST_BOX_KEY });
    },
    onError: error => {
      if (isPickupError(error) && error.code === 'PICKUP_LOCKED') {
        // The attempt that locks answers before any reload: the section reads
        // the lock from the order, which outlasts this visit and which the
        // unlock clears. An inline error would outlive the unlock.
        queryClient.setQueryData<Order>(queryKey, cached =>
          cached ? { ...cached, pickupLocked: true } : cached,
        );
        void queryClient.invalidateQueries({ queryKey });
      } else if (isPickupError(error)) {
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
  // After the bag reaches the customer: one sheet, then Write Review
  // ---------------------------------------------------------------------------

  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const [afterPickupVisible, setAfterPickupVisible] = useState(false);
  const [writeReviewVisible, setWriteReviewVisible] = useState(false);

  // Both survive a remount: React Navigation keeps this screen mounted, and the
  // user can leave and return. Same shape, different keys — see the hook.
  const [hasReviewed, markOrderReviewed] = useOncePerOrderFlag(REVIEWED_ORDERS_KEY, orderId);
  const [afterPickupShown, markAfterPickupShown] = useOncePerOrderFlag(
    AFTER_PICKUP_SHOWN_KEY,
    orderId,
  );

  const { data: donationStats } = useDonationStats();

  // ---------------------------------------------------------------------------
  // Derived state
  // ---------------------------------------------------------------------------

  // Handed over: at the counter ("Pickup confirmed!") or at the door ("Delivered!").
  const receivedKey = order != null ? receivedConfirmationKey(order.status) : null;
  // Picked up or delivered: the order reached the customer (orderStatus).
  const orderCanBeReviewed = order != null && canReviewOrder(order.status);

  // Time-based expiry check: if expiresAt has passed, the pickup code is no longer valid.
  // An order closed because its payment never completed is not a missed
  // pickup: PaymentStatusCard says that one, not the pickup-code notice.
  const orderClosedUnpaid = isUnpaidClosedOrder(order);
  const orderIsExpired = order != null && !orderClosedUnpaid && isOrderExpired(order);

  const canConfirm = order != null && canConfirmPickup(order.status, order.deliveryMode);

  // A delivery order: the code the customer gives the driver at the door, in
  // place of the code entry a pickup shows. Never beside "order expired".
  const deliveryCode = order != null && !orderIsExpired ? visibleDeliveryCode(order) : null;
  // Five wrong codes at the door: the card says so instead, until support unlocks it.
  const deliveryLocked = order != null && !orderIsExpired && isDeliveryCodeLocked(order);

  const donationAmount = order?.donationAmount ?? 0;
  const currency = order?.pricing?.currency ?? 'TND';
  const donation = useMemo<AfterPickupDonation | null>(
    () =>
      donationAmount > 0
        ? {
            amount: donationAmount,
            currency,
            // Only the running pool holds this order's gift: a round shown as
            // season_complete (stored before the endless rounds) does not.
            ...(donationStats && isPoolRunning(donationStats)
              ? {
                  together: {
                    total: donationStats.totalDonations,
                    meals: donationStats.mealCount,
                  },
                }
              : {}),
          }
        : null,
    [donationAmount, currency, donationStats],
  );

  // Opens by itself once per order, a moment after the bag reaches the
  // customer, when it has something of its own to say: a donation to thank
  // them for, or a bag to rate. A rated order with no donation would open on
  // "want more points?" alone, which the share card on this page already says.
  //
  // Decided at most once per visit (the ref): a reviewed flag the offline
  // queue clears later must not open it mid-visit. Never over another sheet
  // (DESIGN.md §13.5): one opened by hand inside the pause cancels it, and
  // the visit's one automatic open is spent.
  const afterPickupHasNews = donation !== null || !hasReviewed;
  const anotherSheetUp = reviewModalVisible || writeReviewVisible;
  const autoOpenDecidedRef = useRef(false);
  useEffect(() => {
    if (!orderCanBeReviewed || autoOpenDecidedRef.current) return;
    if (afterPickupShown || !afterPickupHasNews || anotherSheetUp) {
      autoOpenDecidedRef.current = true;
      return;
    }
    const timer = setTimeout(() => {
      autoOpenDecidedRef.current = true;
      setAfterPickupVisible(true);
    }, 800);
    return () => clearTimeout(timer);
  }, [orderCanBeReviewed, afterPickupShown, afterPickupHasNews, anotherSheetUp]);

  const closeAfterPickup = useCallback(() => {
    setAfterPickupVisible(false);
    markAfterPickupShown();
  }, [markAfterPickupShown]);

  // Closes the pickup sheet before opening Write Review: one modal at a time
  // (DESIGN.md §13.5).
  const handleSeeHow = useCallback(() => {
    closeAfterPickup();
    setWriteReviewVisible(true);
  }, [closeAfterPickup]);

  const openWriteReview = useCallback(() => setWriteReviewVisible(true), []);
  const closeWriteReview = useCallback(() => setWriteReviewVisible(false), []);

  const handleReportPress = useCallback(() => {
    navigation.navigate('ReportProblem', { orderId });
  }, [navigation, orderId]);

  const reviewEstablishmentId = useMemo(
    () => getEstablishmentId(order?.establishmentId as never),
    [order?.establishmentId],
  );

  // The first item's offer, as an id whether it came populated or not.
  const firstOfferId: unknown = order?.items[0]?.offerId;
  const reviewOfferId = useMemo(() => {
    if (typeof firstOfferId === 'string') return firstOfferId;
    const populated = firstOfferId as { _id?: string; id?: string } | null | undefined;
    return populated?._id ?? populated?.id;
  }, [firstOfferId]);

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
        <Text variant='sectionTitle' style={styles.errorTitle}>
          {t('orders.orderNotFound')}
        </Text>
        <Text variant='body.medium' color='secondary' align='center' style={styles.errorSubtext}>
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
            isLocked={order.pickupLocked === true}
            isDelivery={order.deliveryMode === 'delivery'}
          />
        )}

        {/* Delivery: the customer gives this code to the driver at the door */}
        {deliveryCode !== null && <DeliveryCodeCard code={deliveryCode} />}
        {deliveryLocked && <DeliveryCodeCard locked />}

        {/* Already handed over - static success when arriving at the screen afterwards */}
        {receivedKey !== null && !confirmMutation.isSuccess && (
          <Card style={styles.card}>
            <View style={styles.successRow}>
              <Icon
                name='checkmark-circle'
                family='Ionicons'
                size={28}
                color={theme.colors.base?.success?.[500] ?? colorTokens.base.success[500]}
              />
              <Text variant='cardTitle' style={styles.successText}>
                {t(receivedKey)}
              </Text>
            </View>
          </Card>
        )}

        {/* The link box is open for this bag: a shortcut to Write Review */}
        {orderCanBeReviewed && <ShareBagCard orderId={orderId} onPress={openWriteReview} />}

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
            leftIcon='star-outline'
            leftIconFamily='Ionicons'
            onPress={() => setReviewModalVisible(true)}
            style={styles.goBackButton}
          >
            {t('orders.rateBag')}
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

      {/* The bag reached the customer: thanks, rating and more points in one sheet */}
      <AfterPickupSheet
        visible={afterPickupVisible}
        orderId={orderId}
        establishmentId={reviewEstablishmentId}
        {...(reviewOfferId ? { offerId: reviewOfferId } : {})}
        shopName={getEstablishmentName(order)}
        delivered={order.deliveryMode === 'delivery'}
        donation={donation}
        reviewed={hasReviewed}
        onReviewed={markOrderReviewed}
        onSeeHow={handleSeeHow}
        onClose={closeAfterPickup}
      />

      <WriteReviewSheet visible={writeReviewVisible} onClose={closeWriteReview} />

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

      {/* Review bottom sheet, from "Rate your bag" */}
      <ReviewModal
        visible={reviewModalVisible}
        orderId={orderId}
        establishmentId={reviewEstablishmentId}
        {...(reviewOfferId ? { offerId: reviewOfferId } : {})}
        onClose={() => setReviewModalVisible(false)}
        onSuccess={() => {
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
