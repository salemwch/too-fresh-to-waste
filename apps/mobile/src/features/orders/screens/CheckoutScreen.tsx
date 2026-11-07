import { formatOfferPrice } from '@foodwaste/shared';
import { CommonActions, StackActions, usePreventRemove } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Animated, Pressable, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import MapView from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BusyIndicator, Text, Button, Icon } from '@/design-system/components/atoms';
import {
  StatusBarProtection,
  iconStyleForGround,
  useStatusBarProtection,
} from '@/design-system/components/atoms/StatusBarProtection';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { serverNow } from '@/services/serverClock';
import { selectAuthUser, selectIsPhoneVerified } from '@/features/auth/store/authSlice';
import { offerDetailQueryKey } from '@/features/offers/hooks/offerQueryRoots';
import { useOffer } from '@/features/offers/hooks/useOffers';
import { nearbyOffersService } from '@/features/offers/services/nearbyOffersService';
import { isOfferGone } from '@/features/offers/utils/offerLoadError';
import { useAppSelector } from '@/hooks';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { usePressGuard } from '@/hooks/usePressGuard';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useTunisToday } from '@/hooks/useTunisToday';
import { isAppRTL } from '@/i18n/direction';
import { analytics } from '@/utils/analytics';
import { haversineKm } from '@/utils/geo';
import { haptic } from '@/utils/haptics';
import { Logger } from '@/utils/logger';
import { pickupDateLabel, pickupDay } from '@/utils/pickupDay';

import { CHECKOUT_ART_TINT, CheckoutArt } from '../components/CheckoutArt';
import { CheckoutChoiceTile } from '../components/CheckoutChoiceTile';
import { CheckoutPaymentRow } from '../components/CheckoutPaymentRow';
import { KonnectPaymentSheet } from '../components/KonnectPaymentSheet';
import { OrderSuccessModal } from '../components/OrderSuccessModal';
import { PhoneVerificationModal } from '../components/PhoneVerificationModal';
import { SkeletonCheckoutScreen } from '../components/SkeletonCheckoutScreen';
import { useEntrance } from '../hooks/useCheckoutMotion';
import { useCreateOrder } from '../hooks/useCreateOrder';
import { useDeliveryPoint } from '../hooks/useDeliveryPoint';
import { checkoutSummary } from '../utils/checkoutSummary';
import { computeCheckoutPricing, quoteDeliveryFee } from '../utils/checkoutPricing';
import { offerStock, type OfferStock } from '../utils/offerStock';
import { refreshOfferStock } from '../utils/refreshOfferStock';

import {
  ADDRESS_ART_SIZE,
  ERROR,
  HERO_ART_SIZE,
  HERO_GRADIENT,
  HERO_HEIGHT,
  MAP_PIN_SIZE,
  ON_PRIMARY,
  PRIMARY,
  SHEET_TOP,
  SLOT_ART_SIZE,
  SURFACE,
  TEXT_STRONG,
  styles,
} from './CheckoutScreen.styles';

import type { LatLng, LocateAction, LocateStatus } from '../hooks/useDeliveryPoint';
import type { CreateOrderDto, Order } from '../types/order.types';
import type { MainStackParamList, PaymentReturn } from '@/navigation/types';
import type { RootState } from '@/store';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { Region } from 'react-native-maps';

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

/** Where the map starts with no stored location and no shop: central Tunis. */
const CITY_FALLBACK: LatLng = { lat: 36.8065, lng: 10.1815 };
/** About one street around the point. */
const MAP_SPAN = 0.005;
const MAP_MOVE_MS = 400;

/** GPS statuses where the delivery point is the user's to set (DESIGN.md §19-E44). */
const LOCATE_BY_HAND: readonly LocateStatus[] = [
  'approximate',
  'denied',
  'blocked',
  'restricted',
  'servicesOff',
  'failed',
];

/** The words for an offer that cannot take this order; `fewer` has its own. */
const STOCK_MESSAGE_KEY: Record<Exclude<OfferStock['kind'], 'ok' | 'fewer'>, string> = {
  soldOut: 'checkout.offerSoldOut',
  expired: 'checkout.offerExpired',
  unavailable: 'checkout.offerGoneTitle',
};

const STOCK_OK: OfferStock = Object.freeze({ kind: 'ok' });

const locateMessageKey = (status: LocateStatus): string => {
  switch (status) {
    case 'failed':
      return 'checkout.locationNotFound';
    case 'approximate':
      return 'checkout.locationApproximate';
    case 'restricted':
      return 'checkout.locationRestricted';
    case 'servicesOff':
      return 'checkout.locationServicesOff';
    default:
      return 'checkout.locationOff';
  }
};

const locateActionKey = (action: NonNullable<LocateAction>, status: LocateStatus): string => {
  if (action === 'settings') {
    return status === 'servicesOff' ? 'checkout.turnOnLocation' : 'checkout.openSettings';
  }
  if (status === 'failed') return 'common.tryAgain';
  if (status === 'approximate') return 'checkout.usePreciseLocation';
  return 'checkout.useMyLocation';
};

const selectStoredCoordinates = (state: RootState) => state.location.coordinates;

/*
 * Status-bar icons (§19-E48): the hero's top is the pale teal `primary[200]` and
 * the sheet is white, both light grounds, so dark icons on either side. The
 * screen is light-only (§19-E44).
 */
const STATUS_BAR_ICONS = {
  hero: iconStyleForGround('light'),
  content: iconStyleForGround('light'),
} as const;

export const CheckoutScreen: React.FC<CheckoutScreenProps> = ({ navigation, route }) => {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const protection = useStatusBarProtection({
    contentTop: SHEET_TOP + insets.top,
    icons: STATUS_BAR_ICONS,
    navigation,
  });
  const reduceMotion = useReducedMotion();
  const today = useTunisToday();
  const isRTL = isAppRTL();
  const isArabic = i18n.language?.startsWith('ar') === true;
  const queryClient = useQueryClient();
  const { offerId, quantity: initialQuantity = 1 } = route.params;

  // Named selector returns a primitive boolean — re-renders ONLY when this value flips,
  // not when unrelated user fields (name, avatar, email…) change.
  const isPhoneVerified = useAppSelector(selectIsPhoneVerified);
  const authUser = useAppSelector(selectAuthUser);

  // Starts at what offer details chose; lowered only by the user, to the bags
  // left ("Take N"), when this open's fetch finds fewer.
  const [quantity, setQuantity] = useState(initialQuantity);
  const [selectedFulfillment, setSelectedFulfillment] = useState<'pickup' | 'delivery'>('pickup');
  const [selectedPayment, setSelectedPayment] = useState<'cash' | 'online'>('cash');
  const [customerNotes] = useState('');

  const { onlinePayment: onlinePaymentEnabled, deliveryOrders: deliveryEnabled } =
    useFeatureFlags();

  // The flag arrives after first paint and can flip mid-session, so a stale
  // 'online' selection has to be walked back — otherwise the card disappears
  // while the order still carries paymentMethod: 'online'.
  useEffect(() => {
    if (!onlinePaymentEnabled && selectedPayment === 'online') {
      setSelectedPayment('cash');
    }
  }, [onlinePaymentEnabled, selectedPayment]);

  // The same for delivery (FEATURE_DELIVERY_ORDERS): switched off mid-session,
  // or after the API refused a delivery order (the refusal refetches the
  // flags), a delivery choice goes back to pickup instead of being sent again.
  useEffect(() => {
    if (!deliveryEnabled && selectedFulfillment === 'delivery') {
      setSelectedFulfillment('pickup');
    }
  }, [deliveryEnabled, selectedFulfillment]);

  const deliveryMode = selectedFulfillment;
  const payingOnline = selectedPayment === 'online' && onlinePaymentEnabled;

  const selectedPaymentMethod: CreateOrderDto['paymentMethod'] = (() => {
    if (payingOnline) return 'online';
    return selectedFulfillment === 'delivery' ? 'pay_on_delivery' : 'cash_on_pickup';
  })();
  const [deliveryAddressText, setDeliveryAddressText] = useState<string>('');
  const sentAddress = useRef<{ at: LatLng; city: string } | null>(null);

  const [successModalVisible, setSuccessModalVisible] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<Order | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Payment sheet state for online payments
  const [paymentSheetVisible, setPaymentSheetVisible] = useState(false);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);

  /*
   * The same query as offer details, so coming from there the offer shows at
   * once - and is fetched again behind it on every open, since the price, the
   * bags left and the end time are what the user is about to agree to. An
   * offer the API no longer has (404 / 410) is not retried; a load that may
   * pass is, and then offers "Retry". Confirm waits for this open's own fetch:
   * the copy from offer details can be minutes old (§19-E44).
   */
  const {
    data: offer,
    error: offerError,
    refetch: refetchOffer,
    isFetchedAfterMount: offerFetchedHere,
    isPaused: offerLoadPaused,
  } = useOffer(offerId, { refetchOnMount: 'always' });

  // Establishment coordinates from the populated offer (GeoJSON [lng, lat]);
  // none rather than 0,0 when the pair is incomplete.
  const estCoords = (() => {
    const eid = offer?.establishmentId;
    if (typeof eid === 'object' && eid?.address?.coordinates?.coordinates) {
      const [lng, lat] = eid.address.coordinates.coordinates;
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat: Number(lat), lng: Number(lng) };
      }
    }
    return null;
  })();

  /*
   * Delivery never waits on GPS (DESIGN.md §19-E44): the map starts at the
   * stored location, else the shop, else the city, and the point is confirmed
   * by a fix or by the user moving the map.
   */
  const stored = useAppSelector(selectStoredCoordinates);
  const mapStart: LatLng = stored
    ? { lat: stored.latitude, lng: stored.longitude }
    : (estCoords ?? CITY_FALLBACK);
  const delivery = useDeliveryPoint(selectedFulfillment === 'delivery', mapStart);
  const deliveryPin = delivery.point;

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
  const pinIn = useEntrance(deliveryMode === 'delivery', reduceMotion);
  const mapIn = useEntrance(pinFound, reduceMotion, 'timing');
  const pickupIn = useEntrance(deliveryMode === 'pickup', reduceMotion, 'timing');
  const locatingIn = useEntrance(locatingDelivery, reduceMotion, 'timing');

  /*
   * The map moves to a GPS fix; the user's own moves need nothing. A drag is
   * known by `onPanDrag` (both providers) or `isGesture` (Google only); a move
   * with neither is weighed by distance in the hook.
   */
  const mapRef = useRef<MapView>(null);
  const draggingMap = useRef(false);
  const fixTarget = delivery.target;
  useEffect(() => {
    if (fixTarget === null) return;
    mapRef.current?.animateToRegion(
      {
        latitude: fixTarget.lat,
        longitude: fixTarget.lng,
        latitudeDelta: MAP_SPAN,
        longitudeDelta: MAP_SPAN,
      },
      reduceMotion ? 0 : MAP_MOVE_MS,
    );
  }, [fixTarget, reduceMotion]);
  // A new map starts with no drag in progress, whatever the last one was doing.
  const mapShown = delivery.center !== null;
  useEffect(() => {
    draggingMap.current = false;
  }, [mapShown]);
  const { onMapMoved } = delivery;
  const handleRegionChangeComplete = useCallback(
    (region: Region, details?: { isGesture?: boolean }) => {
      const byUser = draggingMap.current || details?.isGesture === true;
      draggingMap.current = false;
      onMapMoved({ lat: region.latitude, lng: region.longitude }, byUser);
    },
    [onMapMoved],
  );
  const handlePanDrag = useCallback(() => {
    draggingMap.current = true;
  }, []);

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

  /*
   * Reverse-geocode the delivery point (debounced). The address belongs to one
   * point: it is cleared the moment the point moves and a late answer for an
   * older point is dropped, so a confirm right after a drag never sends the
   * previous street with the new coordinates (it sends the coordinates).
   */
  useEffect(() => {
    setDeliveryAddressText('');
    if (!deliveryPin) return undefined;

    let current = true;
    const coordinatesText = `${deliveryPin.lat.toFixed(5)}, ${deliveryPin.lng.toFixed(5)}`;
    const timer = setTimeout(() => {
      nearbyOffersService
        .reverseGeocode({ latitude: deliveryPin.lat, longitude: deliveryPin.lng })
        .then(addr => {
          if (!current) return;
          const text =
            addr.formattedAddress ||
            [addr.street, addr.city, addr.postalCode].filter(Boolean).join(', ') ||
            coordinatesText;
          setDeliveryAddressText(text);
        })
        .catch(() => {
          if (current) setDeliveryAddressText(coordinatesText);
        });
    }, 600);

    return () => {
      current = false;
      clearTimeout(timer);
    };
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
      void queryClient.invalidateQueries({ queryKey: offerDetailQueryKey(offerId) });
      refreshOfferStock(queryClient);
    },
    onError: error => {
      Logger.error('[CheckoutScreen] Order creation failed', {}, error);
      // A refusal is often the offer changing (the last bags taken, the offer
      // ended): fetch it again so the footer shows what is left now.
      void refetchOffer({ cancelRefetch: false });
    },
  });

  /*
   * While the order is being placed, nothing leaves this screen: the close
   * button is disabled, and this stops Android back and `goBack` (and, through
   * native-stack's `preventNativeDismiss`, the iOS swipe). Its answer - the
   * payment page for an online order, the success sheet otherwise - has to
   * land here. Released the moment the request ends, success or failure; a
   * retry keeps the attempt's Idempotency-Key, so it never doubles the order.
   */
  usePreventRemove(isCreatingOrder, () => undefined);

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

    // Every check below reads this open's own fetch: the copy offer details
    // left may still show bags that are gone. A fetch that failed counts as
    // none (TanStack marks it fetched all the same), so the copy is never
    // trusted. Asked for again, joining a fetch still running.
    if (!offerFetchedHere || offerError != null) {
      setValidationError(t('checkout.offerNotLoaded'));
      void refetchOffer({ cancelRefetch: false });
      return;
    }
    // Confirm is disabled on each of these, and the footer's stock notice says
    // why and what to do. Reached anyway after phone verification, which
    // confirms on its own: no order, and no second message - the notice is
    // already there, and an error set here would outlive it.
    if (offerStock(offer, quantity).kind !== 'ok') return;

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
      await queryClient.invalidateQueries({ queryKey: offerDetailQueryKey(offerId) });
      return;
    }

    // pickupDate must be strictly in the future for @IsFutureDate(0) on the backend.
    // 2-minute buffer absorbs network latency and server clock skew safely.
    const pickupDate = new Date(Math.max(now.getTime() + 2 * 60 * 1000, offerStartTime.getTime()));
    Logger.debug('[CheckoutScreen] Final pickup date selected', {
      pickupDateIso: pickupDate.toISOString(),
      pickupDateTimestamp: pickupDate.getTime(),
    });

    /*
     * For one point, the address sent is the one first sent. The API's
     * Idempotency-Key covers the whole address, so a retry carrying the street
     * the geocode found in between would count as a second order.
     */
    let deliveryCity = '';
    if (deliveryMode === 'delivery' && deliveryPin) {
      const sent = sentAddress.current;
      deliveryCity =
        sent !== null && sent.at.lat === deliveryPin.lat && sent.at.lng === deliveryPin.lng
          ? sent.city
          : deliveryAddressText || `${deliveryPin.lat.toFixed(5)}, ${deliveryPin.lng.toFixed(5)}`;
      sentAddress.current = { at: deliveryPin, city: deliveryCity };
    }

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
            deliveryAddress: { city: deliveryCity, coordinates: deliveryPin },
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
    offerFetchedHere,
    offerError,
    refetchOffer,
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
  // The number asked for at checkout entry only saves it: nobody has confirmed
  // the bags, the pickup or the payment yet. An order refused for the number
  // was confirmed, so saving the number places it.
  const { orderWaiting } = phoneVerificationModal;
  const handleVerificationComplete = useCallback(async () => {
    closePhoneVerificationModal();
    if (!orderWaiting) return;
    try {
      await handleConfirmOrder();
    } catch (error) {
      Logger.error(
        '[CheckoutScreen] Order creation failed after phone verification',
        {},
        error instanceof Error ? error : new Error('Unknown error'),
      );
      setValidationError(t('checkout.orderFailed'));
    }
  }, [closePhoneVerificationModal, handleConfirmOrder, orderWaiting, t]);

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
      void queryClient.invalidateQueries({ queryKey: offerDetailQueryKey(offerId) });
      refreshOfferStock(queryClient);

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
  // The offer's prices as OfferDetails and the push print them.
  const money = (amount: number): string => formatOfferPrice(amount, currency);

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
  // To Home, where the offers are: checkout opens from an offer page or from
  // an order (Orders tab), and neither would show another offer.
  const seeOtherOffers = useCallback(
    () => navigation.dispatch(StackActions.popTo('MainTabs', { screen: 'Home' })),
    [navigation],
  );
  const retryOffer = useCallback(() => {
    void refetchOffer();
  }, [refetchOffer]);
  // "Take N": the bags left, as this open's fetch counted them. The rest of
  // checkout (mode, point, payment) stays as it is.
  const takeBagsLeft = useCallback(() => {
    if (!offer) return;
    const stockNow = offerStock(offer, quantity);
    if (stockNow.kind !== 'fewer') return;
    setQuantity(stockNow.left);
    setValidationError(null);
    haptic('selection');
  }, [offer, quantity]);

  // The API no longer has it: true even over the copy from offer details. Not
  // once an order is on its way: the offer can go (the last bag was this one)
  // while the success modal or the payment sheet is open, and replacing the
  // screen would close them before the order is shown.
  const orderUnderway = isCreatingOrder || createdOrder !== null || paymentUrl !== null;
  const offerGone = offerError != null && isOfferGone(offerError) && !orderUnderway;

  if (!offer || offerGone) {
    // Loading, including the automatic retries of a load that may pass and a
    // tap on Retry: a refetch with no offer cached clears the error (TanStack
    // Query's `fetchState`), so the retry draws this same skeleton and its
    // 300 ms reveal, never a spinner on the button. A load waiting for a
    // connection (paused offline) has not got through.
    if (!offerGone && offerError == null && !offerLoadPaused) {
      return <SkeletonCheckoutScreen onClose={close} />;
    }

    // Gone is the answer, not a failure: say so and lead on. Anything else is
    // a load that did not get through: say that, and offer to try again.
    const gone = offerGone;
    return (
      <View
        style={[styles.centerContainer, { paddingTop: insets.top }]}
        testID={gone ? 'checkout-offer-gone' : 'checkout-load-failed'}
      >
        <Icon
          name={gone ? 'storefront-outline' : 'cloud-offline'}
          family='Ionicons'
          size={64}
          color={gone ? PRIMARY : ERROR}
        />
        <Text accessibilityRole='header' variant='sectionTitle' style={styles.errorTitle}>
          {t(gone ? 'checkout.offerGoneTitle' : 'checkout.loadFailedTitle')}
        </Text>
        <Text variant='body.medium' style={styles.errorBody}>
          {t(gone ? 'checkout.offerGoneBody' : 'checkout.loadFailedBody')}
        </Text>
        {gone ? (
          <Button variant='primary' size='md' onPress={seeOtherOffers} testID='checkout-see-offers'>
            {t('checkout.seeOtherOffers')}
          </Button>
        ) : (
          <>
            <Button variant='primary' size='md' onPress={retryOffer} testID='checkout-retry'>
              {t('common.retry')}
            </Button>
            <Button variant='text' size='md' onPress={close}>
              {t('common.goBack')}
            </Button>
          </>
        )}
      </View>
    );
  }

  const { storeName: rawStoreName, addressLine, slotTimes } = checkoutSummary(offer);
  const storeName = rawStoreName ?? t('offers.establishmentFallback');
  const day = pickupDay(offer.availableFrom, offer.availableUntil, today);
  const dayLabel =
    day.kind === 'today'
      ? t('offers.pickupDayToday')
      : day.kind === 'tomorrow'
        ? t('offers.pickupDayTomorrow')
        : t('offers.pickupDayOn', { date: pickupDateLabel(day.date, i18n.language, today) });
  const slotLine = slotTimes !== null ? `${dayLabel} · ${slotTimes}` : dayLabel;
  const cashTitle =
    deliveryMode === 'delivery' ? 'checkout.cashOnDelivery' : 'checkout.cashAtPickup';
  const cashDetail =
    deliveryMode === 'delivery' ? 'checkout.payDriverAtDoor' : 'checkout.payShopDirectly';
  const sectionLabelStyle = [styles.sectionLabel, isArabic && styles.sectionLabelArabic];
  // What the offer, as fetched on this open, allows: a failed or missing fetch
  // proves nothing, and an order under way is past this question.
  const offerChecked = offerFetchedHere && offerError == null;
  const stock = offerChecked && !orderUnderway ? offerStock(offer, quantity) : STOCK_OK;
  const stockBlocked = stock.kind !== 'ok';
  // The stock notice says it better than a refusal that led to it.
  const errorMessage = stockBlocked ? null : (orderError ?? validationError);
  const confirmBlocked = isCreatingOrder || feeUnknown || stockBlocked;
  // GPS has given up (refused, blocked, restricted, no fix) or is only
  // approximate: the point is the user's to set.
  const locateNeedsHand = LOCATE_BY_HAND.includes(delivery.status);
  const waitingLabel =
    deliveryMode === 'delivery' && deliveryPin === null && locateNeedsHand
      ? 'checkout.setDeliveryPoint'
      : 'checkout.waitingForLocation';

  const rise = (value: Animated.Value) => ({
    opacity: value,
    transform: [
      { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [REVEAL_RISE, 0] }) },
    ],
  });

  return (
    <View style={styles.container}>
      <Animated.ScrollView
        testID='checkout-scroll'
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        contentContainerStyle={styles.scroll}
        {...protection.scrollHandlers}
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
          <Text variant='label.medium' style={[styles.eyebrow, isArabic && styles.eyebrowArabic]}>
            {t('checkout.yourOrder')}
          </Text>
          <Text accessibilityRole='header' variant='screenTitle' style={styles.storeName}>
            {storeName}
          </Text>
          <View style={styles.orderLine}>
            <View style={[styles.slotArt, { backgroundColor: CHECKOUT_ART_TINT.clock }]}>
              <CheckoutArt name='clock' size={SLOT_ART_SIZE} />
            </View>
            <View style={styles.orderLineText}>
              <Text testID='checkout-slot' variant='label.medium' style={styles.slot}>
                {slotLine}
              </Text>
              <Text testID='checkout-bag-line' variant='body.small' style={styles.bagLine}>
                {`${offer.title} × ${quantity}`}
              </Text>
            </View>
          </View>

          <View style={styles.priceRow}>
            <View>
              <Text variant='priceLarge' style={styles.price}>
                {money(subtotal)}
              </Text>
              {hasDiscount && (
                <Text variant='priceOriginal' style={styles.strike}>
                  {money(originalTotal)}
                </Text>
              )}
            </View>
            {hasDiscount && (
              <View style={styles.savePill}>
                <Text variant='label.medium' style={styles.saveText}>
                  {t('checkout.youSave', { amount: discount.toFixed(2), currency })}
                </Text>
              </View>
            )}
          </View>

          {/* How it is received */}
          <Text variant='label.medium' style={sectionLabelStyle}>
            {t('checkout.fulfillmentMethod')}
          </Text>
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
            {deliveryEnabled ? (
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
            ) : null}
          </View>
          {deliveryEnabled ? null : (
            <Text
              variant='body.small'
              color='secondary'
              style={styles.deliveryOff}
              testID='checkout-delivery-unavailable'
            >
              {t('checkout.deliveryUnavailable')}
            </Text>
          )}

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
                  <Text variant='body.small' weight='semibold' style={styles.addressStrong}>
                    {addressLine ?? storeName}
                  </Text>
                  <Text variant='body.small' style={styles.addressMuted}>
                    {slotLine}
                  </Text>
                </View>
              </Animated.View>
            ) : delivery.center !== null ? (
              <View testID='checkout-delivery-map'>
                <Text variant='body.small' style={styles.mapHint}>
                  {t('checkout.mapLabel')}
                </Text>
                {/* There at once, whatever GPS does: the user can always set the
                    point by hand. The map itself never fades - a map view does
                    not take a parent's opacity on every Android device. */}
                <View style={styles.map}>
                  <MapView
                    ref={mapRef}
                    testID='checkout-map'
                    style={StyleSheet.absoluteFill}
                    initialRegion={{
                      latitude: delivery.center.lat,
                      longitude: delivery.center.lng,
                      latitudeDelta: MAP_SPAN,
                      longitudeDelta: MAP_SPAN,
                    }}
                    // Held still while the order is placed: the point in flight is the
                    // one shown.
                    scrollEnabled={!isCreatingOrder}
                    zoomEnabled={!isCreatingOrder}
                    zoomControlEnabled={!isCreatingOrder}
                    onPanDrag={handlePanDrag}
                    onRegionChangeComplete={handleRegionChangeComplete}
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
                {deliveryPin ? (
                  <Animated.View
                    testID='checkout-delivery-address'
                    style={[styles.deliveryAddress, rise(mapIn)]}
                  >
                    <View
                      style={[styles.addressArt, { backgroundColor: CHECKOUT_ART_TINT.mapPin }]}
                    >
                      <CheckoutArt name='mapPin' size={ADDRESS_ART_SIZE} />
                    </View>
                    <View style={styles.addressText}>
                      {deliveryAddressText !== '' && (
                        <Text variant='body.small' weight='semibold' style={styles.addressStrong}>
                          {deliveryAddressText}
                        </Text>
                      )}
                      {distanceKm !== null && (
                        <Text variant='body.small' style={styles.addressMuted}>
                          {t('checkout.distanceFromMerchant', { distance: distanceKm.toFixed(1) })}
                        </Text>
                      )}
                    </View>
                  </Animated.View>
                ) : (
                  <Animated.View
                    testID='checkout-delivery-status'
                    accessibilityLiveRegion='polite'
                    style={[styles.deliveryAddress, rise(locatingIn)]}
                  >
                    {locateNeedsHand ? (
                      <>
                        <Text
                          variant='body.small'
                          style={[styles.addressMuted, styles.addressText]}
                        >
                          {t(locateMessageKey(delivery.status))}
                        </Text>
                        {delivery.action !== null && (
                          <Pressable
                            testID='checkout-locate-action'
                            onPress={
                              delivery.action === 'settings'
                                ? delivery.openSettings
                                : delivery.locate
                            }
                            accessibilityRole='button'
                            style={styles.locateAction}
                          >
                            <Text variant='button' style={styles.locateActionText}>
                              {t(locateActionKey(delivery.action, delivery.status))}
                            </Text>
                          </Pressable>
                        )}
                      </>
                    ) : (
                      <>
                        <BusyIndicator busy color={PRIMARY} testID='checkout-locating' />
                        <Text variant='body.small' style={styles.addressMuted}>
                          {t('checkout.gettingLocation')}
                        </Text>
                      </>
                    )}
                  </Animated.View>
                )}
              </View>
            ) : null}
          </View>

          {/* How it is paid: who receives the money */}
          <Text variant='label.medium' style={sectionLabelStyle}>
            {t('checkout.paymentMethod')}
          </Text>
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
          <Text variant='label.medium' style={sectionLabelStyle}>
            {t('checkout.orderSummary')}
          </Text>
          <View style={styles.lines}>
            {/* Omitted rather than shown as zero when there is no real reduction. */}
            {hasDiscount && (
              <>
                <View style={styles.line}>
                  <Text variant='body.medium' style={styles.lineLabel}>
                    {t('checkout.originalPrice')}
                  </Text>
                  <Text variant='priceOriginal' style={[styles.lineValue, styles.lineStrike]}>
                    {money(originalTotal)}
                  </Text>
                </View>
                <View style={styles.line}>
                  <Text variant='body.medium' style={styles.lineLabel}>
                    {t('orders.discount')}
                  </Text>
                  <Text variant='number' style={[styles.lineValue, styles.lineDiscount]}>
                    -{money(discount)}
                  </Text>
                </View>
              </>
            )}
            <View style={styles.line}>
              <Text variant='body.medium' style={styles.lineLabel}>
                {t('common.subtotal')}
              </Text>
              <Text variant='number' style={styles.lineValue}>
                {money(subtotal)}
              </Text>
            </View>
            {/* Delivery only: pickup has no fee line at all, not "0.00" (§16). */}
            {deliveryMode === 'delivery' && (
              <View style={styles.line} testID='checkout-fee-line'>
                <Text variant='body.medium' style={styles.lineLabel}>
                  {t('checkout.deliveryFee')}
                </Text>
                {feeUnknown ? (
                  <Text variant='body.medium' style={[styles.lineValue, styles.lineCalculating]}>
                    {t('checkout.calculatingFee')}
                  </Text>
                ) : (
                  <Text variant='number' style={styles.lineValue}>
                    {money(deliveryFee)}
                  </Text>
                )}
              </View>
            )}
            <View style={styles.totalLine} testID='checkout-total-line'>
              <Text variant='cardTitle' style={styles.totalLabel}>
                {t('checkout.totalAmount')}
              </Text>
              {feeUnknown ? (
                <Text variant='body.medium' style={[styles.lineValue, styles.lineCalculating]}>
                  {t('checkout.calculatingFee')}
                </Text>
              ) : (
                <Text variant='price' style={styles.totalValue}>
                  {money(total)}
                </Text>
              )}
            </View>
          </View>
        </View>
      </Animated.ScrollView>

      {/* Footer: always visible, the error right above the button */}
      <View
        style={[styles.footer, { paddingBottom: Math.max(insets.bottom, sp.md) }]}
        testID='checkout-footer'
      >
        {errorMessage != null && (
          <View style={styles.errorBanner} accessibilityRole='alert' testID='checkout-error'>
            <Icon name='warning' family='Ionicons' size={20} color={ERROR} />
            <Text variant='body.medium' style={styles.errorText}>
              {errorMessage}
            </Text>
          </View>
        )}
        {stock.kind !== 'ok' && (
          <View style={styles.errorBanner} accessibilityRole='alert' testID='checkout-stock'>
            <Icon name='warning' family='Ionicons' size={20} color={ERROR} />
            <View style={styles.stockNotice}>
              <Text variant='body.medium' style={styles.stockText}>
                {stock.kind === 'fewer'
                  ? t('checkout.onlyBagsLeft', { count: stock.left })
                  : t(STOCK_MESSAGE_KEY[stock.kind])}
              </Text>
              <Pressable
                testID='checkout-stock-action'
                accessibilityRole='button'
                onPress={stock.kind === 'fewer' ? takeBagsLeft : seeOtherOffers}
                style={styles.locateAction}
              >
                <Text variant='button' style={styles.locateActionText}>
                  {stock.kind === 'fewer'
                    ? t('checkout.takeBagsLeft', { count: stock.left })
                    : t('checkout.seeOtherOffers')}
                </Text>
              </Pressable>
            </View>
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
              <Text variant='button' style={styles.ctaPlainText}>
                {t('checkout.placingOrder')}
              </Text>
            </>
          ) : feeUnknown ? (
            <Text variant='button' style={styles.ctaWaitingText}>
              {t(waitingLabel)}
            </Text>
          ) : (
            <>
              <Text variant='button' style={styles.ctaText}>
                {`${t('checkout.confirmOrder')} · ${money(total)}`}
              </Text>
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

      {/* Last, so it sits over everything that scrolls under the bar (§19-E48). */}
      <StatusBarProtection color={SURFACE} opacity={protection.opacity} />
    </View>
  );
};
