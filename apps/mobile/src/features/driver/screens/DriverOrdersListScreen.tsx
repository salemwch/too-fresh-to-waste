import { FlashList } from '@shopify/flash-list';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppState,
  Linking,
  Platform,
  RefreshControl,
  StyleSheet,
  Switch,
  TouchableOpacity,
  View,
} from 'react-native';

import Geolocation from '@react-native-community/geolocation';
import { openSettings } from 'react-native-permissions';

import { Text, BusyIndicator } from '@/design-system/components/atoms';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { NotificationAccessCard } from '@/features/notifications/components/NotificationAccessCard';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { isLocationEnabled } from '@/native/LastKnownLocation';
import {
  checkLocationAccess,
  recheckedNext,
  requestLocationAccess,
  requestPreciseAccess,
  type LocationAccess,
} from '@/services/location/locationPermission';
import { mirrorGlyph } from '@/utils/rtl';
import type { DriverOrdersListNavigationProp } from '@/navigation/types';

import {
  useActiveOrder,
  useAvailableOrders,
  useDriverProfile,
  useSetOnlineStatus,
} from '../hooks/useDriverOrders';
import { DriverLoadingSkeleton } from '../components/DriverLoadingSkeleton';
import { PayStoreEstimate, payStoreEstimateText } from '../components/PayStoreEstimate';
import { useLocationHeartbeat } from '../hooks/useLocationHeartbeat';
import type { DriverAvailableOrder } from '../services/driver.service';
import { getDriverStoreName, getPayStoreEstimate } from '../utils/storeInfo';

import { useTheme } from '@/design-system/providers';

import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WARNING = colorTokens.base.warning[500];

const { base: sp, radius } = spacingTokens;

/** Android's own page for location on the whole phone (the app's page cannot turn it on). */
const LOCATION_SOURCE_SETTINGS = 'android.settings.LOCATION_SOURCE_SETTINGS';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * `restricted`: no prompt and no settings page of this app can change it (iOS
 * parental controls or a managed device; Android never answers it).
 */
type PermState = 'checking' | 'requesting' | 'granted' | 'denied' | 'blocked' | 'restricted';

/**
 * Approximate is granted here: the pool is matched by distance in kilometres,
 * and the heartbeat only says which drivers are near a store. Precise is an
 * upgrade the driver asks for, never a gate.
 */
function permStateOf(access: LocationAccess): PermState {
  if (access.grant !== 'none') return 'granted';
  if (access.next === 'ask') return 'denied';
  return access.next === 'settings' ? 'blocked' : 'restricted';
}

/** Opens the phone's location page, or the app's settings where that fails. */
function openLocationSettings(): void {
  if (Platform.OS === 'android') {
    void Linking.sendIntent(LOCATION_SOURCE_SETTINGS).catch(() => Linking.openSettings());
    return;
  }
  void openSettings().catch(() => Linking.openSettings());
}

interface Coords {
  lat: number;
  lng: number;
}

interface Props {
  navigation: DriverOrdersListNavigationProp;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '--:--';
  }
}

// ---------------------------------------------------------------------------
// Order Card
// ---------------------------------------------------------------------------

interface OrderCardProps {
  item: DriverAvailableOrder;
  onPress: (item: DriverAvailableOrder) => void;
}

const OrderCard: React.FC<OrderCardProps> = ({ item, onPress }) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const city = item.establishmentAddress?.city ?? t('driver.unknownLocation');
  const street = item.establishmentAddress?.street;
  const storeName = getDriverStoreName(item);
  const payStoreEstimate = getPayStoreEstimate(item);
  const start = formatTime(item.collectionStartTime);
  const end = formatTime(item.collectionEndTime);
  const earnings = item.driverEarnings != null ? item.driverEarnings.toFixed(3) : null;
  // The card speaks as one button: the store and the estimate join its label.
  const cardLabel = t('driver.a11yOrderCard', {
    city,
    start,
    end,
    earningsSuffix:
      earnings != null
        ? t('driver.a11yOrderCardEarnings', {
            amount: earnings,
            currency: t('common.currency'),
          })
        : '',
  });
  const a11yLabel = [
    storeName,
    cardLabel,
    payStoreEstimate !== null ? payStoreEstimateText(t, payStoreEstimate) : null,
  ]
    .filter(Boolean)
    .join('. ');

  return (
    <TouchableOpacity
      style={styles.card}
      onPress={() => onPress(item)}
      activeOpacity={0.75}
      accessibilityRole='button'
      accessibilityLabel={a11yLabel}
      accessibilityHint={t('driver.a11yOrderCardHint')}
    >
      <View style={styles.cardRow}>
        <Text variant='cardTitle' style={styles.cityText} numberOfLines={1}>
          {city}
        </Text>
        {item.orderNumber ? (
          <Text variant='number' style={styles.orderNumberText}>
            #{item.orderNumber}
          </Text>
        ) : null}
      </View>
      {storeName ? (
        <Text variant='body.medium' weight='semibold' style={styles.storeText} numberOfLines={1}>
          {storeName}
        </Text>
      ) : null}
      {street ? (
        <Text variant='body.small' style={styles.streetText} numberOfLines={1}>
          {street}
        </Text>
      ) : null}
      <View style={styles.divider} />
      <View style={styles.cardRow}>
        <Text variant='label.medium' transform='uppercase' style={styles.windowLabel}>
          {t('driver.collectBetween')}
        </Text>
        <Text variant='number' style={styles.windowTime}>
          {start} → {end}
        </Text>
      </View>
      {earnings != null ? (
        <View style={styles.earningsRow}>
          <Text variant='label.medium' style={styles.earningsLabel}>
            {t('driver.yourEarnings')}
          </Text>
          <Text variant='price' style={styles.earningsAmount}>
            {earnings} {t('common.currency')}
          </Text>
        </View>
      ) : null}
      {payStoreEstimate !== null ? (
        <View style={styles.estimateRow}>
          <PayStoreEstimate amount={payStoreEstimate} />
        </View>
      ) : null}
    </TouchableOpacity>
  );
};

// ---------------------------------------------------------------------------
// Active delivery banner — the app-restart recovery path
// ---------------------------------------------------------------------------

interface ActiveOrderBannerProps {
  order: DriverAvailableOrder;
  onResume: () => void;
}

const ActiveOrderBanner: React.FC<ActiveOrderBannerProps> = ({ order, onResume }) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const collected = order.status === 'out_for_delivery';

  return (
    <TouchableOpacity
      style={styles.activeBanner}
      onPress={onResume}
      activeOpacity={0.85}
      accessibilityRole='button'
      accessibilityLabel={t('driver.a11yResume')}
      accessibilityHint={t('driver.a11yResumeHint')}
    >
      <View style={styles.activeBannerBody}>
        <Text variant='cardTitle' style={styles.activeBannerTitle}>
          {t('driver.deliveryInProgress')}
        </Text>
        <Text variant='body.small' style={styles.activeBannerSubtitle}>
          {collected ? t('driver.bannerCollected') : t('driver.bannerHeadToStore')}
        </Text>
      </View>
      {/* Chevron kept out of the translation string and mirrored explicitly —
          RN flips layout under RTL but not directional glyphs. */}
      <Text variant='button' style={styles.activeBannerAction}>
        {t('driver.resume')} {mirrorGlyph('›')}
      </Text>
    </TouchableOpacity>
  );
};

// ---------------------------------------------------------------------------
// Permission screen
// ---------------------------------------------------------------------------

interface PermissionViewProps {
  state: 'denied' | 'blocked' | 'restricted';
  onRetry: () => void;
}

const PermissionView: React.FC<PermissionViewProps> = ({ state, onRetry }) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const isBlocked = state === 'blocked';
  if (state === 'restricted') {
    // No button: neither a prompt nor this app's settings page can change it.
    return (
      <View style={styles.centerContainer} testID='driver-location-restricted'>
        <Text variant='display.medium' style={styles.errorIcon}>
          📍
        </Text>
        <Text variant='cardTitle' style={styles.loadingTitle}>
          {t('driver.locationRequired')}
        </Text>
        <Text variant='body.small' style={styles.loadingSubtitle}>
          {t('driver.locationRestrictedBody')}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.centerContainer}>
      <Text variant='display.medium' style={styles.errorIcon}>
        📍
      </Text>
      <Text variant='cardTitle' style={styles.loadingTitle}>
        {t('driver.locationRequired')}
      </Text>
      <Text variant='body.small' style={styles.loadingSubtitle}>
        {isBlocked ? t('driver.locationBlockedBody') : t('driver.locationNeededBody')}
      </Text>
      <TouchableOpacity
        style={styles.permissionButton}
        onPress={
          isBlocked
            ? () => {
                void openSettings().catch(() => Linking.openSettings());
              }
            : onRetry
        }
        activeOpacity={0.8}
        accessibilityRole='button'
        accessibilityLabel={isBlocked ? t('driver.openSettings') : t('driver.a11yGrantLocation')}
        accessibilityHint={
          isBlocked ? t('driver.a11yOpenSettingsHint') : t('driver.a11yGrantLocationHint')
        }
      >
        <Text variant='button' color='white'>
          {isBlocked ? t('driver.openSettings') : t('driver.grantLocationAccess')}
        </Text>
      </TouchableOpacity>
    </View>
  );
};

// ---------------------------------------------------------------------------
// Location notice - approximate, or location off for the whole phone
// ---------------------------------------------------------------------------

interface LocationNoticeProps {
  message: string;
  action: { label: string; hint: string; onPress: () => void } | null;
}

const LocationNotice: React.FC<LocationNoticeProps> = ({ message, action }) => {
  const styles = useStyles();
  return (
    <View style={styles.locationNotice} testID='driver-location-notice'>
      <Text variant='body.small' style={styles.locationNoticeText}>
        {message}
      </Text>
      {action != null && (
        <TouchableOpacity
          testID='driver-location-notice-action'
          onPress={action.onPress}
          activeOpacity={0.75}
          accessibilityRole='button'
          accessibilityHint={action.hint}
          hitSlop={sp.md}
        >
          <Text variant='label.medium' weight='semibold' style={styles.locationNoticeAction}>
            {action.label}
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );
};

// ---------------------------------------------------------------------------
// Empty States
// ---------------------------------------------------------------------------

const EmptyState: React.FC = () => {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.emptyContainer}>
      <Text variant='display.large' style={styles.emptyIcon}>
        📦
      </Text>
      <Text variant='sectionTitle' style={styles.emptyTitle}>
        {t('driver.noOrdersNearby')}
      </Text>
      <Text variant='body.medium' style={styles.emptySubtitle}>
        {t('driver.noOrdersNearbyBody', { newline: '\n' })}
      </Text>
    </View>
  );
};

const OfflineState: React.FC = () => {
  const styles = useStyles();
  const { t } = useTranslation();
  return (
    <View style={styles.emptyContainer}>
      <Text variant='display.large' style={styles.emptyIcon}>
        🌙
      </Text>
      <Text variant='sectionTitle' style={styles.emptyTitle}>
        {t('driver.youreOffline')}
      </Text>
      <Text variant='body.medium' style={styles.emptySubtitle}>
        {t('driver.offlineBody')}
      </Text>
    </View>
  );
};

// ---------------------------------------------------------------------------
// Main Screen
// ---------------------------------------------------------------------------

export default function DriverOrdersListScreen({ navigation }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [permState, setPermState] = useState<PermState>('checking');
  /** Set only while the grant is approximate: what can still raise it. */
  const [approximateNext, setApproximateNext] = useState<LocationAccess['next'] | null>(null);
  /** Android: location is off for the whole phone (iOS cannot tell; it reads as blocked). */
  const [servicesOff, setServicesOff] = useState(false);
  const [coords, setCoords] = useState<Coords | null>(null);
  const [gpsError, setGpsError] = useState(false);
  const watchIdRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  /** The last access read, for the Android re-check rule (`recheckedNext`). */
  const accessRef = useRef<LocationAccess | null>(null);
  /**
   * Prompts open (a count: the first prompt and an upgrade can overlap). The
   * app leaves the foreground for each, and its answer wins over a re-read.
   */
  const promptsOpenRef = useRef(0);

  // ── Permission handling ──────────────────────────────────────────────────

  const stopWatcher = useCallback(() => {
    if (watchIdRef.current === null) return;
    Geolocation.clearWatch(watchIdRef.current);
    watchIdRef.current = null;
  }, []);

  const startWatcher = useCallback(() => {
    if (watchIdRef.current !== null) return; // already watching
    setGpsError(false);
    watchIdRef.current = Geolocation.watchPosition(
      pos => {
        setGpsError(false);
        setServicesOff(false);
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {
        setGpsError(true);
        // No fix: location off for the phone is not a weak signal, and only
        // the phone's location page can fix it. Started while it was off, the
        // library registered nothing natively (its settings check failed), so
        // the id is dropped and the watch starts again once location is on.
        void isLocationEnabled().then(enabled => {
          if (!mountedRef.current) return;
          setServicesOff(enabled === false);
          if (enabled === false) stopWatcher();
        });
      },
      { enableHighAccuracy: true, distanceFilter: 100, interval: 10_000, fastestInterval: 5_000 },
    );
  }, [stopWatcher]);

  /** `locationOn` false: granted, but no watch can run until location is on. */
  const applyAccess = useCallback(
    (access: LocationAccess, locationOn = true) => {
      if (!mountedRef.current) return;
      accessRef.current = access;
      const next = permStateOf(access);
      setPermState(next);
      setApproximateNext(access.grant === 'approximate' ? access.next : null);
      if (next === 'granted' && locationOn) {
        startWatcher();
      } else if (next === 'granted') {
        stopWatcher();
      } else {
        // Revoked meanwhile (iOS keeps the process): no position is kept or sent.
        stopWatcher();
        setCoords(null);
      }
    },
    [startWatcher, stopWatcher],
  );

  // FINE and COARSE together on Android, so "Approximate" is a real answer.
  const requestPermission = useCallback(async () => {
    setPermState('requesting');
    promptsOpenRef.current += 1;
    try {
      const access = await requestLocationAccess();
      applyAccess(access);
    } catch {
      // A prompt that failed grants nothing; the retry stays.
      if (mountedRef.current) setPermState('denied');
    } finally {
      promptsOpenRef.current -= 1;
    }
  }, [applyAccess]);

  // Approximate to precise, only on the driver's tap. Android: the system
  // upgrade dialog. iOS has no prompt here: the temporary full-accuracy prompt
  // carries checkout's purpose sentence, so Precise Location is in the settings.
  const upgradeToPrecise = useCallback(async () => {
    // A second tap while the dialog is up asks nothing more.
    if (promptsOpenRef.current > 0) return;
    promptsOpenRef.current += 1;
    try {
      const access = await requestPreciseAccess();
      applyAccess(access);
    } catch {
      // Stays approximate: a failed upgrade never reads as precise.
    } finally {
      promptsOpenRef.current -= 1;
    }
  }, [applyAccess]);

  // On mount: check first, prompt only when nothing was ever granted. Never
  // over an approximate grant: that is the driver's answer.
  useEffect(() => {
    mountedRef.current = true;
    const init = async () => {
      try {
        const current = await checkLocationAccess();
        if (!mountedRef.current) return;
        if (current.grant === 'none' && current.next === 'ask') {
          await requestPermission();
        } else {
          applyAccess(current);
        }
      } catch {
        // Unread is not granted: the retry asks again.
        if (mountedRef.current) setPermState('denied');
      }
    };

    void init();
    return () => {
      mountedRef.current = false;
      stopWatcher();
    };
    // Mount only: the callbacks are stable, and a re-run would prompt again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Back from the settings (or anywhere): read again, so a grant, a refusal or
  // location turned on there shows without restarting the app. Location first:
  // a grant read with location still off would start a watch that cannot run.
  const recheck = useCallback(() => {
    if (promptsOpenRef.current > 0) return;
    void (async () => {
      const enabled = await isLocationEnabled();
      if (!mountedRef.current) return;
      setServicesOff(enabled === false);
      try {
        const checked = await checkLocationAccess();
        const known = accessRef.current;
        applyAccess(
          known === null ? checked : { ...checked, next: recheckedNext(known.next, checked.next) },
          enabled !== false,
        );
      } catch {
        // Keeps what it had: an unread permission changes nothing.
      }
    })();
  }, [applyAccess]);

  useEffect(() => {
    let previous = AppState.currentState;
    const sub = AppState.addEventListener('change', nextState => {
      const returning = previous !== 'active' && nextState === 'active';
      previous = nextState;
      if (returning) recheck();
    });
    return () => sub.remove();
  }, [recheck]);

  // Android: location turned on from the notification shade pauses nothing,
  // so 'change' never fires; the window regaining focus does.
  useEffect(() => {
    if (!servicesOff || Platform.OS !== 'android') return undefined;
    const sub = AppState.addEventListener('focus', recheck);
    return () => sub.remove();
  }, [servicesOff, recheck]);

  const preciseAction = useMemo(() => {
    if (approximateNext === null || approximateNext === 'none') return null;
    if (Platform.OS === 'android' && approximateNext === 'ask') {
      return {
        label: t('driver.usePreciseLocation'),
        hint: t('driver.a11yUsePreciseLocationHint'),
        onPress: () => {
          void upgradeToPrecise();
        },
      };
    }
    return {
      label: t('driver.openSettings'),
      hint: t('driver.a11yOpenSettingsHint'),
      onPress: () => {
        void openSettings().catch(() => Linking.openSettings());
      },
    };
  }, [approximateNext, t, upgradeToPrecise]);

  const turnOnAction = useMemo(
    () =>
      Platform.OS === 'android'
        ? {
            label: t('driver.turnOnLocation'),
            hint: t('driver.a11yTurnOnLocationHint'),
            onPress: openLocationSettings,
          }
        : null,
    [t],
  );

  // ── Server state ─────────────────────────────────────────────────────────

  const {
    data: profile,
    isLoading: profileLoading,
    isError: profileError,
    refetch: refetchProfile,
  } = useDriverProfile();
  const { mutate: setOnline, isPending: isTogglingStatus } = useSetOnlineStatus();
  const isOnline = profile?.isOnline ?? false;

  // Report position only while online — an offline driver never leaks location.
  useLocationHeartbeat(isOnline && permState === 'granted');

  // Recovers an in-flight delivery after an app restart. Accepted orders are
  // excluded from the available pool, so this is the only way back to them.
  const { data: activeOrder } = useActiveOrder(permState === 'granted');

  const hasCoords = coords !== null;
  const {
    data: orders = [],
    isLoading: ordersLoading,
    isError: ordersError,
    refetch,
  } = useAvailableOrders(coords?.lat ?? 0, coords?.lng ?? 0, hasCoords && isOnline && !activeOrder);
  const pull = usePullToRefresh(refetch);

  // ── Handlers ─────────────────────────────────────────────────────────────

  const handleOrderPress = useCallback(
    (item: DriverAvailableOrder) => {
      navigation.navigate('DriverOrderDetail', { orderId: item._id });
    },
    [navigation],
  );

  const handleResumeActive = useCallback(() => {
    if (!activeOrder) return;
    navigation.navigate('DriverActiveOrder', { orderId: activeOrder._id, order: activeOrder });
  }, [activeOrder, navigation]);

  const renderItem = useCallback(
    ({ item }: { item: DriverAvailableOrder }) => (
      <OrderCard item={item} onPress={handleOrderPress} />
    ),
    [handleOrderPress],
  );

  const keyExtractor = useCallback((item: DriverAvailableOrder) => item._id, []);

  // ── Render gates ─────────────────────────────────────────────────────────

  if (permState === 'checking' || permState === 'requesting') {
    return (
      <View style={styles.centerContainer}>
        <BusyIndicator busy testID='driver-permission-busy' />
        <Text variant='cardTitle' style={styles.loadingTitle}>
          {permState === 'checking' ? t('driver.startingUp') : t('driver.requestingLocation')}
        </Text>
      </View>
    );
  }

  if (permState === 'denied' || permState === 'blocked' || permState === 'restricted') {
    return (
      <PermissionView
        state={permState}
        onRetry={() => {
          void requestPermission();
        }}
      />
    );
  }

  if (profileLoading) {
    return (
      <DriverLoadingSkeleton label={t('driver.loadingProfile')} testID='driver-profile-loading' />
    );
  }

  // Without this the driver is stranded on the loading spinner forever: the rest
  // of the screen is gated on the profile, so a failed fetch has no way out.
  if (profileError || !profile) {
    return (
      <View style={styles.centerContainer}>
        <Text variant='display.medium' style={styles.errorIcon}>
          📡
        </Text>
        <Text variant='cardTitle' style={styles.loadingTitle}>
          {t('driver.cantReachServer')}
        </Text>
        <Text variant='body.small' style={styles.loadingSubtitle}>
          {t('driver.serverErrorBody')}
        </Text>
        <TouchableOpacity
          style={styles.permissionButton}
          onPress={() => {
            void refetchProfile();
          }}
          activeOpacity={0.8}
          accessibilityRole='button'
          accessibilityLabel={t('driver.a11yRetryProfile')}
          accessibilityHint={t('driver.a11yRetryProfileHint')}
        >
          <Text variant='button' color='white'>
            {t('common.tryAgain')}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  // The status bar stays mounted in every state below so the driver can always
  // go online/offline and reach their earnings.
  // Location off with a list on screen says so above it; with no fix yet, the
  // waiting state below says it instead.
  const notice =
    servicesOff && hasCoords
      ? { message: t('driver.locationServicesOff'), action: turnOnAction }
      : approximateNext !== null
        ? { message: t('driver.approximateLocation'), action: preciseAction }
        : null;

  const statusBar = (
    <>
      <View style={styles.statusBar}>
        <View
          style={[styles.statusDot, isOnline ? styles.statusDotOnline : styles.statusDotOffline]}
        />
        <Text variant='label.large' weight='bold' style={styles.statusText}>
          {isOnline ? t('driver.online') : t('driver.offline')}
        </Text>

        <Switch
          value={isOnline}
          onValueChange={next => setOnline(next)}
          disabled={isTogglingStatus}
          trackColor={{ false: colors.outlineVariant, true: colorTokens.base.success[300] }}
          thumbColor={isOnline ? colors.success : colors.surface}
          accessibilityLabel={isOnline ? t('driver.a11yGoOffline') : t('driver.a11yGoOnline')}
          accessibilityHint={
            isOnline ? t('driver.a11yGoOfflineHint') : t('driver.a11yGoOnlineHint')
          }
        />

        <TouchableOpacity
          style={styles.earningsButton}
          onPress={() => navigation.navigate('DriverEarnings')}
          activeOpacity={0.75}
          accessibilityRole='button'
          accessibilityLabel={t('driver.a11yViewEarnings')}
          accessibilityHint={t('driver.a11yViewEarningsHint')}
        >
          <Text variant='label.medium' weight='semibold' style={styles.earningsButtonText}>
            {t('driver.earnings')}
          </Text>
        </TouchableOpacity>
      </View>
      {notice !== null && <LocationNotice message={notice.message} action={notice.action} />}
      {/* New-delivery pushes need the permission: asked only from this card's tap, until allowed. */}
      <NotificationAccessCard
        testID='driver-notification-access'
        title={t('notificationAccess.driver.title')}
        body={t('notificationAccess.driver.body')}
        style={styles.notificationAccess}
      />
    </>
  );

  // An active delivery takes over the screen: the driver may only carry one
  // order, so showing the pool underneath would offer orders they cannot accept.
  if (activeOrder) {
    return (
      <View style={styles.container}>
        {statusBar}
        <View style={styles.activeOnlyContainer}>
          <ActiveOrderBanner order={activeOrder} onResume={handleResumeActive} />
          <Text variant='body.small' style={styles.activeHint}>
            {t('driver.finishDeliveryFirst')}
          </Text>
        </View>
      </View>
    );
  }

  if (!isOnline) {
    return (
      <View style={styles.container}>
        {statusBar}
        <OfflineState />
      </View>
    );
  }

  // Waiting for first GPS fix
  if (!hasCoords) {
    return (
      <View style={styles.container}>
        {statusBar}
        <View style={styles.centerContainer}>
          {servicesOff ? (
            <>
              <Text variant='display.medium' style={styles.errorIcon}>
                📍
              </Text>
              <Text variant='cardTitle' style={styles.loadingTitle}>
                {t('driver.locationOffTitle')}
              </Text>
              <Text variant='body.small' style={styles.loadingSubtitle}>
                {t('driver.locationServicesOff')}
              </Text>
              {turnOnAction !== null && (
                <TouchableOpacity
                  testID='driver-turn-on-location'
                  style={styles.permissionButton}
                  onPress={turnOnAction.onPress}
                  activeOpacity={0.8}
                  accessibilityRole='button'
                  accessibilityHint={turnOnAction.hint}
                >
                  <Text variant='button' color='white'>
                    {turnOnAction.label}
                  </Text>
                </TouchableOpacity>
              )}
            </>
          ) : gpsError ? (
            <>
              <Text variant='display.medium' style={styles.errorIcon}>
                📡
              </Text>
              <Text variant='cardTitle' style={styles.loadingTitle}>
                {t('driver.gpsWeak')}
              </Text>
              <Text variant='body.small' style={styles.loadingSubtitle}>
                {t('driver.gpsWeakHint')}
              </Text>
            </>
          ) : (
            <>
              <BusyIndicator busy testID='driver-locating-busy' />
              <Text variant='cardTitle' style={styles.loadingTitle}>
                {t('driver.locatingYou')}
              </Text>
              <Text variant='body.small' style={styles.loadingSubtitle}>
                {t('driver.acquiringGps')}
              </Text>
            </>
          )}
        </View>
      </View>
    );
  }

  if (ordersLoading) {
    return (
      <View style={styles.container}>
        {statusBar}
        <DriverLoadingSkeleton label={t('driver.searchingOrders')} testID='driver-orders-loading' />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {statusBar}

      <View style={styles.headerBar}>
        <View style={[styles.liveIndicator, ordersError && styles.liveIndicatorError]} />
        <Text
          variant='label.medium'
          weight='semibold'
          transform='uppercase'
          style={styles.headerText}
        >
          {ordersError ? t('driver.noOrdersAvailable') : t('driver.liveOrdersNearYou')}
        </Text>
        {!ordersError && (
          <Text variant='number' style={styles.countBadge}>
            {orders.length}
          </Text>
        )}
      </View>

      <FlashList
        data={orders}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={<EmptyState />}
        showsVerticalScrollIndicator={false}
        estimatedItemSize={140}
        refreshControl={
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
      />
    </View>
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
    loadingSubtitle: {
      marginTop: sp.xs,
      color: c.onSurfaceVariant,
      textAlign: 'center',
    },
    errorIcon: { marginBottom: sp.sm },
    permissionButton: {
      marginTop: sp.lg,
      backgroundColor: c.primary,
      paddingHorizontal: sp.xl,
      paddingVertical: sp.sm,
      borderRadius: radius.lg,
    },

    // ── Status bar (online toggle + earnings) ──
    statusBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: sp.md,
      paddingVertical: sp.sm,
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.outlineVariant,
      gap: sp.xs,
    },
    statusDot: { width: 10, height: 10, borderRadius: 5 },
    statusDotOnline: { backgroundColor: c.success },
    statusDotOffline: { backgroundColor: c.onSurfaceVariant },
    statusText: { flex: 1, color: c.onSurface },
    earningsButton: {
      marginStart: sp.sm,
      paddingHorizontal: sp.sm,
      paddingVertical: sp.xxs,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.primary,
    },
    earningsButtonText: { color: c.primary },

    // ── Notification access card (DESIGN.md §19-E47) ──
    notificationAccess: {
      marginHorizontal: sp.md,
      marginTop: sp.sm,
    },

    // ── Location notice ──
    locationNotice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp.sm,
      paddingHorizontal: sp.md,
      paddingVertical: sp.sm,
      backgroundColor: colorTokens.base.warning[50],
      borderBottomWidth: 1,
      borderColor: WARNING,
    },
    locationNoticeText: { flex: 1, color: c.onSurface },
    locationNoticeAction: { color: c.primary },

    // ── Active delivery banner ──

    activeOnlyContainer: { flex: 1, padding: sp.md },
    activeBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colorTokens.base.warning[50],
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: WARNING,
      padding: sp.md,
      ...CARD_SHADOW,
    },
    activeBannerBody: { flex: 1 },
    activeBannerTitle: { color: c.onSurface, marginBottom: sp.xxs },
    activeBannerSubtitle: { color: c.onSurfaceVariant },
    activeBannerAction: {
      color: c.primary,
      marginStart: sp.sm,
    },
    activeHint: {
      marginTop: sp.md,
      color: c.onSurfaceVariant,
      textAlign: 'center',
    },

    headerBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: sp.md,
      paddingVertical: sp.sm,
      backgroundColor: c.surface,
      borderBottomWidth: 1,
      borderBottomColor: c.outlineVariant,
      gap: sp.xs,
    },
    liveIndicator: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.success },
    liveIndicatorError: { backgroundColor: c.onSurfaceVariant },
    headerText: { flex: 1, color: c.onSurfaceVariant },
    countBadge: { color: c.primary },
    listContent: { padding: sp.md, gap: sp.sm, paddingBottom: sp['2xl'] },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      padding: sp.md,
      marginBottom: sp.sm,
      ...CARD_SHADOW,
    },
    cardRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: sp.xxs,
    },
    cityText: { color: c.primary, flex: 1 },
    orderNumberText: { color: c.onSurfaceVariant, marginStart: sp.xs },
    storeText: { color: c.onSurface, marginBottom: sp.xxs },
    streetText: { color: c.onSurfaceVariant, marginBottom: sp.xs },
    estimateRow: { marginTop: sp.xs },
    divider: { height: 1, backgroundColor: c.outlineVariant, marginVertical: sp.sm },
    windowLabel: { color: c.onSurfaceVariant },
    windowTime: { color: c.onSurface },
    earningsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: sp.sm,
      backgroundColor: colorTokens.base.success[50],
      borderRadius: radius.md,
      paddingHorizontal: sp.sm,
      paddingVertical: sp.xs,
    },
    earningsLabel: { color: colorTokens.base.success[600] },
    earningsAmount: { color: c.success },
    emptyContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: sp.xl,
      paddingBottom: sp['4xl'],
    },
    emptyIcon: { marginBottom: sp.md },
    emptyTitle: {
      color: c.onSurface,
      marginBottom: sp.xs,
      textAlign: 'center',
    },
    emptySubtitle: { color: c.onSurfaceVariant, textAlign: 'center' },
  }),
);
