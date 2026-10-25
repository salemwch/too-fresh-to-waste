/**
 * StreakCard
 * Login streak + Purchase streak with gradient animated progress bars.
 *
 * Progress bar gradients:
 *   Teal:  hsl(179,100%,16%) → hsl(174,62%,47%)  ≈ #005251 → #2DB89B
 *   Gold:  hsl(43,96%,56%)   → hsl(36,75%,43%)   ≈ #F5C518 → #BF7E1E
 *
 * Backend constants:
 *   Login:    10 days, +2 pts/day, max 120 pts per season
 *   Purchase: 15 bags in 15 days, +10 pts bonus, up to 6 per season
 */

import React, { memo, useEffect, useState } from 'react';
import { readingGradient } from '@/utils/rtl';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Animated, Easing, Platform } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

import type { GamificationStats } from '../types/loyalty.types';
import {
  loginPointsCapThisSeason,
  loginPointsThisSeason,
  loginPointsUsedUp,
  seasonBonusesUsedUp,
} from '../utils/streakSeason';

interface StreakCardProps {
  gamification: GamificationStats;
}

// ---------------------------------------------------------------------------
// Gradient configs
// ---------------------------------------------------------------------------

const TEAL_GRADIENT: [string, string] = [colorTokens.base.primary[500], '#2DB89B'];
const GOLD_GRADIENT: [string, string] = ['#F5C518', '#BF7E1E'];
const BAR_BG = colorTokens.base.neutral[200]; // neutral grey
const SURFACE = '#FFFFFF';
const SURFACE_MUTED = colorTokens.base.neutral[100];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const SHADOW = '#000';

// ---------------------------------------------------------------------------
// StreakRow
// ---------------------------------------------------------------------------

interface StreakRowProps {
  emoji: string;
  title: string;
  valueBadge: string;
  valueBadgeColor: string;
  current: number;
  target: number;
  gradientColors: [string, string];
  progressLabel: string;
  detailsLabel: string;
}

const StreakRow: React.FC<StreakRowProps> = ({
  emoji,
  title,
  valueBadge,
  valueBadgeColor,
  current,
  target,
  gradientColors,
  progressLabel,
  detailsLabel,
}) => {
  const [progressAnim] = useState(() => new Animated.Value(0));
  const ratio = target > 0 ? Math.min(current / target, 1) : 0;

  useEffect(() => {
    progressAnim.setValue(0);
    Animated.timing(progressAnim, {
      toValue: ratio,
      duration: 1000,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [ratio, progressAnim]);

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  return (
    <View style={styles.streakRow}>
      {/* Header */}
      <View style={styles.streakHeader}>
        <View style={styles.titleRow}>
          <Text style={styles.emoji}>{emoji}</Text>
          <Text variant='body' size='md' weight='semibold' style={styles.title}>
            {title}
          </Text>
        </View>
        <Text variant='body' size='sm' weight='bold' style={{ color: valueBadgeColor }}>
          {valueBadge}
        </Text>
      </View>

      {/* Gradient progress bar */}
      <View style={styles.progressTrack}>
        <Animated.View style={[styles.progressFillWrap, { width: progressWidth }]}>
          <LinearGradient
            colors={gradientColors}
            start={readingGradient(0, 0).start}
            end={readingGradient(0, 0).end}
            style={styles.progressGradient}
          />
        </Animated.View>
      </View>

      {/* Footer */}
      <View style={styles.streakFooter}>
        <Text variant='body' size='xs' color='secondary'>
          {progressLabel}
        </Text>
        <Text variant='body' size='xs' color='secondary'>
          {detailsLabel}
        </Text>
      </View>
    </View>
  );
};

// ---------------------------------------------------------------------------
// StreakCard
// ---------------------------------------------------------------------------

const StreakCardComponent: React.FC<StreakCardProps> = ({ gamification }) => {
  const { t } = useTranslation();
  const { loginStreak, purchaseStreak } = gamification;

  const loginPointsUsed = loginPointsThisSeason(loginStreak);
  const loginMaxPts = loginPointsCapThisSeason(loginStreak);
  // Once the season's points or bonuses are used up, a row must not promise more.
  const loginDetails = loginPointsUsedUp(loginStreak)
    ? t('loyalty.loginStreakSeasonDone', { max: loginMaxPts })
    : t('loyalty.loginStreakDetails', { used: loginPointsUsed, max: loginMaxPts });
  const purchaseDetails = seasonBonusesUsedUp(purchaseStreak)
    ? t('loyalty.purchaseStreakSeasonDone')
    : t('loyalty.purchaseStreakDetails', { count: purchaseStreak.daysRemaining });

  return (
    <View style={styles.container}>
      <Text
        variant='body'
        size='xs'
        weight='semibold'
        transform='uppercase'
        style={styles.sectionLabel}
      >
        {t('loyalty.activeStreaks')}
      </Text>

      <View style={styles.card}>
        {/* Login Streak */}
        <StreakRow
          emoji={'\uD83D\uDD25'}
          title={t('loyalty.loginStreak')}
          valueBadge={t('loyalty.streakDays', { count: loginStreak.currentStreak })}
          valueBadgeColor={colorTokens.base.primary[500]}
          current={loginStreak.currentStreak}
          target={loginStreak.daysRequired}
          gradientColors={TEAL_GRADIENT}
          progressLabel={`${loginStreak.currentStreak}/${loginStreak.daysRequired}`}
          detailsLabel={loginDetails}
        />

        <View style={styles.divider} />

        {/* Purchase Streak */}
        <StreakRow
          emoji={'\uD83D\uDECD\uFE0F'}
          title={t('loyalty.purchaseStreak')}
          valueBadge={t('loyalty.streakBags', { count: purchaseStreak.bagsThisPeriod })}
          valueBadgeColor='#BF7E1E'
          current={purchaseStreak.bagsThisPeriod}
          target={purchaseStreak.bagsRequired}
          gradientColors={GOLD_GRADIENT}
          progressLabel={`${purchaseStreak.bagsThisPeriod}/${purchaseStreak.bagsRequired}`}
          detailsLabel={purchaseDetails}
        />
      </View>
    </View>
  );
};

export const StreakCard = memo(StreakCardComponent);
StreakCardComponent.displayName = 'StreakCard';

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
  },
  sectionLabel: {
    color: TEXT_SECONDARY,
    letterSpacing: 1,
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  card: {
    backgroundColor: SURFACE,
    borderRadius: 16,
    padding: 18,
    ...Platform.select({
      ios: {
        shadowColor: SHADOW,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 8,
      },
      android: {
        elevation: 3,
      },
    }),
  },
  streakRow: {
    paddingVertical: 4,
  },
  streakHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  emoji: {
    fontSize: 18,
    marginEnd: 8,
  },
  title: {
    color: TEXT_PRIMARY,
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    backgroundColor: BAR_BG,
  },
  progressFillWrap: {
    height: '100%',
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressGradient: {
    flex: 1,
  },
  streakFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 6,
  },
  divider: {
    height: 1,
    backgroundColor: SURFACE_MUTED,
    marginVertical: 14,
  },
});
