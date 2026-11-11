/**
 * Driver Active Order Screen
 * The driver's in-flight delivery, in two stages:
 *
 *   driver_assigned   → heading to the store. Primary action: "Confirm Pickup".
 *   out_for_delivery  → carrying the food. The customer's code, then "Delivered".
 *
 * Data flow:
 *   useActiveOrder() is the source of truth — it survives an app restart. The
 *   order passed via route params only seeds the first paint so the screen has
 *   something to show before the query resolves. Once the query answers "no
 *   order" (closed elsewhere: support, a timeout), the route order no longer
 *   counts and the driver goes back to the list.
 *
 * Actions:
 *   - "Navigate in Maps" → deep-links to Waze (preferred) or Google Maps, aimed
 *     at the store before pickup and at the customer after it
 *   - "Confirm Pickup" → driver_assigned → out_for_delivery. The backend freezes
 *     the money instruction (`driverInstruction`) and the app shows it at
 *     once: "Pay the merchant x TND" from the TFTW float.
 *   - The customer's code, typed on this screen, then "Delivered" →
 *     out_for_delivery → delivered, resets to DriverOrdersList. The right code
 *     is the proof the food reached the customer; a driver always collects the
 *     full amount, so no cash figure is asked (owner rule 2026-11-04). A wrong
 *     code shows under the field, translated. A locked order (`pickupLocked`,
 *     five wrong codes) shows that in place of the field, until support unlocks
 *     it: the server's flag decides, so it holds across a remount.
 *   - Before pickup: "Unassign" → returns the order to the pool.
 *     After pickup: "Can't complete delivery" → ReportProblemSheet, which fails
 *     (cancels) the order, with the GPS point when the phone can give one. A
 *     collected order cannot go back to the pool: the merchant has been paid
 *     from the float.
 *   - In both stages: "Report a problem" → DriverReportSheet. The order keeps
 *     its status; the team sees the report and where the driver was.
 *   - Before pickup the store's name, and "You'll pay the store about x TND"
 *     from the backend's estimate (`payMerchantEstimate`). After pickup the
 *     money card shows the frozen figures instead.
 *
 * Money model: .claude/work/commission-settlement-model.md ("Driver cash").
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  PixelRatio,
  Platform,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import { shouldStackAtFontScale } from '@/design-system/utils/largeFontScale';

import { CommonActions } from '@react-navigation/native';
import MapView, { Marker, PROVIDER_GOOGLE } from 'react-native-maps';

import { Button, Icon, Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { useIsKeyboardShown } from '@/hooks/useIsKeyboardShown';
import { textAlignEnd } from '@/utils/rtl';
import { showSuccessToast } from '@/utils/toast';

import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import type {
  DriverActiveOrderNavigationProp,
  DriverActiveOrderRouteProp,
} from '@/navigation/types';

import { isCompleteHandoverCode } from '@/utils/handoverCode';

import { DriverLoadingSkeleton } from '../components/DriverLoadingSkeleton';
import { DeliveryCodeField } from '../components/DeliveryCodeField';
import { DeliveryMoneyCard } from '../components/DeliveryMoneyCard';
import { DriverReportSheet } from '../components/DriverReportSheet';
import { PayStoreEstimate } from '../components/PayStoreEstimate';
import { ReportProblemSheet } from '../components/ReportProblemSheet';
import {
  useActiveOrder,
  useFailDelivery,
  useMarkDelivered,
  useMarkPickedUp,
  useUnassignOrder,
} from '../hooks/useDriverOrders';
import { deliveryErrorKey, isWrongDeliveryCode } from '../utils/deliveryCodeErrors';
import type { DeliveryFailureReason, DeliveryRecovery } from '../utils/deliveryCash';
import { getDriverStoreName, getPayStoreEstimate } from '../utils/storeInfo';

// ---------------------------------------------------------------------------
// Design tokens
// ---------------------------------------------------------------------------

const PRIMARY_CONTAINER = colorTokens.base.primary[50];
const ERROR = colorTokens.base.error[500];
const ERROR_CONTAINER = colorTokens.base.error[50];
const SUCCESS_CONTAINER = colorTokens.base.success[50];
const SUCCESS_ON = colorTokens.base.success[600];
const WHITE = colorTokens.base.neutral[0];

const { base: sp, radius, sizing } = spacingTokens;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Props {
  navigation: DriverActiveOrderNavigationProp;
  route: DriverActiveOrderRouteProp;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The stages a driver holds an order in; a report can be filed in either. */
function canReportIn(status: string | undefined): boolean {
  return status === 'driver_assigned' || status === 'out_for_delivery';
}

function extractLatLng(
  coords:
    { lat: number; lng: number } | { type: string; coordinates: [number, number] } | undefined,
): { latitude: number; longitude: number } | null {
  if (!coords) return null;
  if ('lat' in coords) return { latitude: coords.lat, longitude: coords.lng };
  if ('coordinates' in coords && Array.isArray(coords.coordinates)) {
    const [lng, lat] = coords.coordinates;
    return { latitude: lat, longitude: lng };
  }
  return null;
}

async function openNavigation(latLng: { latitude: number; longitude: number }): Promise<void> {
  const { latitude: lat, longitude: lng } = latLng;
  const wazeUrl = `waze://ul?ll=${lat},${lng}&navigate=yes`;
  const gmapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;

  try {
    const canWaze = await Linking.canOpenURL(wazeUrl);
    await Linking.openURL(canWaze ? wazeUrl : gmapsUrl);
  } catch {
    // Silently ignore — both URLs failed (unlikely in prod)
  }
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '--:--';
  }
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString([], {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    });
  } catch {
    return '–';
  }
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

interface InfoRowProps {
  label: string;
  value: string;
}

const InfoRow: React.FC<InfoRowProps> = ({ label, value }) => {
  const styles = useStyles();

  return (
    <View style={styles.infoRow}>
      <Text variant='body.small' style={styles.infoLabel}>
        {label}
      </Text>
      <Text variant='body.small' weight='semibold' style={styles.infoValue} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
};

interface SectionCardProps {
  title: string;
  children: React.ReactNode;
}

const SectionCard: React.FC<SectionCardProps> = ({ title, children }) => {
  const styles = useStyles();

  return (
    <View style={styles.card}>
      <Text variant='label.medium' weight='semibold' transform='uppercase' style={styles.cardTitle}>
        {title}
      </Text>
      {children}
    </View>
  );
};

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

export default function DriverActiveOrderScreen({ navigation, route }: Props) {
  const styles = useStyles();
  /*
   * At a large system font scale the order label, the order number and the
   * status badge cannot share one row: every one of them grows and the badge,
   * being last, was pushed off the card edge entirely. Stack them instead.
   */
  const stackHeader = shouldStackAtFontScale(PixelRatio.getFontScale());
  const { t } = useTranslation();
  const { orderId, order: passedOrder } = route.params;

  // Server-owned active order. Survives an app restart, unlike the route param,
  // which only seeds the first paint so the screen is never briefly blank.
  const {
    data: fetchedOrder,
    isLoading,
    isFetching,
    refetch: refetchActiveOrder,
  } = useActiveOrder();
  // A null still being re-checked is not an answer yet: it may be a stale cache
  // entry from before this order was accepted.
  const closedElsewhere = fetchedOrder === null && !isFetching;
  const order = closedElsewhere ? null : (fetchedOrder ?? passedOrder);

  const { mutate: confirmPickup, isPending: isPickingUp } = useMarkPickedUp();
  const { mutate: deliver, isPending: isDelivering } = useMarkDelivered();
  const { mutate: unassign, isPending: isUnassigning } = useUnassignOrder();
  const { mutate: failDelivery, isPending: isReporting } = useFailDelivery();

  const [problemSheetOpen, setProblemSheetOpen] = useState(false);
  const [reportSheetOpen, setReportSheetOpen] = useState(false);
  // The customer's code, typed at the door, and the last refusal's copy key.
  const [deliveryCode, setDeliveryCode] = useState('');
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  // The footer grows with the code field and its error; the scroll content
  // keeps that much room at its end so nothing hides behind it.
  const [footerHeight, setFooterHeight] = useState(0);
  // Where this screen starts in the window, the header above it included: the
  // keyboard is measured from the window, a view's own frame from its parent.
  const rootRef = useRef<React.ElementRef<typeof View>>(null);
  const [headerOffset, setHeaderOffset] = useState(0);
  const keyboardShown = useIsKeyboardShown();
  // isPending only flips on the next render, so two taps in one frame both pass
  // the disabled check, and the second would count a second attempt on the code.
  const deliverSentRef = useRef(false);
  // Set once: the reset removes this route, so no focus ever needs to clear it.
  const leftForListRef = useRef(false);

  const isBusy = isPickingUp || isDelivering || isUnassigning || isReporting;

  // Before pickup the driver is heading to the store; after it, to the customer.
  // This drives the map focus, the nav deep-link, and the primary action.
  const hasCollected = order?.status === 'out_for_delivery';

  // Five wrong codes: the field is gone until support unlocks the order.
  const isLocked = order?.pickupLocked === true;

  // Who collects at the door. Online-paid orders collect nothing.
  const paidOnline =
    order?.paymentControl?.collector === 'PAYMENT_GATEWAY' ||
    order?.paymentDetails?.method === 'online';

  // Four digits, or six for an order placed before the change.
  const canDeliver = isCompleteHandoverCode(deliveryCode) && !isBusy;

  // ---------------------------------------------------------------------------
  // Navigation helpers
  // ---------------------------------------------------------------------------

  const resetToList = useCallback(() => {
    // Delivering empties the active order as well, which leaves by the effect
    // below: one reset, whichever runs first.
    if (leftForListRef.current) return;
    leftForListRef.current = true;
    // exactOptionalPropertyTypes causes a spurious mismatch between
    // ResetState | undefined and dispatch's payload type. The cast is safe —
    // the action is well-formed at runtime. See CheckoutScreen for precedent.
    const resetAction = CommonActions.reset({
      index: 0,
      routes: [{ name: 'DriverOrdersList' }],
    });
    navigation.dispatch(resetAction as Readonly<{ type: string }>);
  }, [navigation]);

  useEffect(() => {
    if (closedElsewhere) resetToList();
  }, [closedElsewhere, resetToList]);

  // The refusal that locked the order must not come back with the field once
  // support has unlocked it.
  useEffect(() => {
    if (isLocked) setDeliveryError(null);
  }, [isLocked]);

  // ---------------------------------------------------------------------------
  // Action handlers
  // ---------------------------------------------------------------------------

  const handleConfirmPickup = useCallback(() => {
    confirmPickup(orderId, {
      onSuccess: picked => {
        // The instruction is frozen now; show it while the driver is at the counter.
        const payMerchant = picked.driverInstruction?.payMerchant;
        if (payMerchant === undefined) return;
        Alert.alert(
          t('driver.payMerchantNowTitle'),
          payMerchant > 0
            ? t('driver.payMerchantNowBody', {
                amount: payMerchant.toFixed(3),
                currency: t('common.currency'),
              })
            : t('driver.payMerchantNothingBody'),
        );
      },
      onError: () => {
        Alert.alert(t('driver.pickupFailedTitle'), t('driver.pickupFailedBody'));
      },
    });
  }, [confirmPickup, orderId, t]);

  const clearDeliveryError = useCallback(() => setDeliveryError(null), []);

  // Only the "Delivered" button calls this, and it is disabled until the code
  // is complete (`canDeliver`), so no second check here.
  const handleDeliver = useCallback(() => {
    if (deliverSentRef.current) return;
    deliverSentRef.current = true;
    setDeliveryError(null);
    deliver(
      { orderId, deliveryCode },
      {
        onSuccess: resetToList,
        onError: error => {
          deliverSentRef.current = false;
          // Under the field, translated: a wrong code, a locked order, or any
          // other failure. The code stays, so a typo is one digit to fix.
          setDeliveryError(deliveryErrorKey(error));
          // Only a wrong code leaves the order as this screen knows it. Anything
          // else may mean it moved on: an answer of "no order" leaves for the list.
          if (!isWrongDeliveryCode(error)) void refetchActiveOrder();
        },
      },
    );
  }, [deliver, deliveryCode, orderId, refetchActiveOrder, resetToList]);

  const handleRootLayout = useCallback(() => {
    rootRef.current?.measureInWindow((_x, y) => setHeaderOffset(y));
  }, []);

  const handleFooterLayout = useCallback(
    (event: LayoutChangeEvent) => setFooterHeight(event.nativeEvent.layout.height),
    [],
  );

  const openProblemSheet = useCallback(() => setProblemSheetOpen(true), []);
  const closeProblemSheet = useCallback(() => setProblemSheetOpen(false), []);

  const handleReportProblem = useCallback(
    (input: { reason: DeliveryFailureReason; recovery: DeliveryRecovery; notes?: string }) => {
      failDelivery(
        { orderId, ...input },
        {
          onSuccess: () => {
            setProblemSheetOpen(false);
            resetToList();
          },
          onError: () => {
            Alert.alert(t('driver.reportFailedTitle'), t('driver.reportFailedBody'));
          },
        },
      );
    },
    [failDelivery, orderId, resetToList, t],
  );

  const openReportSheet = useCallback(() => setReportSheetOpen(true), []);
  const closeReportSheet = useCallback(() => setReportSheetOpen(false), []);

  // The order goes on: close the sheet and say it was received, nothing else.
  const handleReportSent = useCallback(() => {
    setReportSheetOpen(false);
    showSuccessToast(t('driver.reportSentTitle'), t('driver.reportSentBody'));
  }, [t]);

  const handleUnassign = useCallback(() => {
    // Before pickup only: nothing has been paid and the food is still at the store.
    Alert.alert(t('driver.unassignTitle'), t('driver.unassignBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('driver.unassign'),
        style: 'destructive',
        onPress: () => {
          unassign(
            { orderId },
            {
              onSuccess: resetToList,
              onError: error => {
                // 409: the order was collected meanwhile - the backend refuses to
                // pool an order whose merchant was paid from the float.
                const status = (error as { response?: { status?: number } }).response?.status;
                if (status === 409) {
                  Alert.alert(
                    t('driver.unassignAfterPickupTitle'),
                    t('driver.unassignAfterPickupBody'),
                  );
                  return;
                }
                Alert.alert(t('driver.unassignFailedTitle'), t('driver.unassignFailedBody'));
              },
            },
          );
        },
      },
    ]);
  }, [unassign, orderId, resetToList, t]);

  // ---------------------------------------------------------------------------
  // Loading / recovery states
  // ---------------------------------------------------------------------------

  if (isLoading && !passedOrder) {
    return (
      <DriverLoadingSkeleton label={t('driver.loadingDelivery')} testID='driver-active-loading' />
    );
  }

  // The delivery ended elsewhere (timeout auto-unassign, or an admin acted).
  // Send the driver back rather than leaving them on a screen with no order.
  if (!order) {
    return (
      <View style={styles.centerContainer}>
        <Text variant='body.medium' style={styles.loadingText}>
          {t('driver.noLongerAssigned')}
        </Text>
        <TouchableOpacity
          style={styles.backToListButton}
          onPress={resetToList}
          activeOpacity={0.85}
          accessibilityRole='button'
          accessibilityLabel={t('driver.a11yBackToOrders')}
          accessibilityHint={t('driver.a11yBackToOrdersHint')}
        >
          <Text variant='button' style={styles.backToListText}>
            {t('driver.backToOrders')}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const deliveryLatLng = extractLatLng(order?.deliveryAddress?.coordinates);
  const pickupLatLng = extractLatLng(order?.establishmentAddress?.coordinates);

  // Where the driver is headed next. Falls back to the other leg if one set of
  // coordinates is missing, so the map still renders something useful.
  const navTarget = hasCollected
    ? (deliveryLatLng ?? pickupLatLng)
    : (pickupLatLng ?? deliveryLatLng);

  const pickupCity = order?.establishmentAddress?.city;
  const pickupStreet = order?.establishmentAddress?.street;
  // Before pickup only: after it the money card holds the final figures.
  const storeName = hasCollected ? null : getDriverStoreName(order);
  const payStoreEstimate = hasCollected ? null : getPayStoreEstimate(order);
  const canReport = canReportIn(order.status);
  const earnings =
    order?.driverEarnings != null
      ? `${order.driverEarnings.toFixed(3)} ${t('common.currency')}`
      : '–';
  const collectionDate = order?.collectionStartTime ? formatDate(order.collectionStartTime) : '–';
  const startTime = order?.collectionStartTime ? formatTime(order.collectionStartTime) : '--:--';
  const endTime = order?.collectionEndTime ? formatTime(order.collectionEndTime) : '--:--';

  const customer =
    order?.customerId && typeof order.customerId === 'object' ? order.customerId : null;
  const customerName = customer
    ? [customer.firstName, customer.lastName].filter(Boolean).join(' ')
    : null;
  const customerPhone = customer?.phoneNumber ?? null;

  return (
    // 'height' on Android: under edge-to-edge (edgeToEdgeEnabled=true) the window
    // no longer resizes for the keyboard (AuthHeroLayout). The inner view is what
    // the footer is absolute to: 'padding' would leave an absolute child in place.
    <KeyboardAvoidingView
      style={styles.keyboardRoot}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerOffset}
    >
      <View
        ref={rootRef}
        style={styles.container}
        onLayout={handleRootLayout}
        testID='driver-active-root'
      >
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps='handled'
          showsVerticalScrollIndicator={false}
        >
          {/* ── Order header ── */}
          <View style={[styles.headerCard, stackHeader && styles.headerCardStacked]}>
            <View style={styles.orderNumberRow}>
              <Text variant='label.medium' transform='uppercase' style={styles.orderNumberLabel}>
                {t('driver.activeDelivery')}
              </Text>
              {/* Shrinks and ellipsises rather than pushing the row: an order
                number is a reference the driver rarely reads, while the status
                below it is what tells them where to go. */}
              <Text
                variant='number'
                style={styles.orderNumber}
                numberOfLines={1}
                ellipsizeMode='middle'
              >
                #{order?.orderNumber ?? orderId.slice(-6).toUpperCase()}
              </Text>
            </View>
            <View style={styles.statusPill}>
              <View style={styles.statusDot} />
              <Text variant='label.medium' style={styles.statusText} numberOfLines={2}>
                {hasCollected ? t('driver.deliveringToCustomer') : t('driver.collectFromStore')}
              </Text>
            </View>
          </View>

          {/* ── Live map - centred on wherever the driver is headed next ── */}
          {navTarget ? (
            <View style={styles.liveMapCard}>
              <MapView
                provider={PROVIDER_GOOGLE}
                style={styles.liveMap}
                initialRegion={{
                  ...navTarget,
                  latitudeDelta: 0.02,
                  longitudeDelta: 0.02,
                }}
                showsUserLocation={true}
                showsMyLocationButton={true}
                zoomEnabled={true}
                zoomControlEnabled={true}
              >
                {deliveryLatLng ? (
                  <Marker
                    coordinate={deliveryLatLng}
                    pinColor={colorTokens.base.info[500]}
                    title={t('driver.marker_customer')}
                    description={t('driver.deliveryLocation')}
                  />
                ) : null}
                {pickupLatLng ? (
                  <Marker
                    coordinate={pickupLatLng}
                    // Material orange 500 was the only raw colour left in the driver flow.
                    // secondary[700] #FFA000 is 8 RGB away - imperceptible - and its
                    // documented role, "warm secondary", is what this marker is: the
                    // secondary waypoint beside the customer pin. warning[500] was
                    // rejected; a collection point is not a warning state, and encoding
                    // that in a token is worse than the raw hex it replaces.
                    pinColor={colorTokens.base.secondary[700]}
                    title={t('driver.pickup')}
                    description={pickupCity ?? t('driver.establishment')}
                  />
                ) : null}
              </MapView>
              <TouchableOpacity
                style={styles.navButtonFloating}
                onPress={() => {
                  void openNavigation(navTarget);
                }}
                activeOpacity={0.85}
                accessibilityRole='button'
                accessibilityLabel={
                  hasCollected
                    ? t('driver.a11yNavigateToCustomer')
                    : t('driver.a11yNavigateToStore')
                }
                accessibilityHint={t('driver.a11yNavigateHint')}
              >
                <Text variant='button' style={styles.navButtonText}>
                  {hasCollected ? t('driver.navigateToCustomer') : t('driver.navigateToStore')}
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {/* ── Customer info ── */}
          {customerName || customerPhone ? (
            <SectionCard title={t('driver.customer')}>
              {customerName ? <InfoRow label={t('driver.name')} value={customerName} /> : null}
              {customerPhone ? <InfoRow label={t('driver.phone')} value={customerPhone} /> : null}
            </SectionCard>
          ) : null}

          {/* ── Pickup location ── */}
          {(storeName ?? pickupCity ?? pickupStreet) ? (
            <SectionCard title={t('driver.pickupLocation')}>
              {storeName ? <InfoRow label={t('driver.establishment')} value={storeName} /> : null}
              {pickupCity ? <InfoRow label={t('driver.city')} value={pickupCity} /> : null}
              {pickupStreet ? <InfoRow label={t('driver.street')} value={pickupStreet} /> : null}
              {order?.collectionStartTime ? (
                <>
                  <InfoRow label={t('driver.date')} value={collectionDate} />
                  <InfoRow label={t('driver.window')} value={`${startTime} → ${endTime}`} />
                </>
              ) : null}
              {payStoreEstimate !== null ? <PayStoreEstimate amount={payStoreEstimate} /> : null}
            </SectionCard>
          ) : null}

          {/* ── Items ── */}
          {order?.items && order.items.length > 0 ? (
            <SectionCard title={t('driver.itemsCount', { total: order.items.length })}>
              {order.items.map((item, idx) => (
                <View key={`${item.offerId}-${idx}`} style={styles.itemRow}>
                  <Text variant='body.small' style={styles.itemTitle} numberOfLines={1}>
                    {item.offerTitle}
                  </Text>
                  <Text variant='number' style={styles.itemMeta}>
                    x{item.quantity} · {item.totalPrice.toFixed(3)} {t('common.currency')}
                  </Text>
                </View>
              ))}
            </SectionCard>
          ) : null}

          {/* ── Money: frozen at pickup by the backend, displayed as-is ── */}
          {order?.driverInstruction ? (
            <DeliveryMoneyCard instruction={order.driverInstruction} paidOnline={paidOnline} />
          ) : null}

          {/* ── Earnings ── */}
          {order?.driverEarnings != null ? (
            <View style={styles.earningsCard}>
              <View style={styles.earningsRow}>
                <Text variant='label.large' weight='bold' style={styles.earningsPrimaryLabel}>
                  {t('driver.yourEarnings')}
                </Text>
                <Text variant='price' style={styles.earningsPrimaryAmount}>
                  {earnings}
                </Text>
              </View>
            </View>
          ) : null}

          {/* ── Report a problem: the order goes on ── */}
          {canReport ? (
            <Button
              variant='outline'
              size='lg'
              fullWidth
              onPress={openReportSheet}
              disabled={isBusy}
              accessibilityLabel={t('driver.reportProblem')}
              accessibilityHint={t('driver.a11yReportIssueHint')}
              testID='driver-report-action'
            >
              {t('driver.reportProblem')}
            </Button>
          ) : null}

          {/* Spacer for the sticky footer: its measured height once laid out */}
          <View style={{ height: Math.max(footerHeight, sizing.button.xl * 2 + sp.xl) }} />
        </ScrollView>

        {/* ── Sticky footer - one primary action per stage ── */}
        <View style={styles.footer} onLayout={handleFooterLayout}>
          {hasCollected && isLocked ? (
            <View
              style={styles.lockedNotice}
              testID='delivery-code-locked'
              accessibilityLiveRegion='polite'
            >
              <Icon name='lock-closed' family='Ionicons' size={20} color={ERROR} />
              <Text variant='body.medium' style={styles.lockedText}>
                {t('driver.deliveryLocked')}
              </Text>
            </View>
          ) : hasCollected ? (
            <>
              {/* The customer's code, then "Delivered" under it: no sheet. */}
              <DeliveryCodeField
                value={deliveryCode}
                onChangeCode={setDeliveryCode}
                errorKey={deliveryError}
                onClearError={clearDeliveryError}
                editable={!isBusy}
                showHint={!keyboardShown}
              />
              <TouchableOpacity
                style={[styles.deliverButton, !canDeliver && styles.buttonDisabled]}
                onPress={handleDeliver}
                disabled={!canDeliver}
                activeOpacity={0.85}
                accessibilityRole='button'
                accessibilityLabel={t('driver.a11yMarkDelivered')}
                accessibilityHint={t('driver.a11yMarkDeliveredHint')}
                accessibilityState={{ disabled: !canDeliver }}
              >
                {isDelivering ? (
                  <ActivityIndicator color={WHITE} />
                ) : (
                  <Text variant='button' style={styles.deliverText}>
                    {t('driver.markDelivered')}
                  </Text>
                )}
              </TouchableOpacity>
            </>
          ) : (
            <TouchableOpacity
              style={[styles.pickupButton, isBusy && styles.buttonDisabled]}
              onPress={handleConfirmPickup}
              disabled={isBusy}
              activeOpacity={0.85}
              accessibilityRole='button'
              accessibilityLabel={t('driver.a11yConfirmPickup')}
              accessibilityHint={t('driver.a11yConfirmPickupHint')}
              accessibilityState={{ disabled: isBusy }}
            >
              {isPickingUp ? (
                <ActivityIndicator color={WHITE} />
              ) : (
                <Text variant='button' style={styles.deliverText}>
                  {t('driver.confirmPickup')}
                </Text>
              )}
            </TouchableOpacity>
          )}

          {/* Folded away while typing: on a small phone at a large font the field
            and its button have to fit above the keyboard. */}
          {hasCollected && keyboardShown ? null : hasCollected ? (
            <TouchableOpacity
              style={[styles.unassignButton, isBusy && styles.buttonDisabled]}
              onPress={openProblemSheet}
              disabled={isBusy}
              activeOpacity={0.85}
              accessibilityRole='button'
              accessibilityLabel={t('driver.cantCompleteDelivery')}
              accessibilityHint={t('driver.a11yReportProblemHint')}
              accessibilityState={{ disabled: isBusy }}
              testID='driver-fail-action'
            >
              <Text variant='button' style={styles.unassignText}>
                {t('driver.cantCompleteDelivery')}
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.unassignButton, isBusy && styles.buttonDisabled]}
              onPress={handleUnassign}
              disabled={isBusy}
              activeOpacity={0.85}
              accessibilityRole='button'
              accessibilityLabel={t('driver.a11yUnassign')}
              accessibilityHint={t('driver.a11yUnassignHint')}
              accessibilityState={{ disabled: isBusy }}
            >
              {isUnassigning ? (
                <ActivityIndicator color={ERROR} />
              ) : (
                <Text variant='button' style={styles.unassignText}>
                  {t('driver.unassign')}
                </Text>
              )}
            </TouchableOpacity>
          )}
        </View>

        <ReportProblemSheet
          visible={problemSheetOpen}
          isSubmitting={isReporting}
          onClose={closeProblemSheet}
          onSubmit={handleReportProblem}
        />

        <DriverReportSheet
          visible={reportSheetOpen}
          orderId={orderId}
          onClose={closeReportSheet}
          onSent={handleReportSent}
        />
      </View>
    </KeyboardAvoidingView>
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

const FOOTER_SHADOW = Platform.select({
  ios: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
  },
  android: { elevation: 8 },
});

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    keyboardRoot: {
      flex: 1,
    },
    container: {
      flex: 1,
      backgroundColor: c.surfaceVariant,
    },

    // ── Center / loading ──
    centerContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: sp.lg,
      backgroundColor: c.surfaceVariant,
    },
    loadingText: {
      marginTop: sp.md,
      color: c.onSurfaceVariant,
    },

    // ── Scroll ──
    scroll: {
      flex: 1,
    },
    scrollContent: {
      padding: sp.md,
      gap: sp.sm,
    },

    // ── Header card ──
    headerCard: {
      backgroundColor: PRIMARY_CONTAINER,
      borderRadius: radius.lg,
      padding: sp.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: sp.xs,
      ...CARD_SHADOW,
    },
    orderNumberRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: sp.xs,
      // Yields space before the status badge does. The badge tells the driver
      // where to go; the order number is a reference they rarely read.
      flexShrink: 1,
    },
    /*
     * Reflow for large font scales. Column, so the badge gets its own line at
     * full card width instead of being squeezed off the right edge.
     * Device-verified at 2.0x on 2026-08-30.
     */
    headerCardStacked: {
      flexDirection: 'column',
      alignItems: 'flex-start',
      gap: sp.xs,
    },
    orderNumberLabel: {
      color: c.onSurfaceVariant,
      // Never gives up its width: this is the label that says what the screen is.
      flexShrink: 0,
    },
    orderNumber: {
      // Was 18, which let a long order number push the row past the card edge and
      // clip the status text underneath. The `number` role (14) and allowed to
      // shrink - the driver needs the status far more than the reference.
      color: c.primary,
      flexShrink: 1,
    },
    statusPill: {
      flexDirection: 'row',
      // Never shrinks: clipping this is the exact defect being fixed.
      flexShrink: 0,
      // flex-start, not center: with two lines of status text the dot should sit
      // beside the first line rather than float in the middle.
      alignItems: 'flex-start',
      alignSelf: 'flex-start',
      backgroundColor: SUCCESS_CONTAINER,
      borderRadius: radius.full,
      paddingHorizontal: sp.sm,
      paddingVertical: sp.xxs,
      gap: sp.xxs,
    },
    statusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: c.success,
    },
    statusText: {
      color: SUCCESS_ON,
    },

    // ── Section card ──
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      padding: sp.md,
      marginBottom: sp.xs,
      ...CARD_SHADOW,
    },
    cardTitle: {
      color: c.onSurfaceVariant,
      marginBottom: sp.sm,
    },
    placeholderText: {
      color: c.onSurfaceVariant,
      fontStyle: 'italic',
    },

    // ── Live map ──
    liveMapCard: {
      height: 280,
      borderRadius: radius.lg,
      overflow: 'hidden',
      marginBottom: sp.xs,
      ...CARD_SHADOW,
    },
    liveMap: {
      ...StyleSheet.absoluteFill,
    },
    navButtonFloating: {
      position: 'absolute',
      bottom: sp.sm,
      insetInlineStart: sp.sm,
      insetInlineEnd: sp.sm,
      backgroundColor: c.primary,
      borderRadius: radius.md,
      padding: sp.sm,
      alignItems: 'center',
    },
    navButtonText: {
      color: WHITE,
    },

    // ── Info row ──
    infoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      paddingVertical: sp.xxs,
      borderBottomWidth: 1,
      borderBottomColor: c.outlineVariant,
    },
    infoLabel: {
      color: c.onSurfaceVariant,
      flex: 1,
    },
    infoValue: {
      color: c.onSurface,
      flex: 2,
      textAlign: textAlignEnd(),
    },

    // ── Item row ──
    itemRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: sp.xxs,
      borderBottomWidth: 1,
      borderBottomColor: c.outlineVariant,
    },
    itemTitle: {
      color: c.onSurface,
      flex: 1,
      marginEnd: sp.sm,
    },
    itemMeta: {
      color: c.onSurfaceVariant,
    },

    // ── Earnings card ──
    earningsCard: {
      backgroundColor: SUCCESS_CONTAINER,
      borderRadius: radius.lg,
      padding: sp.md,
      marginBottom: sp.xs,
      ...CARD_SHADOW,
    },
    earningsRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    earningsPrimaryLabel: {
      color: c.success,
    },
    earningsPrimaryAmount: {
      color: c.success,
    },

    // ── Sticky footer ──
    footer: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      padding: sp.md,
      paddingBottom: sp.lg,
      gap: sp.sm,
      backgroundColor: c.surface,
      borderTopWidth: 1,
      borderTopColor: c.outlineVariant,
      ...FOOTER_SHADOW,
    },

    // ── Locked notice, in place of the code field ──
    lockedNotice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp.sm,
      padding: sp.md,
      borderRadius: radius.lg,
      backgroundColor: ERROR_CONTAINER,
    },
    lockedText: {
      flex: 1,
      color: ERROR,
    },

    // ── Deliver button ──
    deliverButton: {
      backgroundColor: c.success,
      borderRadius: radius.lg,
      height: sizing.button.xl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // Pickup is a progress step, not a completion — primary blue, not success green,
    // so "Mark as Delivered" stays the only green (terminal) action in the flow.
    pickupButton: {
      backgroundColor: c.primary,
      borderRadius: radius.lg,
      height: sizing.button.xl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    deliverText: {
      color: WHITE,
    },
    backToListButton: {
      marginTop: sp.lg,
      backgroundColor: c.primary,
      borderRadius: radius.lg,
      paddingHorizontal: sp.xl,
      paddingVertical: sp.sm,
    },
    backToListText: {
      color: WHITE,
    },

    // ── Unassign button ──
    unassignButton: {
      borderRadius: radius.lg,
      height: sizing.button.lg,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.5,
      borderColor: ERROR,
      backgroundColor: ERROR_CONTAINER,
    },
    unassignText: {
      color: ERROR,
    },

    // ── Shared state ──
    buttonDisabled: {
      opacity: 0.55,
    },
  }),
);
