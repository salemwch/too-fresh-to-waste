import { CommonActions } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as RNText,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import MapView from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text, Button, Icon } from '@/design-system/components/atoms';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { getCurrentPositionOnce } from '@/services/location/getCurrentPositionOnce';
import { serverNow } from '@/services/serverClock';
import { selectAuthUser, selectIsPhoneVerified } from '@/features/auth/store/authSlice';
import { offersService } from '@/features/offers/services/offersService';
import { nearbyOffersService } from '@/features/offers/services/nearbyOffersService';
import { isPickupTomorrow } from '@/features/offers/utils/offerDetails';
import { useAppSelector } from '@/hooks';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { usePressGuard } from '@/hooks/usePressGuard';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { isAppRTL } from '@/i18n/direction';
import { analytics } from '@/utils/analytics';
import { haversineKm } from '@/utils/geo';
import { haptic } from '@/utils/haptics';
import { Logger } from '@/utils/logger';

import { CHECKOUT_ART_TINT, CheckoutArt } from '../components/CheckoutArt';
import { CheckoutChoiceTile } from '../components/CheckoutChoiceTile';
import { CheckoutPaymentRow } from '../components/CheckoutPaymentRow';
import { KonnectPaymentSheet } from '../components/KonnectPaymentSheet';
import { OrderSuccessModal } from '../components/OrderSuccessModal';
import { PhoneVerificationModal } from '../components/PhoneVerificationModal';
import { SkeletonCheckoutScreen } from '../components/SkeletonCheckoutScreen';
import { useEntrance } from '../hooks/useCheckoutMotion';
import { useCreateOrder } from '../hooks/useCreateOrder';
import { ARABIC_SCRIPT, checkoutSummary } from '../utils/checkoutSummary';
import { computeCheckoutPricing, quoteDeliveryFee } from '../utils/checkoutPricing';

import {
  ADDRESS_ART_SIZE,
  ERROR,
  HERO_ART_SIZE,
  HERO_GRADIENT,
  HERO_HEIGHT,
  MAP_PIN_SIZE,
  ON_PRIMARY,
  PRIMARY,
  SLOT_ART_SIZE,
  TEXT_STRONG,
  styles,
} from './CheckoutScreen.styles';

import type { CreateOrderDto, Order } from '../types/order.types';
import type { MainStackParamList, PaymentReturn } from '@/navigation/types';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

type CheckoutScreenNavigationProp = NativeStackNavigationProp<MainStackParamList, 'Checkout'>;
type CheckoutScreenRouteProp = RouteProp<MainStackParamList, 'Checkout'>;

interface CheckoutScreenProps {
  navigation: CheckoutScreenNavigationProp;
  route: CheckoutScreenRouteProp;
}

const { base: sp } = spacingTokens;

/** How far the hero bag drops and the delivery pin falls in (DESIGN.md §19-E44). */
const BAG_DROP = 24;
const PIN_DROP = 28;
const REVEAL_RISE = 8;

export const CheckoutScreen: React.FC<CheckoutScreenProps> = ({ navigation, route }) => {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const isRTL = isAppRTL();
  const isArabic = i18n.language?.startsWith('ar') === true;
  const queryClient = useQueryClient();
  const { offerId, quantity: initialQuantity = 1 } = route.params;

  // Named selector returns a primitive boolean — re-renders ONLY when this value flips,
  // not when unrelated user fields (name, avatar, email…) change.
  const isPhoneVerified = useAppSelector(selectIsPhoneVerified);
  const authUser = useAppSelector(selectAuthUser);

  const [quantity] = useState(initialQuantity);
  const [selectedFulfillment, setSelectedFulfillment] = useState<'pickup' | 'delivery'>('pickup');
  const [selectedPayment, setSelectedPayment] = useState<'cash' | 'online'>('cash');
  const [customerNotes] = useState('');

  const { onlinePayment: onlinePaymentEnabled } = useFeatureFlags();

  // The flag arrives after first paint and can flip mid-session, so a stale
  // 'online' selection has to be walked back — otherwise the card disappears
  // while the order still carries paymentMethod: 'online'.
  useEffect(() => {
    if (!onlinePaymentEnabled && selectedPayment === 'online') {
      setSelectedPayment('cash');
    }
  }, [onlinePaymentEnabled, selectedPayment]);

  const deliveryMode = selectedFulfillment;
  const payingOnline = selectedPayment === 'online' && onlinePaymentEnabled;

  const selectedPaymentMethod: CreateOrderDto['paymentMethod'] = (() => {
    if (payingOnline) return 'online';
    return selectedFulfillment === 'delivery' ? 'pay_on_delivery' : 'cash_on_pickup';
  })();
  const [deliveryPin, setDeliveryPin] = useState<{ lat: number; lng: number } | null>(null);
  const [deliveryAddressText, setDeliveryAddressText] = useState<string>('');

  const [successModalVisible, setSuccessModalVisible] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<Order | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Payment sheet state for online payments
  const [paymentSheetVisible, setPaymentSheetVisible] = useState(false);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);

  const { data: offer, isLoading: isLoadingOffer } = useQuery({
    queryKey: ['offer', offerId],
    queryFn: ({ signal }) => offersService.getOfferById(offerId, signal),
  });

  // Establishment coordinates from the populated offer (GeoJSON [lng, lat])
  const estCoords = (() => {
    const eid = offer?.establishmentId;
    if (typeof eid === 'object' && eid?.address?.coordinates?.coordinates) {
      const [lng, lat] = eid.address.coordinates.coordinates;
      return { lat: lat ?? 0, lng: lng ?? 0 };
    }
    return null;
  })();

  /*
   * Distance is shown - it is what the fee is priced from - but it gates
   * nothing: there is no delivery zone, the distance-based fee carries the cost.
   */
  const distanceKm = deliveryPin && estCoords ? haversineKm(estCoords, deliveryPin) : null;
  /*
   * Until the distance is known there is no fee to quote (DESIGN.md §16): the
   * fee and the total read "Calculating…" and the order cannot be confirmed.
   * That is while the delivery point is being found, and - in practice only
   * when the shop's record is missing, which the server refuses anyway - when
   * the shop has no coordinates. This used to show the cheapest band as if it
   * were the price.
   */
  const feeQuote = quoteDeliveryFee(deliveryMode, distanceKm);
  const feeUnknown = feeQuote === null;
  const locatingDelivery = deliveryMode === 'delivery' && deliveryPin === null;

  // Motion (DESIGN.md §19-E44): each plays once each time its part appears -
  // the hero when the screen opens, the address card or the map on every
  // switch - and none with reduced motion.
  const pinFound = deliveryMode === 'delivery' && deliveryPin !== null;
  const heroIn = useEntrance(offer !== undefined, reduceMotion);
  const pinIn = useEntrance(pinFound, reduceMotion);
  const mapIn = useEntrance(pinFound, reduceMotion, 'timing');
  const pickupIn = useEntrance(deliveryMode === 'pickup', reduceMotion, 'timing');
  const locatingIn = useEntrance(locatingDelivery, reduceMotion, 'timing');

  // ── Analytics: checkout_started (fires once when offer data is ready) ──────
  const offerId_stable = offerId; // avoid stale closure warning
  useEffect(() => {
    if (offer) {
      analytics.trackCheckoutStarted(
        offerId_stable,
        offer.title,
        offer.pricing?.discountedPrice ?? offer.pricing?.originalPrice ?? 0,
        quantity,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer?.id, offer?._id]);

  // ── GPS permission + initial pin when delivery mode selected ─────────────
  useEffect(() => {
    if (deliveryMode !== 'delivery') {
      setDeliveryPin(null);
      return;
    }

    let active = true;

    // One request, routed through getCurrentPositionOnce so it cannot overlap
    // another screen's single-shot request — two overlapping ones crash the
    // process (Play Services `NullPointerException: Listener must not be
    // null`).
    const acquirePin = async (): Promise<void> => {
      try {
        const { request, PERMISSIONS } = await import('react-native-permissions');
        const result = await request(PERMISSIONS.ANDROID.ACCESS_FINE_LOCATION);
        if (result !== 'granted') return;
      } catch {
        // Permissions module unavailable — fall through and try anyway. The
        // permission may already be granted, and the request below fails
        // harmlessly if it is not.
      }

      try {
        const fix = await getCurrentPositionOnce({ enableHighAccuracy: true, timeoutMs: 15_000 });
        if (active) setDeliveryPin({ lat: fix.latitude, lng: fix.longitude });
      } catch {
        // No pin. The user can still place one manually on the map, so this
        // must stay silent rather than surfacing a technical error.
      }
    };

    void acquirePin();

    return () => {
      active = false;
    };
  }, [deliveryMode]);

  // Reverse-geocode the delivery pin to get a real address (debounced)
  useEffect(() => {
    if (!deliveryPin) {
      setDeliveryAddressText('');
      return;
    }

    const timer = setTimeout(() => {
      nearbyOffersService
        .reverseGeocode({ latitude: deliveryPin.lat, longitude: deliveryPin.lng })
        .then(addr => {
          const text =
            addr.formattedAddress ||
            [addr.street, addr.city, addr.postalCode].filter(Boolean).join(', ') ||
            `${deliveryPin.lat.toFixed(5)}, ${deliveryPin.lng.toFixed(5)}`;
          setDeliveryAddressText(text);
        })
        .catch(() => {
          setDeliveryAddressText(`${deliveryPin.lat.toFixed(5)}, ${deliveryPin.lng.toFixed(5)}`);
        });
    }, 600);

    return () => clearTimeout(timer);
  }, [deliveryPin]);

  const {
    createOrder,
    isLoading: isCreatingOrder,
    error: orderError,
    phoneVerificationModal,
    openPhoneSetupModal,
    closePhoneVerificationModal,
  } = useCreateOrder({
    onSuccess: order => {
      // The order is placed the moment the backend accepts it — track it now for
      // both flows. Online payment success/failure is a separate concern handled
      // by OrderDetails, which confirms it with the server; it is not known at this point.
      analytics.trackOrderPlaced(
        order._id,
        order.orderNumber,
        order.pricing?.total ?? 0,
        order.pricing?.currency ?? 'TND',
      );

      // Online payment: open KonnectPaymentSheet instead of success modal
      if (order.payUrl) {
        setCreatedOrder(order);
        setPaymentUrl(order.payUrl);
        setPaymentSheetVisible(true);
        return;
      }

      // Cash/pickup: show success modal immediately
      setCreatedOrder(order);
      setSuccessModalVisible(true);

      // Invalidate in the background so inventory stays fresh across the app.
      void queryClient.invalidateQueries({ queryKey: ['offer', offerId] });
      void queryClient.invalidateQueries({ queryKey: ['offers'] });
      void queryClient.invalidateQueries({ queryKey: ['nearby-offers'] });
      void queryClient.invalidateQueries({ queryKey: ['featured-offers'] });
    },
    onError: error => {
      Logger.error('[CheckoutScreen] Order creation failed', {}, error);
    },
  });

  // Prompt for phone number immediately when the user enters checkout without one
  useEffect(() => {
    if (!authUser?.phoneNumber) {
      openPhoneSetupModal();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- mount-only check

  const handleConfirmOrder = useCallback(async () => {
    setValidationError(null);

    if (!offer) {
      setValidationError(t('checkout.offerNotLoaded'));
      return;
    }

    if (deliveryMode === 'delivery' && !deliveryPin) {
      setValidationError(t('checkout.waitForLocation'));
      return;
    }

    const establishmentId: string = (() => {
      const eid = offer.establishmentId;
      if (!eid) return '';
      if (typeof eid === 'string') return eid;
      return eid._id ?? eid.id ?? '';
    })();

    // The server's time: it is the server that refuses an ended offer and a
    // pickupDate in the past, so a phone clock set behind or ahead must not
    // decide either.
    const now = serverNow();
    const offerStartTime = new Date(offer.availableFrom);
    const offerEndTime = new Date(offer.availableUntil);

    // Block if fewer than 30 seconds remain — not enough time to complete a pickup
    const msUntilExpiry = offerEndTime.getTime() - now.getTime();
    if (msUntilExpiry < 30 * 1000) {
      setValidationError(t('checkout.offerExpired'));
      await queryClient.invalidateQueries({ queryKey: ['offer', offerId] });
      return;
    }

    // pickupDate must be strictly in the future for @IsFutureDate(0) on the backend.
    // 2-minute buffer absorbs network latency and server clock skew safely.
    const pickupDate = new Date(Math.max(now.getTime() + 2 * 60 * 1000, offerStartTime.getTime()));
    Logger.debug('[CheckoutScreen] Final pickup date selected', {
      pickupDateIso: pickupDate.toISOString(),
      pickupDateTimestamp: pickupDate.getTime(),
    });

    const orderData: CreateOrderDto = {
      items: [{ offerId, quantity }],
      establishmentId,
      pickupTimeSlot: {
        startTime: offer.pickupTimeSlots?.[0]?.startTime ?? '14:00',
        endTime: offer.pickupTimeSlots?.[0]?.endTime ?? '16:00',
      },
      pickupDate: pickupDate.toISOString(),
      paymentMethod: selectedPaymentMethod,
      deliveryMode,
      ...(customerNotes ? { customerNotes } : {}),
      ...(deliveryMode === 'delivery' && deliveryPin
        ? {
            deliveryAddress: {
              city:
                deliveryAddressText ||
                `${deliveryPin.lat.toFixed(5)}, ${deliveryPin.lng.toFixed(5)}`,
              coordinates: deliveryPin,
            },
          }
        : {}),
    };

    Logger.debug('[CheckoutScreen] Submitting order payload', {
      orderData,
      pickupDateIso: orderData.pickupDate,
      pickupDateLocal: new Date(orderData.pickupDate).toLocaleString(),
      currentTimeIso: new Date().toISOString(),
      currentTimeLocal: new Date().toLocaleString(),
    });

    try {
      await createOrder(orderData);
    } catch (error) {
      const capturedError =
        error instanceof Error
          ? error
          : new Error(typeof error === 'string' ? error : 'Unknown error');

      Logger.error('[CheckoutScreen] Order creation failed', {}, capturedError);

      // Error already shown inline above the confirm button — no toast needed
    }
  }, [
    offer,
    offerId,
    quantity,
    selectedPaymentMethod,
    customerNotes,
    deliveryMode,
    deliveryPin,
    deliveryAddressText,
    queryClient,
    createOrder,
    t,
  ]);

  // Guard confirm button — 2s cooldown prevents duplicate orders from rapid taps
  const { guardedPress: guardedConfirmOrder } = usePressGuard(handleConfirmOrder, 2000);

  /**
   * Re-runs the full handleConfirmOrder instead of retrying the stored payload,
   * because its pickupDate goes stale while the user enters a phone and an OTP.
   */
  const handleVerificationComplete = useCallback(async () => {
    try {
      closePhoneVerificationModal();
      await handleConfirmOrder();
    } catch (error) {
      Logger.error(
        '[CheckoutScreen] Order creation failed after phone verification',
        {},
        error instanceof Error ? error : new Error('Unknown error'),
      );
      setValidationError(t('checkout.orderFailed'));
    }
  }, [closePhoneVerificationModal, handleConfirmOrder, t]);

  /**
   * The customer left the Konnect page: success page, fail page, or closed it.
   * None of those is the payment's result - only the server knows it - so
   * every case goes to OrderDetails, which confirms it with the server and
   * says what happened (usePaymentConfirmation).
   */
  const handlePaymentResult = useCallback(
    (result: PaymentReturn) => {
      setPaymentSheetVisible(false);
      setPaymentUrl(null);

      // Stock is held from the moment the pending-payment order exists, so
      // refresh it across the app whatever the payment does next.
      void queryClient.invalidateQueries({ queryKey: ['offer', offerId] });
      void queryClient.invalidateQueries({ queryKey: ['offers'] });
      void queryClient.invalidateQueries({ queryKey: ['nearby-offers'] });
      void queryClient.invalidateQueries({ queryKey: ['featured-offers'] });

      if (createdOrder) {
        const resetAction = CommonActions.reset({
          index: 0,
          routes: [
            {
              name: 'MainTabs',
              state: {
                routes: [
                  {
                    name: 'Orders',
                    state: {
                      routes: [
                        { name: 'OrdersList' },
                        {
                          name: 'OrderDetails',
                          params: { orderId: createdOrder._id, paymentReturn: result },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        });
        navigation.dispatch(resetAction as Readonly<{ type: string }>);
      }
    },
    [createdOrder, navigation, offerId, queryClient],
  );

  /**
   * The fee shown here and the fee charged by the backend come from the SAME
   * function in `@foodwaste/shared`, so they cannot disagree. The food lines
   * follow the order the backend stores - see `checkoutPricing.ts`. No fee is
   * quoted before the distance is known (`feeUnknown`).
   */
  const { originalTotal, discount, subtotal, deliveryFee, total, hasDiscount } =
    computeCheckoutPricing({
      originalUnitPrice: offer?.pricing?.originalPrice,
      discountedUnitPrice: offer?.pricing?.discountedPrice,
      quantity: offer ? quantity : 0,
      deliveryFee: feeQuote ?? 0,
    });
  const currency = offer?.pricing?.currency ?? 'TND';
  const money = (amount: number): string => `${amount.toFixed(2)} ${currency}`;

  const handleSuccessModalDismiss = useCallback(() => {
    setSuccessModalVisible(false);

    // OrderDetails lives in: MainTabs → Orders (tab) → OrdersStack → OrderDetails
    if (createdOrder) {
      const resetAction = CommonActions.reset({
        index: 0,
        routes: [
          {
            name: 'MainTabs',
            state: {
              routes: [
                {
                  name: 'Orders',
                  state: {
                    routes: [
                      { name: 'OrdersList' },
                      { name: 'OrderDetails', params: { orderId: createdOrder._id } },
                    ],
                  },
                },
              ],
            },
          },
        ],
      });
      navigation.dispatch(resetAction as Readonly<{ type: string }>);
    }
  }, [createdOrder, navigation]);

  // A choice the user actually changes answers with a light tick; tapping the
  // one already chosen changes nothing, so it says nothing.
  const chooseFulfillment = useCallback(
    (mode: 'pickup' | 'delivery') => {
      if (mode === selectedFulfillment) return;
      haptic('selection');
      setSelectedFulfillment(mode);
    },
    [selectedFulfillment],
  );
  const choosePayment = useCallback(
    (method: 'cash' | 'online') => {
      if (method === selectedPayment) return;
      haptic('selection');
      setSelectedPayment(method);
    },
    [selectedPayment],
  );

  const close = useCallback(() => navigation.goBack(), [navigation]);

  if (isLoadingOffer) {
    return <SkeletonCheckoutScreen onClose={close} />;
  }

  if (!offer) {
    return (
      <View style={[styles.centerContainer, { paddingTop: insets.top }]}>
        <Icon name='alert-circle' family='Ionicons' size={64} color={ERROR} />
        <Text variant='title' size='lg' weight='bold' style={styles.errorTitle}>
          {t('offers.offerNotFound')}
        </Text>
        <Button variant='primary' size='md' onPress={close}>
          {t('common.goBack')}
        </Button>
      </View>
    );
  }

  const { storeName: rawStoreName, addressLine, slotTimes } = checkoutSummary(offer);
  const storeName = rawStoreName ?? t('offers.establishmentFallback');
  // Arabic letters take the primary family whatever the app language (§3.1).
  const nameStyle = isArabic || ARABIC_SCRIPT.test(storeName) ? styles.displayArabic : undefined;
  const pickupDay = t(
    isPickupTomorrow(offer.availableFrom, serverNow())
      ? 'offers.pickupDayTomorrow'
      : 'offers.pickupDayToday',
  );
  const slotLine = slotTimes !== null ? `${pickupDay} · ${slotTimes}` : pickupDay;
  const cashTitle =
    deliveryMode === 'delivery' ? 'checkout.cashOnDelivery' : 'checkout.cashAtPickup';
  const cashDetail =
    deliveryMode === 'delivery' ? 'checkout.payDriverAtDoor' : 'checkout.payShopDirectly';
  const sectionLabelStyle = [styles.sectionLabel, isArabic && styles.sectionLabelArabic];
  const errorMessage = orderError ?? validationError;
  const confirmBlocked = isCreatingOrder || feeUnknown;

  const rise = (value: Animated.Value) => ({
    opacity: value,
    transform: [
      { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [REVEAL_RISE, 0] }) },
    ],
  });

  return (
    <View style={styles.container}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        contentContainerStyle={styles.scroll}
      >
        {/* Hero: the bag drops in once when the screen opens */}
        <LinearGradient
          colors={HERO_GRADIENT}
          style={[styles.hero, { height: HERO_HEIGHT + insets.top, paddingTop: insets.top }]}
        >
          <Animated.View
            testID='checkout-hero-bag'
            style={{
              opacity: heroIn,
              transform: [
                {
                  translateY: heroIn.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-BAG_DROP, 0],
                  }),
                },
                {
                  rotate: heroIn.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['-8deg', '0deg'],
                  }),
                },
              ],
            }}
          >
            <CheckoutArt name='bag' size={HERO_ART_SIZE} />
          </Animated.View>
          <View style={[styles.topNav, { top: insets.top + sp.sm }]}>
            <Pressable
              testID='checkout-close'
              onPress={close}
              disabled={isCreatingOrder}
              accessibilityRole='button'
              accessibilityLabel={t('common.close')}
              accessibilityHint={t('checkout.a11yCloseHint')}
              style={styles.roundButton}
            >
              <Icon name='close' family='Ionicons' size={22} color={TEXT_STRONG} />
            </Pressable>
          </View>
        </LinearGradient>

        <View style={styles.sheet}>
          {/* What is being bought */}
          <Text style={[styles.eyebrow, isArabic && styles.eyebrowArabic]}>
            {t('checkout.yourOrder')}
          </Text>
          <RNText accessibilityRole='header' style={[styles.storeName, nameStyle]}>
            {storeName}
          </RNText>
          <View style={styles.orderLine}>
            <View style={[styles.slotArt, { backgroundColor: CHECKOUT_ART_TINT.clock }]}>
              <CheckoutArt name='clock' size={SLOT_ART_SIZE} />
            </View>
            <View style={styles.orderLineText}>
              <Text testID='checkout-slot' style={styles.slot}>
                {slotLine}
              </Text>
              <Text testID='checkout-bag-line' style={styles.bagLine}>
                {`${offer.title} × ${quantity}`}
              </Text>
            </View>
          </View>

          <View style={styles.priceRow}>
            <View>
              <RNText style={[styles.price, isArabic && styles.displayArabic]}>
                {money(subtotal)}
              </RNText>
              {hasDiscount && <Text style={styles.strike}>{money(originalTotal)}</Text>}
            </View>
            {hasDiscount && (
              <View style={styles.savePill}>
                <Text style={styles.saveText}>
                  {t('checkout.youSave', { amount: discount.toFixed(2), currency })}
                </Text>
              </View>
            )}
          </View>

          {/* How it is received */}
          <Text style={sectionLabelStyle}>{t('checkout.fulfillmentMethod')}</Text>
          <View style={styles.tiles} accessibilityRole='radiogroup'>
            <CheckoutChoiceTile
              testID='checkout-pickup'
              art='shop'
              label={t('checkout.pickup')}
              detail={t('checkout.pickupShort')}
              selected={deliveryMode === 'pickup'}
              onPress={() => chooseFulfillment('pickup')}
              accessibilityHint={t('checkout.pickupHint')}
              reduceMotion={reduceMotion}
              rtl={isRTL}
            />
            <CheckoutChoiceTile
              testID='checkout-delivery'
              art='scooter'
              label={t('checkout.delivery')}
              detail={t('checkout.deliveryShort')}
              selected={deliveryMode === 'delivery'}
              onPress={() => chooseFulfillment('delivery')}
              accessibilityHint={t('checkout.deliveryHint')}
              reduceMotion={reduceMotion}
              rtl={isRTL}
            />
          </View>

          <View style={styles.where}>
            {deliveryMode === 'pickup' ? (
              <Animated.View
                testID='checkout-shop-address'
                style={[styles.addressCard, rise(pickupIn)]}
              >
                <View style={[styles.addressArt, { backgroundColor: CHECKOUT_ART_TINT.shop }]}>
                  <CheckoutArt name='shop' size={ADDRESS_ART_SIZE} />
                </View>
                <View style={styles.addressText}>
                  <Text style={styles.addressStrong}>{addressLine ?? storeName}</Text>
                  <Text style={styles.addressMuted}>{slotLine}</Text>
                </View>
              </Animated.View>
            ) : deliveryPin ? (
              <View testID='checkout-delivery-map'>
                <Animated.View style={rise(mapIn)}>
                  <Text style={styles.mapHint}>{t('checkout.mapLabel')}</Text>
                </Animated.View>
                {/* The map itself never fades: a map view does not take a
                    parent's opacity on every Android device. */}
                <View style={styles.map}>
                  <MapView
                    style={StyleSheet.absoluteFill}
                    initialRegion={{
                      latitude: deliveryPin.lat,
                      longitude: deliveryPin.lng,
                      latitudeDelta: 0.005,
                      longitudeDelta: 0.005,
                    }}
                    zoomEnabled={true}
                    zoomControlEnabled={true}
                    onRegionChangeComplete={region =>
                      setDeliveryPin({ lat: region.latitude, lng: region.longitude })
                    }
                  />
                  {/* Static crosshair pin — the map scrolls beneath it */}
                  <View style={styles.mapPin} pointerEvents='none'>
                    <Animated.View
                      style={{
                        opacity: pinIn,
                        transform: [
                          {
                            translateY: pinIn.interpolate({
                              inputRange: [0, 1],
                              outputRange: [-PIN_DROP, 0],
                            }),
                          },
                        ],
                      }}
                    >
                      <CheckoutArt name='mapPin' size={MAP_PIN_SIZE} />
                    </Animated.View>
                  </View>
                </View>
                <Animated.View style={[styles.deliveryAddress, rise(mapIn)]}>
                  <View style={[styles.addressArt, { backgroundColor: CHECKOUT_ART_TINT.mapPin }]}>
                    <CheckoutArt name='mapPin' size={ADDRESS_ART_SIZE} />
                  </View>
                  <View style={styles.addressText}>
                    {deliveryAddressText !== '' && (
                      <Text style={styles.addressStrong}>{deliveryAddressText}</Text>
                    )}
                    {distanceKm !== null && (
                      <Text style={styles.addressMuted}>
                        {t('checkout.distanceFromMerchant', { distance: distanceKm.toFixed(1) })}
                      </Text>
                    )}
                  </View>
                </Animated.View>
              </View>
            ) : (
              <Animated.View
                testID='checkout-locating'
                style={[styles.mapPlaceholder, rise(locatingIn)]}
              >
                <ActivityIndicator color={PRIMARY} />
                <Text style={styles.addressMuted}>{t('checkout.gettingLocation')}</Text>
              </Animated.View>
            )}
          </View>

          {/* How it is paid: who receives the money */}
          <Text style={sectionLabelStyle}>{t('checkout.paymentMethod')}</Text>
          <View style={styles.paymentCard} accessibilityRole='radiogroup'>
            <CheckoutPaymentRow
              testID='checkout-pay-cash'
              art='cash'
              title={t(cashTitle)}
              detail={t(cashDetail)}
              selected={!payingOnline}
              accessibilityHint={t('checkout.cashPaymentHint')}
              reduceMotion={reduceMotion}
              {...(onlinePaymentEnabled ? { onPress: () => choosePayment('cash') } : {})}
            />
            {/* Online payment — server-gated, see useFeatureFlags */}
            {onlinePaymentEnabled && (
              <CheckoutPaymentRow
                testID='checkout-pay-online'
                art='card'
                title={t('checkout.onlinePayment')}
                detail={t('checkout.onlinePaymentSub')}
                selected={payingOnline}
                onPress={() => choosePayment('online')}
                accessibilityHint={t('checkout.onlinePaymentHint')}
                reduceMotion={reduceMotion}
                divided
              />
            )}
          </View>

          {/* Receipt - the same lines the order will store */}
          <Text style={sectionLabelStyle}>{t('checkout.orderSummary')}</Text>
          <View style={styles.lines}>
            {/* Omitted rather than shown as zero when there is no real reduction. */}
            {hasDiscount && (
              <>
                <View style={styles.line}>
                  <Text style={styles.lineLabel}>{t('checkout.originalPrice')}</Text>
                  <Text style={[styles.lineValue, styles.lineStrike]}>{money(originalTotal)}</Text>
                </View>
                <View style={styles.line}>
                  <Text style={styles.lineLabel}>{t('orders.discount')}</Text>
                  <Text style={[styles.lineValue, styles.lineDiscount]}>-{money(discount)}</Text>
                </View>
              </>
            )}
            <View style={styles.line}>
              <Text style={styles.lineLabel}>{t('common.subtotal')}</Text>
              <Text style={styles.lineValue}>{money(subtotal)}</Text>
            </View>
            {/* Delivery only: pickup has no fee line at all, not "0.00" (§16). */}
            {deliveryMode === 'delivery' && (
              <View style={styles.line} testID='checkout-fee-line'>
                <Text style={styles.lineLabel}>{t('checkout.deliveryFee')}</Text>
                {feeUnknown ? (
                  <Text style={[styles.lineValue, styles.lineCalculating]}>
                    {t('checkout.calculatingFee')}
                  </Text>
                ) : (
                  <Text style={styles.lineValue}>{money(deliveryFee)}</Text>
                )}
              </View>
            )}
            <View style={styles.totalLine} testID='checkout-total-line'>
              <Text style={styles.totalLabel}>{t('checkout.totalAmount')}</Text>
              {feeUnknown ? (
                <Text style={[styles.lineValue, styles.lineCalculating]}>
                  {t('checkout.calculatingFee')}
                </Text>
              ) : (
                <Text style={styles.totalValue}>{money(total)}</Text>
              )}
            </View>
          </View>
        </View>
      </ScrollView>

      {/* Footer: always visible, the error right above the button */}
      <View
        style={[styles.footer, { paddingBottom: Math.max(insets.bottom, sp.md) }]}
        testID='checkout-footer'
      >
        {errorMessage != null && (
          <View style={styles.errorBanner} accessibilityRole='alert' testID='checkout-error'>
            <Icon name='warning' family='Ionicons' size={20} color={ERROR} />
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        )}
        <Pressable
          testID='checkout-confirm'
          accessibilityRole='button'
          accessibilityState={{ disabled: confirmBlocked, busy: isCreatingOrder }}
          accessibilityHint={t('checkout.a11yConfirmHint')}
          onPress={() => {
            void guardedConfirmOrder();
          }}
          disabled={confirmBlocked}
          style={({ pressed }) => [
            styles.cta,
            pressed && styles.ctaPressed,
            isCreatingOrder && styles.ctaBusy,
            !isCreatingOrder && feeUnknown && styles.ctaWaiting,
          ]}
        >
          {isCreatingOrder ? (
            <>
              <ActivityIndicator color={ON_PRIMARY} />
              <Text style={styles.ctaPlainText}>{t('checkout.placingOrder')}</Text>
            </>
          ) : feeUnknown ? (
            <Text style={styles.ctaWaitingText}>{t('checkout.waitingForLocation')}</Text>
          ) : (
            <>
              <RNText style={[styles.ctaText, isArabic && styles.displayArabic]}>
                {`${t('checkout.confirmOrder')} · ${money(total)}`}
              </RNText>
              <Icon name='arrow-forward' family='Ionicons' size={20} color={ON_PRIMARY} />
            </>
          )}
        </Pressable>
      </View>

      <PhoneVerificationModal
        visible={phoneVerificationModal.isVisible}
        requiresPhoneSetup={phoneVerificationModal.requiresPhoneSetup}
        requiresPhoneVerification={phoneVerificationModal.requiresPhoneVerification}
        onClose={closePhoneVerificationModal}
        onVerificationComplete={handleVerificationComplete}
      />

      {/* Single morph modal: opens with loading state, morphs to content */}
      <OrderSuccessModal
        visible={(isCreatingOrder && isPhoneVerified) || successModalVisible}
        loading={isCreatingOrder && !successModalVisible}
        order={createdOrder}
        onDismiss={handleSuccessModalDismiss}
      />

      {/* Konnect payment WebView for online payments */}
      {paymentUrl ? (
        <KonnectPaymentSheet
          visible={paymentSheetVisible}
          payUrl={paymentUrl}
          onResult={handlePaymentResult}
        />
      ) : null}
    </View>
  );
};
