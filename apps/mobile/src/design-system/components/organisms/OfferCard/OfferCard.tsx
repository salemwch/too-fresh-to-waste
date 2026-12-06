/**
 * OfferCard Organism
 * Production-ready reusable card for displaying food waste offers
 *
 * Features:
 * - One look (image above content), plus an optional mascot strip
 * - Edge case handling (missing images, long text, zero stock)
 * - Full accessibility support
 * - Performance optimized with React.memo
 * - Type-safe with backend schema integration
 */

import { CtaState, formatOfferPrice, offerVisual } from '@foodwaste/shared';
import IoniconsIcon from '@react-native-vector-icons/ionicons';
import React, { memo, useMemo, useCallback, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  View,
  Pressable,
  StyleSheet,
  type GestureResponderEvent,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import FastImage from 'react-native-fast-image';
import Svg, { Circle, Ellipse, G, Path, Polygon, Rect } from 'react-native-svg';

import { useTunisToday } from '@/hooks/useTunisToday';
import { haptic } from '@/utils/haptics';
import { getOptimizedImageUrl, IMAGE_PRESETS } from '@/utils/imageTransform';
import { Logger } from '@/utils/logger';
import { pickupDateLabel, pickupDay } from '@/utils/pickupDay';

import { useTheme } from '../../../providers';
import { colorTokens } from '../../../tokens/colors';
import { Badge } from '../../atoms/Badge';
import { Card } from '../../atoms/Card';
import { ShimmerBlock } from '../../atoms/ShimmerBlock/ShimmerBlock';
import { Text } from '../../atoms/Text';
import { useShimmerAnimation } from '../../atoms/ShimmerBlock/useShimmerAnimation';
import { OfferCover } from '../../molecules/OfferCover';

import { formatPickupTime, formatDistance, formatStartTime } from './OfferCard.types';

import type { TypographyVariant } from '../../../types';
import type { MascotVariant, OfferCardProps } from './OfferCard.types';

/**
 * No photo has failed yet. Frozen and module-level, so resetting to it on a
 * recycled cell is a no-op React bails out of, not a new array per render.
 */
const NO_FAILED_URLS: readonly string[] = Object.freeze([]);

/**
 * Color constants for OfferCard component
 * Extracted to comply with react-native/no-color-literals rule
 */
const COLORS = {
  HEART_DEFAULT: colorTokens.base.primary[500], // ✅ Brand green for filled heart
  HEART_UNFILLED: colorTokens.light.onSurfaceVariant,
  ITEMS_LEFT_BG: '#fbf9be',
  ITEMS_LEFT_TEXT: colorTokens.base.primary[500],
  WHITE: '#FFFFFF',
  BLACK: '#000',
  SOLD_OUT_OVERLAY: 'rgba(0, 0, 0, 0.5)',
  NOT_STARTED_OVERLAY: 'rgba(0, 82, 80, 0.45)', // Brand teal overlay for not-yet-available
} as const;

// ── Mascot configuration ─────────────────────────────────────────────────────

/*
 * Strip and price colour per Home section. Literals, recorded with their
 * measured contrast in DESIGN.md §19-E39. Urgent is watermelon at the owner's
 * request; this shade is the one that keeps the white strip copy at AA (4.62).
 */
const MASCOT_CONFIG: Record<MascotVariant, { color: string }> = {
  urgent: { color: '#D63850' },
  // One step darker than the originals (amber-600, green-600, indigo-500) so
  // the white strip copy passes AA; owner choice 2026-10-17, §19-E39.
  hottest: { color: '#B45309' },
  today: { color: '#15803D' },
  tomorrow: { color: '#4F46E5' },
};

/*
 * Drawn on a 44x52 viewBox and scaled down to 32, about the height of two lines
 * of strip copy. At its native 52 it stood taller than the text and hung below
 * it.
 */
const BAG_MASCOT_HEIGHT = 32;
/** The favourite heart beside the title; the text reserve holds its box too. */
const FAVORITE_ICON_SIZE = 20;
const BAG_MASCOT_WIDTH = Math.round((BAG_MASCOT_HEIGHT * 44) / 52);

const BagMascotSvg: React.FC<{ variant: MascotVariant }> = ({ variant }) => (
  <Svg width={BAG_MASCOT_WIDTH} height={BAG_MASCOT_HEIGHT} viewBox='0 0 44 52'>
    {/* Handle */}
    <Path
      d='M15 20 Q15 8 22 8 Q29 8 29 20'
      stroke='white'
      strokeWidth='3'
      fill='none'
      strokeLinecap='round'
    />
    {/* Bag body */}
    <Rect x='3' y='18' width='38' height='32' rx='9' fill='white' fillOpacity={0.95} />
    {/* Shine highlight */}
    <Ellipse
      cx='11'
      cy='24'
      rx='5'
      ry='2.5'
      fill='white'
      fillOpacity={0.3}
      transform='rotate(-20 11 24)'
    />

    {variant === 'urgent' && (
      <G>
        {/* Worried brows */}
        <Path
          d='M11 27 Q14 24 17 26'
          stroke={MASCOT_CONFIG.urgent.color}
          strokeWidth='2'
          fill='none'
          strokeLinecap='round'
        />
        <Path
          d='M27 26 Q30 24 33 27'
          stroke={MASCOT_CONFIG.urgent.color}
          strokeWidth='2'
          fill='none'
          strokeLinecap='round'
        />
        {/* Eyes */}
        <Circle cx='14' cy='31' r='4' fill='#FCA5A5' />
        <Circle cx='30' cy='31' r='4' fill='#FCA5A5' />
        <Circle cx='13.5' cy='30' r='2.2' fill='#7F1D1D' />
        <Circle cx='29.5' cy='30' r='2.2' fill='#7F1D1D' />
        {/* Frown */}
        <Path
          d='M15 42 Q22 37 29 42'
          stroke={MASCOT_CONFIG.urgent.color}
          strokeWidth='2.5'
          fill='none'
          strokeLinecap='round'
        />
        {/* Tear drop */}
        <Ellipse cx='12' cy='37' rx='1.8' ry='2.8' fill='#93C5FD' fillOpacity={0.9} />
        {/* Sweat drop top-right */}
        <Ellipse cx='37' cy='22' rx='2' ry='3' fill='#BFDBFE' fillOpacity={0.85} />
      </G>
    )}

    {variant === 'hottest' && (
      <G>
        {/* Sunglass lenses */}
        <Rect x='8' y='27' rx='4' ry='4' width='12' height='9' fill='#1a1a1a' />
        <Rect x='24' y='27' rx='4' ry='4' width='12' height='9' fill='#1a1a1a' />
        {/* Bridge + arms */}
        <Rect x='20' y='30' width='4' height='3' fill='#1a1a1a' />
        <Rect x='5' y='30' width='3' height='2' rx='1' fill='#1a1a1a' />
        <Rect x='36' y='30' width='3' height='2' rx='1' fill='#1a1a1a' />
        {/* Lens shine */}
        <Rect x='9' y='28' width='4' height='2' rx='1' fill='white' fillOpacity={0.45} />
        <Rect x='25' y='28' width='4' height='2' rx='1' fill='white' fillOpacity={0.45} />
        {/* Smirk */}
        <Path
          d='M17 41 Q24 47 31 41'
          stroke={MASCOT_CONFIG.hottest.color}
          strokeWidth='2.5'
          fill='none'
          strokeLinecap='round'
        />
      </G>
    )}

    {variant === 'today' && (
      <G>
        {/* Happy eyes */}
        <Circle cx='15' cy='30' r='4.5' fill='#BBF7D0' />
        <Circle cx='29' cy='30' r='4.5' fill='#BBF7D0' />
        <Circle cx='15' cy='30' r='2.5' fill='#14532D' />
        <Circle cx='29' cy='30' r='2.5' fill='#14532D' />
        {/* Sparkle highlights */}
        <Circle cx='16.5' cy='28.5' r='1' fill='white' />
        <Circle cx='30.5' cy='28.5' r='1' fill='white' />
        {/* Wide smile */}
        <Path
          d='M12 39 Q22 49 32 39'
          stroke={MASCOT_CONFIG.today.color}
          strokeWidth='3'
          fill='none'
          strokeLinecap='round'
        />
      </G>
    )}

    {variant === 'tomorrow' && (
      <G>
        {/* Nightcap */}
        <Polygon points='22,2 13,21 31,21' fill='#3730A3' />
        <Rect x='12' y='19' width='20' height='5' rx='2.5' fill='#4338CA' />
        <Circle cx='22' cy='3' r='3' fill='white' fillOpacity={0.9} />
        {/* Sleeping eyes (closed arcs) */}
        <Path
          d='M10 30 Q15 26 20 30'
          stroke={MASCOT_CONFIG.tomorrow.color}
          strokeWidth='2.5'
          fill='none'
          strokeLinecap='round'
        />
        <Path
          d='M24 30 Q29 26 34 30'
          stroke={MASCOT_CONFIG.tomorrow.color}
          strokeWidth='2.5'
          fill='none'
          strokeLinecap='round'
        />
        {/* Drooping mouth */}
        <Path
          d='M18 40 Q22 38 26 40'
          stroke='#6366F1'
          strokeWidth='2'
          fill='none'
          strokeLinecap='round'
        />
      </G>
    )}
  </Svg>
);

// ─────────────────────────────────────────────────────────────────────────────

const HeartIcon: React.FC<{ filled: boolean; size?: number; color?: string }> = ({
  filled,
  size = 20,
  color = COLORS.HEART_DEFAULT,
}) => (
  <IoniconsIcon
    name={filled ? 'heart' : 'heart-outline'}
    size={size}
    color={filled ? color : COLORS.HEART_UNFILLED}
  />
);
/**
 * One line of nothing, in the type the real line is set in, so the
 * room it holds follows the user's font size exactly. The card's text reserve
 * is built from these (DESIGN.md §13.4). Says nothing, so screen readers skip
 * it.
 */
const LineReserve = ({
  variant,
  style,
}: {
  variant: TypographyVariant;
  style?: StyleProp<TextStyle>;
}) => (
  <Text
    variant={variant}
    style={style}
    accessibilityElementsHidden
    importantForAccessibility='no-hide-descendants'
    testID='offer-card-line-reserve'
  >
    {'\u00A0'}
  </Text>
);

/**
 * OfferCard Component
 */
const OfferCardComponent: React.FC<OfferCardProps> = ({
  offer,
  showEstablishment = true,
  showPickupTime = true,
  showDistance = true,
  showItemsLeft = true,
  showFavorite = true,
  imageAspectRatio = 4 / 3,
  onPress,
  onFavorite,
  favoriteButtonRef,
  isFavorite = false,
  disabled = false,
  style,
  imageStyle,
  contentStyle,
  testID = 'offer-card',
  accessibilityLabel,
  accessibilityHint,
  mascotVariant,
  mascotCopy,
}) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  // Built once per theme and ratio, not per render: a fresh StyleSheet each
  // render is a new allocation for every card in every row.
  const styles = useMemo(() => createStyles(theme, imageAspectRatio), [theme, imageAspectRatio]);

  // ==================== Image shimmer placeholder ====================
  const [isImageLoaded, setIsImageLoaded] = useState(false);
  const [useRawUrl, setUseRawUrl] = useState(false);
  const [logoLoadFailed, setLogoLoadFailed] = useState(false);
  // Photos that failed to load in this cell: `offerVisual` skips each, so a
  // broken offer photo falls to the shop's and a broken shop photo to the
  // cover (DESIGN.md §13.18).
  const [failedUrls, setFailedUrls] = useState<readonly string[]>(NO_FAILED_URLS);

  // Photo, shop photo or cover: decided once, in @foodwaste/shared.
  const visual = useMemo(
    () => offerVisual(offer, offer.establishment, failedUrls),
    [offer, failedUrls],
  );
  const showsPhoto = visual.kind === 'photo';
  const shimmerAnim = useShimmerAnimation('gradient', showsPhoto && !isImageLoaded);

  // Reset shimmer when FlashList recycles this cell for a different offer
  useEffect(() => {
    setIsImageLoaded(false);
    setUseRawUrl(false);
    setLogoLoadFailed(false);
    setFailedUrls(NO_FAILED_URLS);
  }, [offer.image, offer.establishment?.image]);

  // ✅ PERFORMANCE: Debug logs removed (use React DevTools Profiler instead)

  // ==================== Computed Values ====================
  // ✅ Backend provides availableQuantity (totalQuantity - sold - reserved)
  const itemsLeft = offer.availableQuantity;
  const pickupWindow = useMemo(
    () => formatPickupTime(offer.pickupTimeSlots, offer.availableUntil),
    [offer.pickupTimeSlots, offer.availableUntil],
  );
  // The day comes from the one rule Home's sections and the details screen use,
  // so a Pickup Tomorrow card says tomorrow - and says today once midnight
  // passes with the card on screen, because `today` changes then.
  const today = useTunisToday();
  const pickup = useMemo(() => {
    if (pickupWindow === null || pickupWindow.length === 0) return null;
    const time = pickupWindow;
    const day = pickupDay(offer.availableFrom, offer.availableUntil, today);
    if (day.kind === 'today') {
      return {
        line: t('offers.cardPickupToday', { time }),
        spoken: t('offers.a11yOfferCardPickupToday', { time }),
      };
    }
    if (day.kind === 'tomorrow') {
      return {
        line: t('offers.cardPickupTomorrow', { time }),
        spoken: t('offers.a11yOfferCardPickupTomorrow', { time }),
      };
    }
    const date = pickupDateLabel(day.date, i18n.language, today);
    return {
      line: t('offers.cardPickupOn', { date, time }),
      spoken: t('offers.a11yOfferCardPickupOn', { date, time }),
    };
  }, [pickupWindow, offer.availableFrom, offer.availableUntil, today, t, i18n.language]);
  const distanceText = useMemo(() => {
    const distance = formatDistance(offer.distance);
    if (distance === null) return null;
    return distance.unit === 'km'
      ? t('location.distanceKm', { value: distance.value })
      : t('location.distanceMeters', { value: distance.value });
  }, [offer.distance, t]);
  const isOutOfStock = itemsLeft <= 0;
  const isNotStarted = offer.ctaState === CtaState.NOT_STARTED;
  const startTimeText = useMemo(
    () => (isNotStarted ? formatStartTime(offer.availableFrom) : null),
    [isNotStarted, offer.availableFrom],
  );

  // The photo's source: the optimized URL, then the raw one. Null for the cover.
  const photoUrl = visual.kind === 'photo' ? visual.url : null;
  const imageSource = useMemo(() => {
    if (photoUrl === null) return null;
    const uri = useRawUrl
      ? photoUrl
      : (getOptimizedImageUrl(photoUrl, IMAGE_PRESETS.listCard) ?? photoUrl);
    return { uri, priority: FastImage.priority.normal, cache: FastImage.cacheControl.immutable };
  }, [photoUrl, useRawUrl]);

  const handleImageError = useCallback(() => {
    if (photoUrl === null || imageSource === null) return;
    // Retry the raw URL only when it differs: with transforms off the
    // "optimized" URL is the raw one, and retrying would request the same
    // broken image twice.
    if (!useRawUrl && imageSource.uri !== photoUrl) {
      setUseRawUrl(true);
      return;
    }
    // Nothing else to try for this URL: the next choice (shop photo or cover).
    setUseRawUrl(false);
    setIsImageLoaded(false);
    setFailedUrls(prev => [...prev, photoUrl]);
  }, [imageSource, photoUrl, useRawUrl]);

  // Get establishment rating for display
  const hasRating = useMemo(
    () => offer.establishment?.averageRating !== undefined && offer.establishment.averageRating > 0,
    [offer.establishment?.averageRating],
  );

  // ==================== Handlers ====================
  const handleCardPress = useCallback(() => {
    if (__DEV__) {
      Logger.debug('[OfferCard] handleCardPress called', {
        offerId: offer.id,
        disabled,
        hasOnPress: !!onPress,
        isOutOfStock,
        availableQuantity: offer.availableQuantity,
      });
    }
    if (!disabled && onPress) {
      onPress(offer);
    }
  }, [disabled, onPress, offer, isOutOfStock]);

  const handleFavoritePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      if (!disabled && onFavorite) {
        haptic('selection');
        onFavorite(offer);
      }
    },
    [disabled, onFavorite, offer],
  );

  // ==================== Accessibility ====================
  const accessibilityLabelText = useMemo(() => {
    if (accessibilityLabel !== undefined && accessibilityLabel.length > 0) {
      return accessibilityLabel;
    }
    // Read aloud by TalkBack/VoiceOver, so it is translated like visible text.
    // The clauses after the first carry their own leading separator (", " or
    // "، "), as offers.a11yItemsLeft already does.
    let label = t('offers.a11yOfferCardSummary', {
      title: offer.title,
      establishment: offer.establishment?.name ?? t('offers.a11yUnknownEstablishment'),
      price: offer.pricing.discountedPrice,
      currency: offer.pricing.currency,
    });

    if (offer.pricing.discountPercentage > 0) {
      label += t('offers.a11yOfferCardDiscount', {
        percent: offer.pricing.discountPercentage,
      });
    }
    // The "Price reduced" badge, which the card's one label stands for.
    if (offer.priceReduced === true) label += t('offers.a11yOfferCardPriceReduced');
    if (distanceText !== null && distanceText.length > 0) {
      label += t('offers.a11yOfferCardDistance', { distance: distanceText });
    }
    // The day and window the card shows, without its clock emoji, which a
    // screen reader would announce as "one o'clock".
    if (pickup !== null) label += pickup.spoken;
    if (isNotStarted && startTimeText !== null) {
      label += t('offers.a11yOfferCardStartsAt', { time: startTimeText });
    } else if (itemsLeft > 0) {
      label += t('offers.a11yItemsLeft', { count: itemsLeft });
    } else {
      label += t('offers.a11ySoldOut');
    }

    return label;
  }, [accessibilityLabel, distanceText, isNotStarted, itemsLeft, offer, pickup, startTimeText, t]);

  // ==================== Render Functions ====================

  /**
   * Render image section with overlays
   */
  const renderImage = () => (
    <View
      style={[
        styles.imageContainer,
        imageStyle,
        mascotVariant != null ? styles.imageContainerWithStrip : undefined,
      ]}
    >
      {imageSource !== null ? (
        <FastImage
          source={imageSource}
          style={styles.image}
          resizeMode={FastImage.resizeMode.cover}
          accessibilityIgnoresInvertColors
          onLoad={() => setIsImageLoaded(true)}
          onError={handleImageError}
        />
      ) : (
        visual.kind === 'cover' && (
          // The card is one labelled button already, so the cover is hidden
          // from the reader like the photo it stands for.
          <OfferCover type={visual.type} name={visual.name} decorative testID={`${testID}-cover`} />
        )
      )}
      {showsPhoto && !isImageLoaded && (
        <ShimmerBlock
          animValue={shimmerAnim}
          width='100%'
          height='100%'
          borderRadius={10}
          style={styles.imageShimmer}
        />
      )}

      {/* Top start badges - items left, then "Price reduced" */}
      <View style={styles.topLeftBadges}>
        {showItemsLeft && itemsLeft > 0 && (
          <View style={styles.itemsLeftBadge}>
            <Text variant='label.medium' style={styles.itemsLeftText}>
              {itemsLeft > 5
                ? t('offers.itemsLeftPlus')
                : t('offers.itemsLeft', { count: itemsLeft })}
            </Text>
          </View>
        )}
        {/* Dynamic pricing has lowered the price below the day's start (the
            server's `priceReduced`). A label, never a third price: the price
            row keeps its two. Only `true` shows it; absent is an older page. */}
        {offer.priceReduced === true && (
          <View style={styles.priceReducedBadge} testID={`${testID}-price-reduced`}>
            <Text variant='label.medium' numberOfLines={1} style={styles.priceReducedText}>
              {t('offers.priceReduced')}
            </Text>
          </View>
        )}
      </View>

      {/* Top right badge - rating only */}
      {hasRating && (
        <View style={styles.ratingBadge}>
          <View style={styles.ratingBadgeContent}>
            <Text variant='label.medium' style={styles.starIcon}>
              ★
            </Text>
            <Text variant='number' style={styles.ratingText}>
              {offer.establishment.averageRating!.toFixed(1)}
            </Text>
          </View>
        </View>
      )}

      {/* Bottom left establishment logo */}
      {showEstablishment && !!offer.establishment?.name && (
        <View style={styles.establishmentLogo}>
          {!logoLoadFailed &&
          offer.establishment.profileImage !== null &&
          offer.establishment.profileImage !== undefined &&
          offer.establishment.profileImage.length > 0 ? (
            <FastImage
              source={{
                uri: offer.establishment.profileImage,
                priority: FastImage.priority.low,
                cache: FastImage.cacheControl.immutable,
              }}
              style={styles.logoImage}
              resizeMode={FastImage.resizeMode.cover}
              accessibilityIgnoresInvertColors
              onError={() => setLogoLoadFailed(true)}
            />
          ) : (
            <View style={styles.logoPlaceholder}>
              <Text variant='label.small' numberOfLines={1}>
                {offer.establishment.name.charAt(0).toUpperCase()}
              </Text>
            </View>
          )}
        </View>
      )}

      {/* Not started overlay - shown instead of sold out when offer hasn't begun */}
      {isNotStarted && startTimeText !== null && (
        <View style={styles.notStartedOverlay}>
          <Badge variant='info' size='md' label={t('offers.startsAt', { time: startTimeText })} />
        </View>
      )}

      {/* Sold out overlay - only when truly out of stock, not when not started */}
      {isOutOfStock && !isNotStarted && (
        <View style={styles.soldOutOverlay}>
          <Badge variant='error' size='md' label={t('offers.soldOut')} />
        </View>
      )}

      {/* Expired overlay (for favorites view) */}
      {offer.status === 'expired' && (
        <View style={styles.expiredOverlay}>
          <Badge variant='warning' size='md' label={t('offers.expired')} />
        </View>
      )}
    </View>
  );

  /**
   * The establishment name, as plain text. The whole card is one tap target to
   * the offer; a second target nested inside it would be an inner button a
   * screen reader has to reach separately, so the name is not one.
   */
  const renderEstablishment = () => {
    // No name, no line: the text reserve keeps its room, below the text.
    if (!showEstablishment || !offer.establishment?.name) return null;

    return (
      <View style={styles.establishmentRow}>
        <View style={styles.establishmentNameContainer}>
          <Text variant='body.small' color={theme.colors.onSurfaceVariant} numberOfLines={1}>
            {offer.establishment.name}
          </Text>
        </View>
      </View>
    );
  };

  /**
   * The offer title leads the card, and the establishment name sits under it.
   *
   * It used to be the other way round. The name is the same on every card from
   * one merchant, so leading with it made a column of near-identical rows and
   * pushed the one line that actually differs - what is in the bag - into
   * secondary weight. The title carries the choice, so it carries the emphasis.
   *
   * The favourite button moves up here with it: it belongs on the card's
   * primary row, and leaving it beside the name would have dropped it to the
   * second line.
   */
  const renderTitle = () => (
    <View style={styles.titleRow}>
      {/* One line, cut with an ellipsis: the full title is on the offer's
          page. Two lines left an empty line under every one-line title
          (DESIGN.md §13.4, 2026-11-01). */}
      <View style={styles.titleSlot} testID={`${testID}-title-slot`}>
        <Text variant='cardTitle' color={theme.colors.onSurface} numberOfLines={1}>
          {offer.title}
        </Text>
      </View>
      {/* Favorite button moved to content section */}
      {showFavorite && (
        <Pressable
          ref={favoriteButtonRef}
          onPress={handleFavoritePress}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole='button'
          accessibilityLabel={
            isFavorite ? t('offers.a11yRemoveFavorite') : t('offers.a11yAddFavorite')
          }
          accessibilityHint={
            isFavorite ? t('offers.a11yRemoveFavoriteHint') : t('offers.a11yAddFavoriteHint')
          }
          style={styles.favoriteButtonContent}
        >
          <HeartIcon filled={isFavorite} size={FAVORITE_ICON_SIZE} />
        </Pressable>
      )}
    </View>
  );

  /**
   * Render pickup time with distance
   */
  const renderPickupTime = () => {
    if (!showPickupTime) return null;

    const hasPickupTime = pickup !== null;
    const hasDistance = showDistance && distanceText !== null && distanceText.length > 0;
    // Nothing to show, no line: the text reserve keeps its room.
    if (!hasPickupTime && !hasDistance) return null;

    return (
      <View style={styles.pickupTimeRow} testID={`${testID}-pickup-row`}>
        {hasPickupTime && (
          <Text
            variant='body.small'
            color={theme.colors.onSurfaceVariant}
            numberOfLines={1}
            // One line whatever the copy (DESIGN.md §13.4). The copy is short -
            // one word for the day, no label ("Today 10:47 - 16:30") - so it
            // rarely needs to shrink; a large system font or a wide window
            // shrinks it rather than wrapping the distance onto a line of its
            // own. Never cut: the window is required content. RN 0.87 sets no
            // floor on the shrink - minimumFontScale is not read by its Fabric
            // text layout.
            adjustsFontSizeToFit
            style={styles.pickupTime}
          >
            {pickup?.line}
          </Text>
        )}
        {/* Its own element, not a prefix of the distance: the row mirrors
            under RTL, so the dot stays between the window and the distance. */}
        {hasPickupTime && hasDistance && (
          <Text
            variant='body.small'
            color={theme.colors.onSurfaceVariant}
            style={styles.distanceText}
            accessibilityElementsHidden
            importantForAccessibility='no-hide-descendants'
            testID={`${testID}-pickup-separator`}
          >
            •
          </Text>
        )}
        {hasDistance && (
          <Text
            variant='body.small'
            color={theme.colors.onSurfaceVariant}
            numberOfLines={1}
            style={styles.distanceText}
          >
            {distanceText}
          </Text>
        )}
      </View>
    );
  };

  /**
   * Title, shop name and pickup line, kept together, in a block whose height
   * does not depend on what they say (DESIGN.md §13.4).
   *
   * The reserve is an invisible copy of the block - the title line, the shop
   * line, the pickup line, each in its own type and in the same row style as
   * the real line - and sets the block's height, so it follows the user's font
   * size with no measuring. The real lines are laid over it from the top. A
   * shop with no name or a card with no window leaves its unused room once,
   * under the pickup line and above the price row, never between two lines of
   * text. So every card in a row is one height before any layout.
   *
   * The title row also holds the favourite button's box when the button shows:
   * at font scale 1 the button (28, less its -4 top margin) is taller than one
   * title line (22), and at a large font the line is, so the row is the taller
   * of the two, exactly as the real one.
   */
  const renderTextBlock = () => (
    <View>
      <View
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
        testID={`${testID}-text-reserve`}
      >
        <View style={styles.titleRow}>
          <View style={styles.titleSlot}>
            <LineReserve variant='cardTitle' />
          </View>
          {showFavorite && (
            <View style={styles.favoriteButtonContent}>
              <View style={styles.favoriteIconReserve} />
            </View>
          )}
        </View>
        {showEstablishment && (
          <View style={styles.establishmentRow}>
            <LineReserve variant='body.small' />
          </View>
        )}
        {showPickupTime && (
          <View style={styles.pickupTimeRow}>
            <LineReserve variant='body.small' />
          </View>
        )}
      </View>
      <View style={styles.textOverlay} testID={`${testID}-text`}>
        {renderTitle()}
        {renderEstablishment()}
        {renderPickupTime()}
      </View>
    </View>
  );

  /**
   * Render bottom row with price only
   */
  const renderBottomRow = () => {
    const hasDiscount = offer.pricing.originalPrice !== offer.pricing.discountedPrice;
    const priceColor =
      mascotVariant != null ? MASCOT_CONFIG[mascotVariant].color : theme.colors.primary;

    return (
      <View style={styles.bottomRow} testID={`${testID}-price-row`}>
        {/* Price */}
        <View style={styles.priceContainer}>
          {hasDiscount && (
            <Text variant='priceOriginal' color={theme.colors.onSurfaceVariant}>
              {formatOfferPrice(offer.pricing.originalPrice, offer.pricing.currency)}
            </Text>
          )}
          <Text variant='price' color={priceColor}>
            {formatOfferPrice(offer.pricing.discountedPrice, offer.pricing.currency)}
          </Text>
        </View>
      </View>
    );
  };

  /**
   * Solid-color personality strip with bag mascot - shown only when mascotVariant is set
   */
  const renderMascotStrip = () => {
    if (mascotVariant == null || mascotCopy == null) return null;
    const config = MASCOT_CONFIG[mascotVariant];
    return (
      <View
        style={[styles.mascotStrip, { backgroundColor: config.color }]}
        testID={`${testID}-mascot-strip`}
      >
        <BagMascotSvg variant={mascotVariant} />
        {/*
         * The copy has no forced line break: it sits on one line, centred on the
         * bag, and wraps where it is longer (French Urgent). Three lines, not two,
         * so a large system font wraps further instead of cutting the sentence.
         */}
        <Text variant='body.small' weight='bold' style={styles.mascotCopy} numberOfLines={3}>
          {mascotCopy}
        </Text>
      </View>
    );
  };

  // ==================== Main Render ====================
  return (
    <Card
      variant='elevated'
      pressable={!!onPress && !disabled}
      pressGuardMs={400}
      onPress={handleCardPress}
      disabled={disabled || (isOutOfStock && !isNotStarted)}
      style={[styles.card, style]}
      testID={testID}
      accessibilityLabel={accessibilityLabelText}
      accessibilityHint={accessibilityHint ?? t('offers.a11yViewOfferDetailsHint')}
      accessibilityRole='button'
    >
      {renderImage()}
      {renderMascotStrip()}

      <View style={[styles.content, contentStyle]}>
        {renderTextBlock()}
        {renderBottomRow()}
      </View>
    </Card>
  );
};

OfferCardComponent.displayName = 'OfferCard';

export const OfferCard = memo(OfferCardComponent);

// ==================== Styles ====================
const createStyles = (theme: ReturnType<typeof useTheme>, imageAspectRatio: number) => {
  /** The box of the photo's start badges (items left, "Price reduced"). */
  const startBadgeBox = {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.base.xs,
    paddingVertical: 4,
    borderRadius: theme.spacing.radius.sm,
  } as const;

  return StyleSheet.create({
    card: {
      // Fills the height its parent gives it. A carousel row is as tall as its
      // tallest card, so every card in the row ends up one height, wherever the
      // row is (Home, Search, Favorites) - DESIGN.md §13.4. In a vertical list
      // the cell is sized by the card itself, so there is nothing to fill.
      flexGrow: 1,
      flexDirection: 'column',
      minWidth: 170,
      maxWidth: 270,
      borderRadius: 20,
      padding: 5,
      shadowColor: COLORS.BLACK,
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 0.12,
      shadowRadius: 8,
      elevation: 5,
    },
    imageContainer: {
      position: 'relative',
      width: '100%',
      aspectRatio: imageAspectRatio,
      backgroundColor: theme.colors.surfaceVariant,
      borderRadius: 10,
      overflow: 'hidden',
    },
    image: {
      width: '100%',
      height: '100%',
      borderRadius: 10,
    },
    imageShimmer: {
      position: 'absolute',
      top: 0,
      insetInlineStart: 0,
    },
    topLeftBadges: {
      position: 'absolute',
      top: theme.spacing.base.sm,
      insetInlineStart: theme.spacing.base.sm,
      // Each badge as wide as its own text, not stretched to the widest.
      alignItems: 'flex-start',
      gap: theme.spacing.base.xs,
    },
    itemsLeftBadge: {
      ...startBadgeBox,
      backgroundColor: COLORS.ITEMS_LEFT_BG,
    },
    itemsLeftText: {
      color: COLORS.ITEMS_LEFT_TEXT,
    },
    // The rating badge's colours: the brand fill the card's price is set in.
    priceReducedBadge: {
      ...startBadgeBox,
      backgroundColor: theme.colors.primary,
    },
    priceReducedText: {
      color: theme.colors.onPrimary,
    },
    ratingBadge: {
      position: 'absolute',
      top: theme.spacing.base.sm,
      insetInlineEnd: theme.spacing.base.sm,
    },
    ratingBadgeContent: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.primary,
      paddingHorizontal: theme.spacing.base.xs,
      paddingVertical: 4,
      borderRadius: theme.spacing.radius.sm,
      gap: 2,
    },
    starIcon: {
      color: COLORS.WHITE,
    },
    ratingText: {
      color: COLORS.WHITE,
    },
    establishmentLogo: {
      position: 'absolute',
      bottom: theme.spacing.base.sm,
      insetInlineStart: theme.spacing.base.sm,
    },
    logoImage: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: theme.colors.surface,
      borderWidth: 2,
      borderColor: theme.colors.surface,
      shadowColor: COLORS.BLACK,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 4,
      elevation: 3,
    },
    logoPlaceholder: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: theme.colors.surface,
      borderWidth: 2,
      borderColor: theme.colors.surface,
      justifyContent: 'center',
      alignItems: 'center',
      shadowColor: COLORS.BLACK,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.1,
      shadowRadius: 4,
      elevation: 3,
    },
    notStartedOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: COLORS.NOT_STARTED_OVERLAY,
      justifyContent: 'center',
      alignItems: 'center',
    },
    soldOutOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: COLORS.SOLD_OUT_OVERLAY,
      justifyContent: 'center',
      alignItems: 'center',
    },
    expiredOverlay: {
      ...StyleSheet.absoluteFill,
      backgroundColor: COLORS.SOLD_OUT_OVERLAY,
      justifyContent: 'center',
      alignItems: 'center',
      zIndex: 10,
    },
    imageContainerWithStrip: {
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
    },
    mascotStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 10,
      // Sized by its content (the bag, or the copy's lines), no fixed floor:
      // every card in a section carries the same copy, so a row still has one
      // strip height. The 62 floor left two-line copy floating in empty colour.
      paddingVertical: theme.spacing.base.xs,
      gap: 8,
      borderBottomLeftRadius: 10,
      borderBottomRightRadius: 10,
    },
    // body.small, bold: a label role's tracking pushes the English Urgent line
    // onto a second line at 360dp. The approved strip is set without tracking.
    mascotCopy: {
      flex: 1,
      color: COLORS.WHITE,
    },
    content: {
      flex: 1,
      padding: 10,
    },
    establishmentRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      marginBottom: theme.spacing.base.xxs,
      gap: theme.spacing.base.xs,
    },
    establishmentNameContainer: {
      flex: 1,
    },
    favoriteButtonContent: {
      padding: 4,
      marginTop: -4,
      marginEnd: -4,
    },
    favoriteIconReserve: {
      width: FAVORITE_ICON_SIZE,
      height: FAVORITE_ICON_SIZE,
    },
    titleRow: {
      // Title and favourite share the lead line. flexDirection row flips
      // automatically under RTL, so Arabic needs no special case.
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 4,
      marginBottom: theme.spacing.base.xxs,
    },
    // flexShrink lets a long title ellipsize instead of pushing the favourite
    // past the card edge.
    titleSlot: {
      flex: 1,
      flexShrink: 1,
    },
    // The real title, shop and pickup lines, over the text reserve that gives
    // the block its height. Anchored to the top only, so they keep their own
    // heights, stay together and leave the unused room below them; start and
    // end span the full width, so RTL needs nothing more.
    textOverlay: {
      position: 'absolute',
      top: 0,
      insetInlineStart: 0,
      insetInlineEnd: 0,
    },
    // No flexWrap: the time shrinks to fit instead, so the row is always one
    // line and every card in a carousel keeps one height (DESIGN.md §13.4).
    pickupTimeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      marginBottom: theme.spacing.base.sm,
    },
    pickupTime: {
      flexShrink: 1,
    },
    distanceText: {
      flexShrink: 0,
    },
    bottomRow: {
      // Pins the price to the bottom when a carousel stretches the card to its
      // row's height, so prices line up across cards. A card sized by its own
      // content has no free space, and the auto margin is then 0.
      marginTop: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      paddingTop: 8,
      borderTopWidth: 1,
      borderTopColor: theme.colors.outlineVariant,
    },
    priceContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.base.xs,
    },
  });
};
