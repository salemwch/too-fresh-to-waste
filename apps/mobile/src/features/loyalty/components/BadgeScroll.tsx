/**
 * BadgeScroll
 * Horizontal FlatList of badges: earned (colour) + locked (gray).
 */

import React, { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, FlatList } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';

import { BADGE_METADATA, ALL_BADGE_TYPES, type BadgeMetadata } from '../constants/badges';

import type { Badge, BadgeType } from '../types/loyalty.types';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { colorTokens } from '@/design-system/tokens/colors';

const { base: sp } = spacingTokens;

const NO_BADGES: readonly Badge[] = Object.freeze([]);

interface BadgeScrollProps {
  earnedBadges: Badge[];
}

interface BadgeItem {
  meta: BadgeMetadata;
  earned: boolean;
  earnedAt?: string;
}

const BADGE_ITEM_WIDTH = 90;
const LOCKED_BADGE_BACKGROUND = colorTokens.base.neutral[100];
const LOCKED_BADGE_BORDER = colorTokens.base.neutral[200];
const LOCKED_ICON_COLOR = colorTokens.base.neutral[300];
const LOCKED_TEXT_COLOR = colorTokens.light.onSurfaceVariant;
const SURFACE = '#FFFFFF';

const BadgeCell: React.FC<{ item: BadgeItem }> = ({ item }) => {
  const { t } = useTranslation();
  const iconCircleStyle = {
    backgroundColor: item.earned ? item.meta.bgColor : LOCKED_BADGE_BACKGROUND,
    borderColor: item.earned ? item.meta.color : LOCKED_BADGE_BORDER,
  };
  const badgeIconColor = item.earned ? item.meta.color : LOCKED_ICON_COLOR;

  return (
    <View style={styles.badgeCell}>
      <View style={[styles.iconCircle, iconCircleStyle]}>
        <Icon
          name={item.meta.icon}
          family={item.meta.iconFamily}
          size={28}
          color={badgeIconColor}
        />
        {!item.earned && (
          <View style={styles.lockOverlay}>
            <Icon name='lock-closed' family='Ionicons' size={12} color={LOCKED_TEXT_COLOR} />
          </View>
        )}
      </View>
      <Text
        variant='body'
        size='xs'
        weight={item.earned ? 'semibold' : 'regular'}
        style={[styles.badgeTitle, !item.earned && styles.lockedText]}
        numberOfLines={2}
      >
        {t(item.meta.titleKey)}
      </Text>
    </View>
  );
};

const BadgeScrollComponent: React.FC<BadgeScrollProps> = ({ earnedBadges: earnedBadgesRaw }) => {
  const { t } = useTranslation();
  const earnedBadges = earnedBadgesRaw ?? NO_BADGES;

  const earnedSet = useMemo(() => {
    const set = new Set<string>();
    earnedBadges.forEach(b => set.add(b.type));
    return set;
  }, [earnedBadges]);

  const items: BadgeItem[] = useMemo(() => {
    const earnedMap = new Map<string, Badge>();
    earnedBadges.forEach(b => earnedMap.set(b.type, b));

    return ALL_BADGE_TYPES.map((type: BadgeType) => {
      const earnedAt = earnedMap.get(type)?.earnedAt;
      return {
        meta: BADGE_METADATA[type],
        earned: earnedSet.has(type),
        ...(earnedAt !== undefined && { earnedAt }),
      };
    });
  }, [earnedBadges, earnedSet]);

  const sortedItems = useMemo(
    () => [...items].sort((a, b) => (a.earned === b.earned ? 0 : a.earned ? -1 : 1)),
    [items],
  );

  const renderBadgeItem = useCallback(
    ({ item }: { item: BadgeItem }) => <BadgeCell item={item} />,
    [],
  );

  const earnedCount = earnedBadges.length;
  const totalCount = ALL_BADGE_TYPES.length;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text variant='title' size='md' weight='semibold'>
          {t('loyalty.badges.header')}
        </Text>
        <Text variant='body' size='sm' color='secondary'>
          {earnedCount}/{totalCount}
        </Text>
      </View>
      <FlatList
        data={sortedItems}
        keyExtractor={item => item.meta.type}
        renderItem={renderBadgeItem}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.listContent}
        getItemLayout={(_, index) => ({
          length: BADGE_ITEM_WIDTH + 8,
          offset: (BADGE_ITEM_WIDTH + 8) * index,
          index,
        })}
      />
    </View>
  );
};

export const BadgeScroll = memo(BadgeScrollComponent);
BadgeScrollComponent.displayName = 'BadgeScroll';

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: sp[3],
    paddingHorizontal: 4,
  },
  listContent: {
    paddingHorizontal: 4,
    gap: 8,
  },
  badgeCell: {
    width: BADGE_ITEM_WIDTH,
    alignItems: 'center',
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    marginBottom: 6,
  },
  lockOverlay: {
    position: 'absolute',
    bottom: -2,
    insetInlineEnd: -2,
    backgroundColor: SURFACE,
    borderRadius: 10,
    padding: 2,
  },
  badgeTitle: {
    textAlign: 'center',
    lineHeight: 14,
  },
  lockedText: {
    color: LOCKED_TEXT_COLOR,
  },
});
