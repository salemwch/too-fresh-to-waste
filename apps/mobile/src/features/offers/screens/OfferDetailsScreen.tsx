import { formatOfferPrice, offerVisual } from '@foodwaste/shared';
import IoniconsIcon from '@react-native-vector-icons/ionicons';
import { StackActions } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, Pressable, Linking, Alert, Animated } from 'react-native';
import FastImage from 'react-native-fast-image';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text, Button } from '@/design-system/components/atoms';
import { mirrorIconName } from '@/design-system/components/atoms/Icon/rtlMirror';
import { OfferCover } from '@/design-system/components/molecules/OfferCover';
import {
  StatusBarProtection,
  iconStyleForGround,
  useStatusBarProtection,
} from '@/design-system/components/atoms/StatusBarProtection';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { FollowShopButton } from '@/features/favorites/components/FollowShopButton';
import { useFavoriteToggle } from '@/features/favorites/hooks';
import { establishmentTypeLabelKey } from '@/features/search/utils/establishmentTypeLabel';
import { useAppSelector } from '@/hooks/redux';
import { useTunisToday } from '@/hooks/useTunisToday';
import { isAppRTL } from '@/i18n/direction';
import { analytics } from '@/utils/analytics';
import { Logger } from '@/utils/logger';
import { pickupDateLabel, pickupDay } from '@/utils/pickupDay';
import { runWhenIdle } from '@/utils/runWhenIdle';

import {
  styles,
  DISABLED_ICON,
  ON_PRIMARY,
  PRIMARY,
  SHEET_TOP,
  STAR,
  SURFACE,
  TEXT_MUTED,
  TEXT_STRONG,
} from './OfferDetailsScreen.styles';

import { OfferAlertsRow } from '../components/OfferAlertsRow';
import { ReviewSummarySection } from '../components/ReviewSummarySection';
import { SkeletonOfferDetails } from '../components/SkeletonOfferDetails';
import { WentFastNotice } from '../components/WentFastNotice';
import { useOffer } from '../hooks/useOffers';
import { isOfferGone } from '../utils/offerLoadError';
import { distanceKm, isSoldOutByStock, reserveState, savePercent } from '../utils/offerDetails';
import { offerTypeKey } from '../utils/offerTypeLabel';

import type { MainStackParamList } from '@/navigation/types';
import type { RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

type OfferDetailsScreenNavigationProp = NativeStackNavigationProp<
  MainStackParamList,
  'OfferDetails'
>;
type OfferDetailsScreenRouteProp = RouteProp<MainStackParamList, 'OfferDetails'>;

interface OfferDetailsScreenProps {
  navigation: OfferDetailsScreenNavigationProp;
  route: OfferDetailsScreenRouteProp;
}

// Black at 35% fading out: enough for the status bar and the round buttons.
const HERO_SCRIM = ['rgba(0,0,0,0.35)', 'rgba(0,0,0,0)'];

/** No hero photo has failed yet (frozen: no new array per render). */
const NO_FAILED_URLS: readonly string[] = Object.freeze([]);

/*
 * Status-bar icons (§19-E48): light over the photo and its dark scrim, dark once
 * the white sheet is under the bar. The screen is light-only (§19-E43), so the
 * sheet side is the light ground whatever the theme.
 */
const STATUS_BAR_ICONS = { hero: 'light', content: iconStyleForGround('light') } as const;

// ─────────────────────────────────────────────────────────────────────────
// Design C (DESIGN.md §19-E43)
// ─────────────────────────────────────────────────────────────────────────
export const OfferDetailsScreen: React.FC<OfferDetailsScreenProps> = ({ navigation, route }) => {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const today = useTunisToday();
  const { offerId, from } = route.params;
  const { data: offer, error, isLoading, refetch } = useOffer(offerId);
  const offerGone = error != null && isOfferGone(error);
  const userCoordinates = useAppSelector(state => state.location.coordinates);
  const establishment =
    typeof offer?.establishmentId === 'object' && offer.establishmentId !== null
      ? offer.establishmentId
      : undefined;

  const reviewEstablishmentId: string =
    establishment?._id ??
    establishment?.id ??
    (typeof offer?.establishmentId === 'string' ? offer.establishmentId : '');
  const merchant =
    typeof offer?.merchantId === 'object' && offer.merchantId !== null
      ? offer.merchantId
      : undefined;

  // Photos that failed to load: the hero falls to the next choice.
  const [failedHeroUrls, setFailedHeroUrls] = useState<readonly string[]>(NO_FAILED_URLS);
  const heroVisual = useMemo(
    () => offerVisual(offer, establishment, failedHeroUrls),
    [offer, establishment, failedHeroUrls],
  );
  const heroUrl = heroVisual.kind === 'photo' ? heroVisual.url : null;
  const handleHeroError = useCallback(() => {
    if (heroUrl !== null) setFailedHeroUrls(prev => [...prev, heroUrl]);
  }, [heroUrl]);

  // isFavorite comes from the same hook that writes it, so the heart and the
  // optimistic cache patch cannot disagree. The heart's ref is where the
  // first-save consent sheet sends focus back on close.
  const heartRef = useRef<React.ComponentRef<typeof View>>(null);
  const {
    toggle: toggleFavorite,
    isLoading: isFavoriteLoading,
    isFavorite,
  } = useFavoriteToggle(offerId, offer?.title, offer?.images?.[0], heartRef);
  const [isDescriptionOpen, setIsDescriptionOpen] = useState(false);
  const [isAllergensOpen, setIsAllergensOpen] = useState(false);
  const [quantity, setQuantity] = useState(1);
  const reserve = offer !== undefined ? reserveState(offer) : null;
  const maxQuantity = reserve?.kind === 'reserve' ? reserve.maxQuantity : 1;
  // The photo is under the bar while loading (the skeleton's) and on the
  // offer itself; the gone and error views are plain white from the top.
  const heroShown = isLoading || (!offerGone && offer !== undefined && reserve !== null);
  const protection = useStatusBarProtection({
    contentTop: heroShown ? SHEET_TOP : 0,
    icons: STATUS_BAR_ICONS,
    navigation,
  });

  // A refetch can leave fewer bags than the chosen quantity. Keep the state at
  // the bound too, not only the display, so a later restock does not bring
  // back a quantity the user never chose again.
  useEffect(() => {
    setQuantity(current => Math.min(Math.max(1, current), maxQuantity));
  }, [maxQuantity]);

  // Fire once when offer data arrives — deferred until after navigation animation completes
  useEffect(() => {
    if (offer === undefined) return;
    return runWhenIdle(() => {
      analytics.trackOfferViewed(offerId, offer.title, offer.pricing.discountedPrice);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer?._id, offer?.id, offerId]);

  // To Home, where the other offers are, whichever way the user came in.
  const seeOtherOffers = useCallback(
    () => navigation.dispatch(StackActions.popTo('MainTabs', { screen: 'Home' })),
    [navigation],
  );

  if (isLoading) {
    return <SkeletonOfferDetails />;
  }

  // The API no longer has it (404 / 410): that is the answer, even over the
  // copy this screen already had, whose "Reserve" would lead to an offer that
  // is not there. Same words as checkout's (§19-E43, §19-E44).
  if (offerGone) {
    return (
      <View style={styles.centerContainer} testID='offer-details-gone'>
        <IoniconsIcon name='storefront-outline' color={PRIMARY} size={64} />
        <Text accessibilityRole='header' variant='sectionTitle' style={styles.goneTitle}>
          {t('checkout.offerGoneTitle')}
        </Text>
        <Text variant='body.medium' style={styles.goneBody}>
          {t('checkout.offerGoneBody')}
        </Text>
        <Button variant='primary' style={styles.retryButton} onPress={seeOtherOffers}>
          {t('checkout.seeOtherOffers')}
        </Button>
      </View>
    );
  }

  // A failed background refetch keeps the offer it had: show that, not the
  // error. The error view is for an offer that never loaded.
  if (offer === undefined || reserve === null) {
    return (
      <View style={styles.centerContainer}>
        <Text variant='body.medium' weight='bold' color='error'>
          ⚠️ {t('offers.errorLoading')}
        </Text>
        <Button
          variant='primary'
          style={styles.retryButton}
          onPress={() => {
            void refetch();
          }}
        >
          {t('common.retry')}
        </Button>
      </View>
    );
  }

  const isRTL = isAppRTL();
  const isArabic = i18n.language?.startsWith('ar') === true;
  const currency = offer.pricing?.currency ?? 'TND';
  const discountedPrice = offer.pricing?.discountedPrice ?? 0;
  // Clamped here as well for the one render before the effect above runs.
  const chosenQuantity = Math.min(Math.max(1, quantity), maxQuantity);
  // Every price as the push prints it (formatOfferPrice), so the two agree.
  const total = formatOfferPrice(discountedPrice * chosenQuantity, currency);
  const saving = savePercent(offer.pricing);
  const rating = establishment?.averageRating;
  const hasRating = rating != null && rating > 0;
  const reviewCount = establishment?.totalReviews ?? 0;
  const categories = offer.categories?.filter(category => category.trim() !== '') ?? [];
  const pickupSlot = offer.pickupTimeSlots?.[0];
  const slotTimes =
    pickupSlot?.startTime?.trim() && pickupSlot.endTime?.trim()
      ? `${pickupSlot.startTime} - ${pickupSlot.endTime}`
      : null;
  const day = pickupDay(offer.availableFrom, offer.availableUntil, today);
  const distance = distanceKm(userCoordinates, establishment?.address?.coordinates?.coordinates);
  const city = establishment?.address?.city?.trim() ?? '';
  const storeType = establishment?.type?.trim() ?? '';
  // Not on a sold out footer: "3 bags left" beside "Sold out" contradicts it.
  const bagsLeft = reserve.kind === 'soldOut' ? 0 : (offer.availableQuantity ?? 0);
  const storeName = establishment?.name?.trim() || t('offers.establishmentFallback');
  const address = establishment?.address;
  const addressLine =
    [address?.street, address?.city]
      .filter((part): part is string => part != null && part.trim() !== '')
      .join(', ') ||
    address?.formattedAddress?.trim() ||
    storeName;
  const hasFacts = slotTimes !== null || distance !== null || city !== '' || storeType !== '';

  const handleReserve = () => {
    if (reserve.kind !== 'reserve') return;
    // ✅ BUGFIX: Backend aggregation returns _id, frontend expects id
    navigation.navigate('Checkout', { offerId: offer._id ?? offer.id, quantity: chosenQuantity });
  };

  /**
   * Opens Google Maps with establishment location
   * Uses coordinates from establishment.address.coordinates
   * Format: [longitude, latitude] (GeoJSON standard)
   */
  const handleOpenMaps = async () => {
    try {
      if (typeof offer.establishmentId !== 'object' || !offer.establishmentId?.address) {
        Alert.alert(t('offers.locationUnavailable'), t('offers.locationNotAvailable'));
        return;
      }

      const { address: shopAddress } = offer.establishmentId;

      // Verify coordinates exist and are valid
      if (shopAddress.coordinates?.coordinates?.length !== 2) {
        Alert.alert(t('offers.locationUnavailable'), t('offers.locationCoordsNotAvailable'));
        return;
      }

      // GeoJSON format: [longitude, latitude]
      const [longitude, latitude] = shopAddress.coordinates.coordinates;

      // Validate coordinates
      if (typeof latitude !== 'number' || typeof longitude !== 'number') {
        Alert.alert(t('offers.locationUnavailable'), t('offers.locationError'));
        return;
      }

      // Google Maps URL with coordinates
      // Using search API to ensure compatibility with both web and app
      const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;

      // Check if the URL can be opened
      const canOpen = await Linking.canOpenURL(googleMapsUrl);

      if (canOpen) {
        await Linking.openURL(googleMapsUrl);
      } else {
        Alert.alert(t('errors.generic'), t('offers.mapsError'));
      }
    } catch (mapsError) {
      Logger.error('Error opening maps', {}, mapsError instanceof Error ? mapsError : undefined);
      Alert.alert(t('errors.generic'), t('offers.mapsOpenFailed'));
    }
  };
  const handleOpenMapsPress = () => {
    void handleOpenMaps();
  };
  const handleFavoritePress = () => {
    void toggleFavorite();
  };
  const handleTermsPress = () => {
    Alert.alert(t('offers.termsConditions'), t('offers.termsAlert'));
  };

  const hasNutrition =
    (offer.nutritionalInfo?.allergens?.length ?? 0) > 0 ||
    (offer.nutritionalInfo?.dietaryInfo?.length ?? 0) > 0;
  const chevron = (open: boolean) => (
    <IoniconsIcon name={open ? 'chevron-up' : 'chevron-down'} color={TEXT_MUTED} size={20} />
  );

  return (
    <View style={styles.container}>
      <Animated.ScrollView
        testID='offer-details-scroll'
        showsVerticalScrollIndicator={false}
        {...protection.scrollHandlers}
      >
        {/* --- Hero --- */}
        <View style={styles.hero}>
          {/* The offer's photo, else the shop's, else the automatic cover (§13.18). */}
          {heroVisual.kind === 'photo' ? (
            <FastImage
              source={{
                uri: heroVisual.url,
                priority: FastImage.priority.high,
                cache: FastImage.cacheControl.immutable,
              }}
              style={styles.heroImage}
              resizeMode={FastImage.resizeMode.cover}
              accessibilityIgnoresInvertColors
              onError={handleHeroError}
            />
          ) : (
            // The store name is on the screen below, so the cover is a picture
            // the reader skips, as it skips the photo.
            <OfferCover
              type={heroVisual.type}
              name={heroVisual.name}
              decorative
              style={styles.heroImage}
              testID='offer-details-cover'
            />
          )}
          <LinearGradient colors={HERO_SCRIM} style={styles.heroScrim} />
          <View style={[styles.topNav, { top: insets.top + spacingTokens.base.sm }]}>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('offers.a11yBackButton')}
              accessibilityHint={t('offers.a11yBackButtonHint')}
              style={styles.roundButton}
              onPress={() => navigation.goBack()}
            >
              {/*
                Mirrored explicitly: this is the raw Ionicons component, not the
                design system's <Icon>, so nothing mirrors it for us.
              */}
              <IoniconsIcon
                name={mirrorIconName('chevron-back', isRTL) as 'chevron-back'}
                color={TEXT_STRONG}
                size={24}
              />
            </Pressable>
            {/* The shop's "Follow shop" beside the offer's heart (owner, 2026-12-07). */}
            <View style={styles.topNavEnd}>
              {reviewEstablishmentId.length > 0 && (
                <FollowShopButton
                  shopId={reviewEstablishmentId}
                  shopName={establishment?.name}
                  testID='offer-details-follow-shop'
                />
              )}
              <Pressable
                ref={heartRef}
                style={styles.roundButton}
                onPress={handleFavoritePress}
                disabled={isFavoriteLoading}
                accessibilityLabel={
                  isFavorite ? t('offers.removeFromFavorites') : t('offers.addToFavorites')
                }
                accessibilityHint={
                  isFavorite ? t('offers.removeFromFavorites') : t('offers.addToFavorites')
                }
                accessibilityRole='button'
              >
                <IoniconsIcon
                  name={isFavorite ? 'heart' : 'heart-outline'}
                  color={isFavorite ? PRIMARY : TEXT_STRONG}
                  size={20}
                />
              </Pressable>
            </View>
          </View>
        </View>

        {/* --- Sheet --- */}
        <View style={styles.sheet}>
          {/* Only when the bags ran out, never for an ended, paused or not-yet-open offer. */}
          {from === 'favorite_back' && isSoldOutByStock(offer) && (
            <WentFastNotice isSaved={isFavorite} />
          )}
          <View style={styles.between}>
            <Text
              variant='label.medium'
              style={[styles.eyebrow, isArabic && styles.eyebrowArabic]}
              numberOfLines={1}
            >
              {t(offerTypeKey(offer.type))}
            </Text>
            {bagsLeft > 0 && (
              <View style={styles.bagsLeftChip}>
                <IoniconsIcon
                  name='bag-handle-outline'
                  color={styles.bagsLeftText.color}
                  size={14}
                />
                <Text variant='label.medium' style={styles.bagsLeftText}>
                  {t('offers.bagsLeft', { count: bagsLeft })}
                </Text>
              </View>
            )}
          </View>

          <View style={styles.store}>
            <View style={styles.logo} accessibilityElementsHidden importantForAccessibility='no'>
              {merchant?.profileImage != null && merchant.profileImage.length > 0 ? (
                <FastImage
                  source={{
                    uri: merchant.profileImage,
                    priority: FastImage.priority.normal,
                    cache: FastImage.cacheControl.immutable,
                  }}
                  style={styles.logoImage}
                  resizeMode={FastImage.resizeMode.cover}
                  accessibilityIgnoresInvertColors
                />
              ) : (
                <Text variant='headline.small' style={styles.logoInitial}>
                  {storeName.charAt(0).toUpperCase()}
                </Text>
              )}
            </View>
            <View style={styles.storeText}>
              <Text accessibilityRole='header' variant='screenTitle' style={styles.storeName}>
                {storeName}
              </Text>
              {(hasRating || categories.length > 0) && (
                <View style={styles.meta} testID='offer-meta-line'>
                  {hasRating && (
                    <>
                      <IoniconsIcon name='star' color={STAR} size={16} />
                      <Text variant='number' style={styles.metaRating}>
                        {rating.toFixed(1)}
                      </Text>
                      {reviewCount > 0 && (
                        <>
                          <View style={styles.metaBar} />
                          <Text variant='body.small' style={styles.metaText}>
                            {t('offers.reviewCount', { count: reviewCount })}
                          </Text>
                        </>
                      )}
                    </>
                  )}
                  {hasRating && categories.length > 0 && (
                    <Text
                      variant='body.small'
                      style={styles.metaText}
                      importantForAccessibility='no'
                    >
                      ·
                    </Text>
                  )}
                  {categories.length > 0 && (
                    <Text variant='body.small' style={styles.metaText}>
                      {categories.join(' · ')}
                    </Text>
                  )}
                </View>
              )}
            </View>
          </View>

          {/* --- Fact cards --- */}
          {hasFacts && (
            <View style={styles.facts} testID='offer-facts'>
              {slotTimes !== null && (
                <View style={styles.fact} testID='offer-fact-pickup'>
                  <IoniconsIcon name='time-outline' color={PRIMARY} size={20} />
                  <Text variant='label.medium' style={styles.factTitle} numberOfLines={1}>
                    {day.kind === 'today'
                      ? t('offers.pickupDayToday')
                      : day.kind === 'tomorrow'
                        ? t('offers.pickupDayTomorrow')
                        : t('offers.pickupDayOn', {
                            date: pickupDateLabel(day.date, i18n.language, today),
                          })}
                  </Text>
                  <Text variant='body.small' style={styles.factLine} numberOfLines={1}>
                    {slotTimes}
                  </Text>
                </View>
              )}
              {(distance !== null || city !== '') && (
                <View style={styles.fact} testID='offer-fact-distance'>
                  <IoniconsIcon name='location-outline' color={PRIMARY} size={20} />
                  <Text variant='label.medium' style={styles.factTitle} numberOfLines={1}>
                    {distance !== null
                      ? t('location.distanceKm', { value: distance.toFixed(1) })
                      : city}
                  </Text>
                  {distance !== null && city !== '' && (
                    <Text variant='body.small' style={styles.factLine} numberOfLines={1}>
                      {city}
                    </Text>
                  )}
                </View>
              )}
              {storeType !== '' && (
                <View style={styles.fact} testID='offer-fact-store-type'>
                  <IoniconsIcon name='storefront-outline' color={PRIMARY} size={20} />
                  <Text variant='label.medium' style={styles.factTitle} numberOfLines={1}>
                    {t(establishmentTypeLabelKey(storeType))}
                  </Text>
                </View>
              )}
            </View>
          )}

          <View style={styles.rule} />

          {/* --- Price --- */}
          {saving !== null && (
            <Text variant='priceOriginal' style={styles.strike}>
              {formatOfferPrice(offer.pricing?.originalPrice ?? 0, currency)}
            </Text>
          )}
          <View style={styles.priceRow}>
            <Text variant='priceLarge' style={styles.price}>
              {formatOfferPrice(discountedPrice, currency)}
            </Text>
            {saving !== null && (
              <View style={styles.savePill}>
                <Text variant='label.medium' style={styles.saveText}>
                  {t('offers.savePercent', { percent: saving })}
                </Text>
              </View>
            )}
            {/* The card's label (DESIGN.md 13.4), from the server's `priceReduced`. */}
            {offer.priceReduced === true && (
              <View style={styles.priceReducedBadge} testID='offer-price-reduced'>
                <Text variant='label.medium' numberOfLines={1} style={styles.priceReducedText}>
                  {t('offers.priceReduced')}
                </Text>
              </View>
            )}
          </View>

          {/* Mounted only while saved: its read is for a saved offer. */}
          {isFavorite && <OfferAlertsRow offerId={offerId} />}

          {/* --- More --- */}
          <View style={styles.more}>
            <Pressable
              accessibilityRole='button'
              accessibilityState={{ expanded: isDescriptionOpen }}
              style={styles.accordionHeader}
              onPress={() => setIsDescriptionOpen(open => !open)}
            >
              <Text variant='cardTitle' style={styles.accordionTitle}>
                {t('offers.whatToKnow')}
              </Text>
              {chevron(isDescriptionOpen)}
            </Pressable>
            {isDescriptionOpen && (
              <View style={styles.accordionBody}>
                {offer.description ? (
                  <Text variant='body.medium' style={styles.bodyText}>
                    {offer.description}
                  </Text>
                ) : (
                  <>
                    <Text variant='body.medium' weight='semibold' style={styles.bodyStrong}>
                      {t('offers.surpriseBagTitle')}
                    </Text>
                    <Text variant='body.medium' style={styles.bodyText}>
                      {t('offers.surpriseBagDescription')}
                    </Text>
                  </>
                )}
              </View>
            )}

            {hasNutrition && (
              <View style={styles.sectionTop}>
                <Pressable
                  accessibilityRole='button'
                  accessibilityState={{ expanded: isAllergensOpen }}
                  style={styles.accordionHeader}
                  onPress={() => setIsAllergensOpen(open => !open)}
                >
                  <Text variant='cardTitle' style={styles.accordionTitle}>
                    {t('offers.ingredientsAllergens')}
                  </Text>
                  {chevron(isAllergensOpen)}
                </Pressable>
                {isAllergensOpen && (
                  <View style={styles.accordionBody}>
                    {(offer.nutritionalInfo?.allergens?.length ?? 0) > 0 && (
                      <>
                        <Text variant='label.medium' style={styles.nutritionHeading}>
                          {t('offers.allergens')}
                        </Text>
                        <Text variant='body.medium' style={styles.bodyText}>
                          {offer.nutritionalInfo?.allergens?.join(', ')}
                        </Text>
                      </>
                    )}
                    {(offer.nutritionalInfo?.dietaryInfo?.length ?? 0) > 0 && (
                      <>
                        <Text variant='label.medium' style={styles.nutritionHeading}>
                          {t('offers.dietaryInfo')}
                        </Text>
                        <View style={styles.dietaryTags}>
                          {offer.nutritionalInfo?.dietaryInfo?.map((item, index) => (
                            <View key={index} style={styles.dietaryTag}>
                              <Text variant='label.medium' style={styles.dietaryTagText}>
                                {item.charAt(0).toUpperCase() + item.slice(1)}
                              </Text>
                            </View>
                          ))}
                        </View>
                      </>
                    )}
                  </View>
                )}
              </View>
            )}

            {address !== undefined && (
              <Pressable
                accessibilityRole='button'
                accessibilityHint={t('offers.tapToViewMap')}
                style={styles.location}
                onPress={handleOpenMapsPress}
              >
                <View style={styles.pin}>
                  <IoniconsIcon name='location-outline' color={ON_PRIMARY} size={16} />
                </View>
                <View style={styles.locationText}>
                  <Text
                    variant='body.medium'
                    weight='semibold'
                    style={styles.locationAddress}
                    numberOfLines={1}
                  >
                    {addressLine}
                  </Text>
                  <Text variant='body.small' style={styles.locationHint}>
                    {t('offers.tapToViewMap')}
                  </Text>
                </View>
                {/* Raw Ionicons again - mirrored by hand, as above. */}
                <IoniconsIcon
                  name={mirrorIconName('chevron-forward', isRTL) as 'chevron-forward'}
                  color={TEXT_MUTED}
                  size={20}
                />
              </Pressable>
            )}

            {pickupSlot?.maxOrders != null && (
              <View style={[styles.slotLimitRow, styles.sectionTop]}>
                <IoniconsIcon name='people-outline' color={TEXT_MUTED} size={16} />
                <Text variant='body.small' style={styles.slotLimitText}>
                  {t('offers.slotLimit', { count: pickupSlot.maxOrders })}
                </Text>
              </View>
            )}

            {reviewEstablishmentId.length > 0 && (
              <View style={styles.sectionTop}>
                <ReviewSummarySection establishmentId={reviewEstablishmentId} />
              </View>
            )}
          </View>
        </View>
      </Animated.ScrollView>

      {/* --- Footer --- */}
      <View
        style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacingTokens.base.md) }]}
      >
        {reserve.kind === 'reserve' && (
          <>
            <View style={styles.stepper}>
              <Pressable
                accessibilityRole='button'
                accessibilityLabel={t('offers.a11yDecreaseQuantity')}
                accessibilityHint={t('offers.a11yDecreaseQuantityHint')}
                accessibilityState={{ disabled: chosenQuantity <= 1 }}
                disabled={chosenQuantity <= 1}
                onPress={() => setQuantity(Math.max(1, chosenQuantity - 1))}
                style={({ pressed }) => [
                  styles.stepperButton,
                  pressed && styles.stepperButtonPressed,
                ]}
              >
                <IoniconsIcon
                  name='remove'
                  color={chosenQuantity <= 1 ? DISABLED_ICON : PRIMARY}
                  size={20}
                />
              </Pressable>
              <Text variant='number' style={styles.stepperValue} accessibilityLiveRegion='polite'>
                {chosenQuantity}
              </Text>
              <Pressable
                accessibilityRole='button'
                accessibilityLabel={t('offers.a11yIncreaseQuantity')}
                accessibilityHint={t('offers.a11yIncreaseQuantityHint')}
                accessibilityState={{ disabled: chosenQuantity >= reserve.maxQuantity }}
                disabled={chosenQuantity >= reserve.maxQuantity}
                onPress={() => setQuantity(Math.min(reserve.maxQuantity, chosenQuantity + 1))}
                style={({ pressed }) => [
                  styles.stepperButton,
                  pressed && styles.stepperButtonPressed,
                ]}
              >
                <IoniconsIcon
                  name='add'
                  color={chosenQuantity >= reserve.maxQuantity ? DISABLED_ICON : PRIMARY}
                  size={20}
                />
              </Pressable>
            </View>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={`${t('offers.reserve')}, ${total}`}
              accessibilityHint={t('offers.a11yReserveHint')}
              onPress={handleReserve}
              style={({ pressed }) => [styles.cta, pressed && styles.ctaPressed]}
            >
              <Text variant='button' style={styles.ctaText} numberOfLines={1}>
                {`${t('offers.reserve')} · ${total}`}
              </Text>
              <IoniconsIcon
                name={mirrorIconName('arrow-forward', isRTL) as 'arrow-forward'}
                color={ON_PRIMARY}
                size={20}
              />
            </Pressable>
            <View style={styles.terms}>
              <IoniconsIcon name='shield-checkmark-outline' color={TEXT_MUTED} size={14} />
              <Text variant='body.small' style={styles.termsText}>
                {t('offers.termsPrefix')}{' '}
                <Text
                  variant='body.small'
                  weight='semibold'
                  style={[styles.termsText, styles.termsLink]}
                  onPress={handleTermsPress}
                >
                  {t('offers.termsConditions')}
                </Text>
              </Text>
            </View>
          </>
        )}

        {reserve.kind === 'opensAt' && (
          <View
            accessibilityRole='button'
            accessibilityState={{ disabled: true }}
            style={[styles.cta, styles.ctaWaiting]}
          >
            <IoniconsIcon name='time-outline' color={PRIMARY} size={16} />
            <Text variant='button' style={styles.ctaWaitingText}>
              {t('offers.opensAt', { time: reserve.time })}
            </Text>
          </View>
        )}

        {reserve.kind === 'soldOut' && (
          <View
            accessibilityRole='button'
            accessibilityState={{ disabled: true }}
            style={[styles.cta, styles.ctaSoldOut]}
          >
            <Text variant='button' style={styles.ctaSoldOutText}>
              {t('offers.soldOut')}
            </Text>
          </View>
        )}
      </View>

      {/* Last, so it sits over everything that scrolls under the bar (§19-E48). */}
      <StatusBarProtection color={SURFACE} opacity={protection.opacity} />
    </View>
  );
};
