/**
 * OfferCard Organism - Type Definitions
 * Production-ready card component for displaying food offers
 * Aligned with backend schema: apps/food-waste-backend/src/offers/schemas/offer.schema.ts
 */
import { TUNIS_TIME_ZONE } from '@/utils/tunisCalendar';

import type { OfferListItem } from '@/features/offers/types';
import type { ComponentRef, Ref } from 'react';
import type { ImageStyle, View, ViewStyle } from 'react-native';

/**
 * Mascot strip variant — maps to the four HomeScreen offer sections
 */
export type MascotVariant = 'urgent' | 'hottest' | 'today' | 'tomorrow';

/**
 * Card variant determines visual emphasis and badge display
 */
type OfferCardVariant = 'nearby' | 'featured' | 'surprise' | 'default';

/**
 * Card layout determines overall structure and sizing
 */
type OfferCardLayout = 'compact' | 'standard' | 'detailed';

/**
 * Card orientation for flexible layouts
 */
type OfferCardOrientation = 'vertical' | 'horizontal';

/**
 * Badge configuration for overlay indicators
 */
interface OfferBadge {
  label: string;
  variant?: 'default' | 'success' | 'warning' | 'error' | 'info';
  icon?: React.ReactNode;
}

/**
 * Core OfferCard props
 */
export interface OfferCardProps {
  // ==================== Required ====================
  /**
   * Offer data from backend API
   */
  offer: OfferListItem;

  // ==================== Variant & Layout ====================
  /**
   * Visual variant controlling badges and emphasis
   * @default 'default'
   */
  variant?: OfferCardVariant;

  /**
   * Card layout affecting size and detail level
   * @default 'standard'
   */
  layout?: OfferCardLayout;

  /**
   * Card orientation
   * @default 'vertical'
   */
  orientation?: OfferCardOrientation;

  // ==================== Display Options ====================
  /**
   * Show establishment name and logo
   * @default true
   */
  showEstablishment?: boolean;

  /**
   * Show pickup time slot information
   * @default true
   */
  showPickupTime?: boolean;

  /**
   * Show distance from user (requires offer.distance)
   * @default true
   */
  showDistance?: boolean;

  /**
   * Show items left badge
   * @default true
   */
  showItemsLeft?: boolean;

  /**
   * Show discount percentage badge
   * @default true
   */
  showDiscountBadge?: boolean;

  /**
   * Show custom badges (e.g., "NEW", "SUPERMARKET")
   * @default []
   */
  badges?: OfferBadge[];

  /**
   * Show favorite button
   * @default true
   */
  showFavorite?: boolean;

  /**
   * Maximum lines for title
   * @default 2
   */
  titleLines?: number;

  /**
   * Image aspect ratio
   * @default 4/3
   */
  imageAspectRatio?: number;

  // ==================== Actions ====================
  /**
   * Callback when card is pressed
   */
  onPress?: (offer: OfferListItem) => void;

  /**
   * Callback when favorite button is pressed
   */
  onFavorite?: (offer: OfferListItem) => void;

  /**
   * The favorite button, for the caller to send a screen reader's focus back
   * to it (the first-save consent sheet does on close, DESIGN.md §13.5).
   */
  favoriteButtonRef?: Ref<ComponentRef<typeof View>>;

  /**
   * Callback when establishment name is pressed
   */
  onEstablishmentPress?: (establishmentId: string) => void;

  // ==================== State ====================
  /**
   * Whether this offer is in user's favorites
   * @default false
   */
  isFavorite?: boolean;

  /**
   * Show loading skeleton
   * @default false
   */
  loading?: boolean;

  /**
   * Disable all interactions
   * @default false
   */
  disabled?: boolean;

  // ==================== Styling ====================
  /**
   * Container style override
   */
  style?: ViewStyle;

  /**
   * Image container style override
   */
  imageStyle?: ImageStyle;

  /**
   * Content area style override
   */
  contentStyle?: ViewStyle;

  // ==================== Accessibility ====================
  /**
   * Test ID for automated testing
   * @default 'offer-card'
   */
  testID?: string;

  /**
   * Accessibility label override
   */
  accessibilityLabel?: string;

  /**
   * Accessibility hint override
   */
  accessibilityHint?: string;

  /**
   * Bag mascot strip variant — shows the personality strip below the photo.
   * Maps to the four HomeScreen sections: urgent, hottest, today, tomorrow.
   * Omit for cards rendered outside those sections (e.g., favorites, search).
   */
  mascotVariant?: MascotVariant;

  /**
   * Translated copy for the mascot strip. Required when mascotVariant is set.
   * Provided by the caller (e.g. HomeScreen via t('home.mascotUrgent')) so the
   * OfferCard design-system component stays decoupled from the app's i18n instance.
   */
  mascotCopy?: string;
}

/**
 * Helper function to format pickup time from time slots or ISO timestamp
 * Priority: pickupTimeSlots > availableUntil
 *
 * @param pickupTimeSlots - Optional array of pickup time slots (HH:mm format)
 * @param availableUntil - ISO timestamp fallback
 * @returns Formatted pickup time string or null
 */
export const formatPickupTime = (
  pickupTimeSlots?: Array<{ startTime: string; endTime: string }>,
  availableUntil?: string,
): string | null => {
  try {
    // Priority 1: Use pickup time slots if available (stored in local time)
    if (pickupTimeSlots && pickupTimeSlots.length > 0) {
      const firstSlot = pickupTimeSlots[0];
      // Format: "14:40 - 23:46" with proper spacing and dash
      return `${firstSlot?.startTime} - ${firstSlot?.endTime}`;
    }

    // Priority 2: Fallback to availableUntil, as the time at the shop (Tunis),
    // like the slots, whatever zone the phone is in.
    if (availableUntil != null) {
      const until = new Date(availableUntil);
      if (Number.isNaN(until.getTime())) return null;
      const options: Intl.DateTimeFormatOptions = {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      };
      try {
        return until.toLocaleTimeString('en-US', { ...options, timeZone: TUNIS_TIME_ZONE });
      } catch {
        // Hermes without time zone data: the phone's own zone.
        return until.toLocaleTimeString('en-US', options);
      }
    }

    return null;
  } catch {
    return null;
  }
};

/**
 * A distance as a number and its unit, for the card to put in its reader's
 * words (`location.distanceKm` / `location.distanceMeters`: "8.8 km",
 * "8.8 كم"). Metres are rounded first, so 999.5 m reads 1.0 km, not "1000 m".
 */
export const formatDistance = (
  distanceInMeters?: number,
): { unit: 'km' | 'm'; value: string } | null => {
  if (distanceInMeters == null || !Number.isFinite(distanceInMeters) || distanceInMeters < 0) {
    return null;
  }

  const meters = Math.round(distanceInMeters);
  if (meters < 1000) return { unit: 'm', value: String(meters) };
  return { unit: 'km', value: (meters / 1000).toFixed(1) };
};

/**
 * Helper function to format the start time for not-yet-started offers.
 * Stored times are "display times" (Tunisia local) stored as UTC — extract UTC components directly.
 *
 * @param availableFrom - ISO timestamp of when the offer starts
 * @returns Formatted "HH:MM" string or null on error
 */
export const formatStartTime = (availableFrom: string): string | null => {
  try {
    const from = new Date(availableFrom);
    if (Number.isNaN(from.getTime())) return null;
    return from.toLocaleTimeString('en-US', {
      timeZone: TUNIS_TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return null;
  }
};
