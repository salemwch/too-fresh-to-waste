import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Platform } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import FastImage from 'react-native-fast-image';

import { getBadgeTitleKey } from '@/features/loyalty/constants/badges';
import { getOptimizedImageUrl, IMAGE_PRESETS } from '@/utils/imageTransform';

import type { LeaderboardNeighborhoodEntry } from '../types/leaderboard.types';
import { leaderboardName } from '../utils/leaderboardName';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

const PRIMARY_DARK = colorTokens.base.primary[500];
const CHAMPION_GOLD = '#c4a25a';
const SURFACE = '#FFFFFF';
const SURFACE_MUTED = '#F4F7F7';
const TEXT_DARK = '#0F2628';
const TEXT_MUTED = '#4B6264';
const TEXT_LIGHT = '#8FA6A9';
const BORDER = '#E8EEEF';

/** The anchor and its neighbours, the rows the section usually shows. */
const NEIGHBORHOOD_SKELETON_ROWS = 3;
const NEIGHBORHOOD_SKELETON_LEADING = { size: 38, borderRadius: 19 } as const; // styles.avatar

interface NeighborhoodSectionProps {
  entries: LeaderboardNeighborhoodEntry[];
  isLoading: boolean;
}

const NeighborhoodRow: React.FC<{ entry: LeaderboardNeighborhoodEntry }> = ({ entry }) => {
  const { t, i18n } = useTranslation();
  const totalPoints = entry.totalPoints ?? 0;
  // Same rule as LeaderboardRow: translate a known badge type, else show the server's name.
  const badgeTitleKey = getBadgeTitleKey(entry.currentBadgeType);
  const isAnchor = entry.isAnchor;
  const name = leaderboardName(entry, t);
  const initials = `${name.firstName[0] ?? '?'}${name.lastName[0] ?? ''}`.toUpperCase();
  const optimizedUri =
    entry.profileImage != null
      ? (getOptimizedImageUrl(entry.profileImage, IMAGE_PRESETS.avatar) ?? entry.profileImage)
      : null;

  return (
    <View style={[styles.row, isAnchor && styles.rowAnchor]}>
      <View style={[styles.rankCol, isAnchor && styles.rankColAnchor]}>
        <Text variant='number' style={[styles.rankNum, isAnchor && styles.rankNumAnchor]}>
          {entry.rank}
        </Text>
      </View>

      {optimizedUri != null ? (
        <FastImage
          source={{ uri: optimizedUri, priority: FastImage.priority.normal }}
          style={styles.avatar}
        />
      ) : (
        <View style={[styles.avatar, styles.avatarFallback]}>
          <Text variant='label.large' weight='bold' style={styles.avatarInitials}>
            {initials}
          </Text>
        </View>
      )}

      <View style={styles.nameCol}>
        <Text
          variant='cardTitle'
          {...(isAnchor ? { weight: 'bold' as const } : {})}
          style={[styles.name, isAnchor && styles.nameAnchor]}
          numberOfLines={1}
        >
          {name.firstName} {name.lastName}
        </Text>
        {entry.currentBadge != null && (
          <Text variant='body.small' style={styles.badge} numberOfLines={1}>
            {badgeTitleKey != null ? t(badgeTitleKey) : entry.currentBadge}
          </Text>
        )}
      </View>

      <View style={[styles.ptsPill, isAnchor && styles.ptsPillAnchor]}>
        <Text variant='number' style={[styles.ptsText, isAnchor && styles.ptsTextAnchor]}>
          {t('leaderboard.pointsCompact', {
            count: totalPoints,
            formatted: totalPoints.toLocaleString(i18n.language),
          })}
        </Text>
      </View>
    </View>
  );
};

const MemoNeighborhoodRow = memo(NeighborhoodRow);

const NeighborhoodSectionComponent: React.FC<NeighborhoodSectionProps> = ({
  entries,
  isLoading,
}) => {
  const { t } = useTranslation();
  if (isLoading) {
    return (
      <View style={styles.loadingWrap}>
        <SkeletonRows
          rows={NEIGHBORHOOD_SKELETON_ROWS}
          leading={NEIGHBORHOOD_SKELETON_LEADING}
          rowStyle={styles.row}
          label={t('leaderboard.yourNeighborhood')}
          testID='neighborhood-skeleton'
        />
      </View>
    );
  }

  if (entries.length === 0) return null;

  return (
    <View style={styles.container}>
      <View style={styles.divider} />
      <Text variant='sectionTitle' style={styles.header}>
        {t('leaderboard.yourNeighborhood')}
      </Text>
      <Text variant='body.small' style={styles.subtitle}>
        {t('leaderboard.nearbyCompetitors')}
      </Text>
      {entries.map(entry => (
        <MemoNeighborhoodRow key={entry.userId} entry={entry} />
      ))}
    </View>
  );
};

export const NeighborhoodSection = memo(NeighborhoodSectionComponent);

const styles = StyleSheet.create({
  container: {
    marginTop: 8,
    paddingHorizontal: sp[5],
    paddingBottom: 24,
  },
  divider: {
    height: 1,
    backgroundColor: BORDER,
    marginBottom: 16,
  },
  header: {
    color: TEXT_DARK,
    marginBottom: 4,
  },
  subtitle: {
    color: TEXT_LIGHT,
    marginBottom: 14,
  },
  loadingWrap: {
    paddingHorizontal: sp[5],
    paddingVertical: 24,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SURFACE,
    borderRadius: 14,
    padding: sp[3],
    marginBottom: 8,
    borderWidth: 1,
    borderColor: BORDER,
    gap: 10,
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.04,
        shadowRadius: 4,
      },
      android: { elevation: 1 },
    }),
  },
  rowAnchor: {
    borderColor: CHAMPION_GOLD,
    borderWidth: 1.5,
    backgroundColor: `${CHAMPION_GOLD}08`,
  },
  rankCol: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: `${PRIMARY_DARK}08`,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankColAnchor: {
    backgroundColor: `${CHAMPION_GOLD}20`,
  },
  rankNum: {
    color: TEXT_LIGHT,
  },
  rankNumAnchor: {
    color: CHAMPION_GOLD,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  avatarFallback: {
    backgroundColor: `${PRIMARY_DARK}18`,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitials: {
    color: PRIMARY_DARK,
  },
  nameCol: {
    flex: 1,
  },
  name: {
    color: TEXT_DARK,
  },
  /** Set in bold too, through the Text atom's `weight`. */
  nameAnchor: {
    color: PRIMARY_DARK,
  },
  badge: {
    color: TEXT_LIGHT,
    marginTop: 1,
  },
  ptsPill: {
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: SURFACE_MUTED,
  },
  ptsPillAnchor: {
    backgroundColor: `${CHAMPION_GOLD}15`,
  },
  ptsText: {
    color: TEXT_MUTED,
  },
  ptsTextAnchor: {
    color: CHAMPION_GOLD,
  },
});
