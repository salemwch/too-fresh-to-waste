/**
 * LocationHeader Component
 * Reusable header showing current location with dropdown
 *
 * Features:
 * - Displays chosen location (GPS or manual)
 * - Truncates long location names (> 20 chars)
 * - Customizable onPress handler
 * - Accessible with proper ARIA labels
 *
 * Design:
 * - Green circle (#1E4448) with location icon
 * - "Chosen Location" label
 * - Location name with ellipsis for overflow
 * - Chevron down indicator
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { View, Pressable, StyleSheet } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { useLocation } from '@/hooks/useLocation';

// ============================================================================
// Types
// ============================================================================

interface LocationHeaderProps {
  /**
   * Custom onPress handler
   * If not provided, no action occurs
   */
  onPress?: () => void;
}

// ============================================================================
// Component
// ============================================================================

export const LocationHeader: React.FC<LocationHeaderProps> = ({ onPress }) => {
  const { t } = useTranslation();
  const theme = useTheme();

  /**
   * ✅ PRODUCTION FIX: Use selector instead of manual formatting
   *
   * **Why this is better:**
   * - Selector is memoized (better performance)
   * - Formatting logic centralized in Redux (DRY)
   * - Handles rehydration races safely (no crashes)
   * - Runtime type guards prevent undefined.length errors
   * - Always returns a safe string (never null/undefined)
   *
   * **What changed:**
   * - Removed formatLocationName() - moved to selector
   * - Removed getDisplayLocation() - moved to selector
   * - Component now just renders pre-formatted data
   * - No more defensive checks needed in UI
   */
  const { formattedLocationDisplay } = useLocation();

  return (
    <Pressable
      style={styles.locationHeader}
      onPress={onPress}
      accessibilityRole='button'
      accessibilityLabel={t('location.a11yCurrentLocation', { location: formattedLocationDisplay })}
      accessibilityHint={t('location.a11yChangeLocationHint')}
      disabled={!onPress}
    >
      {/* Location Icon Circle - #1E4448 */}
      <View style={[styles.locationIconCircle, { backgroundColor: theme.colors.primary }]}>
        <Icon name='location' family='Ionicons' size={16} color={theme.colors.onPrimary} />
      </View>

      {/* Location Text Container */}
      <View style={styles.locationTextContainer}>
        {/* "Chosen Location" Label */}
        <Text
          variant='label.small'
          color={theme.colors.onSurfaceVariant}
          style={styles.locationLabel}
        >
          {t('location.chosenLocation')}
        </Text>

        {/* Location Name - Pre-formatted from selector ✅ */}
        <Text
          variant='body.medium'
          weight='semibold'
          numberOfLines={1}
          ellipsizeMode='tail'
          color={theme.colors.onSurface}
        >
          {formattedLocationDisplay}
        </Text>
      </View>

      {/* Dropdown Chevron */}
      <Icon name='chevron-down' family='Ionicons' size={20} color={theme.colors.onSurface} />
    </Pressable>
  );
};

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  locationHeader: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  locationIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    marginEnd: 8,
  },
  locationTextContainer: {
    flex: 1,
    marginEnd: 8,
    justifyContent: 'center',
  },
  /*
   * Type from the roles (label.small over body.medium semibold, DESIGN.md
   * §3.4), line height included. The 2026-08-30 note here found a literal
   * line height clipped at a 2.0x system font scale; the roles carry one, so
   * that check now belongs to the roles, not to this header.
   */
  locationLabel: {
    marginBottom: 2,
  },
});
