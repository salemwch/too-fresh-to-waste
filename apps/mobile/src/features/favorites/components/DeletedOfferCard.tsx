/**
 * DeletedOfferCard Component
 * Shows placeholder for favorited offers that were deleted
 *
 * Its remove button writes through useFavoriteToggle, like every heart: a
 * direct DELETE would race a write still queued for this offer (an offline add
 * replayed after it would bring the favourite back) and would be lost offline.
 */

import Icon from '@react-native-vector-icons/ionicons';
import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable, type StyleProp, type ViewStyle } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

// Direct, not the hooks barrel: that drags react-redux and the list hooks in.
import { useFavoriteToggle } from '../hooks/useFavoriteToggle';

const { base: sp } = spacingTokens;

interface DeletedOfferCardProps {
  /** The deleted offer's id: what the favourite points at. */
  offerId: string;
  style?: StyleProp<ViewStyle>;
}

const COLORS = {
  surface: '#FFFFFF',
  border: colorTokens.base.neutral[200],
  textSecondary: colorTokens.base.neutral[700],
  textMuted: colorTokens.light.onSurfaceVariant,
  dangerSurface: '#FEE2E2',
  danger: colorTokens.base.error[500],
} as const;

export const DeletedOfferCard: React.FC<DeletedOfferCardProps> = ({ offerId, style }) => {
  const { t } = useTranslation();
  const { remove } = useFavoriteToggle(offerId);
  const onRemove = useCallback(() => {
    void remove();
  }, [remove]);

  return (
    <View style={[styles.container, style]}>
      <View style={styles.iconContainer}>
        <Icon name='alert-circle-outline' size={48} color={COLORS.textMuted} />
      </View>

      <Text style={styles.title}>{t('favorites.offerNoLongerAvailable')}</Text>
      <Text style={styles.description}>{t('favorites.offerRemovedByMerchant')}</Text>

      <Pressable accessibilityRole='button' style={styles.removeButton} onPress={onRemove}>
        <Icon name='trash-outline' size={18} color={COLORS.danger} />
        <Text style={styles.removeButtonText}>{t('favorites.removeFromFavorites')}</Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
    borderStyle: 'dashed',
  },
  iconContainer: {
    marginBottom: sp[3],
  },
  title: {
    fontSize: 16,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginBottom: 8,
    textAlign: 'center',
  },
  description: {
    fontSize: 14,
    color: COLORS.textMuted,
    textAlign: 'center',
    marginBottom: 16,
    lineHeight: 20,
  },
  removeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: COLORS.dangerSurface,
    gap: 6,
  },
  removeButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.danger,
  },
});
