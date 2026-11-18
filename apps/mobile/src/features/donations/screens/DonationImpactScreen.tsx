import React from 'react';
import { readingGradient } from '@/utils/rtl';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, ScrollView } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { Button, Text, Icon } from '@/design-system/components/atoms';
import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import { useTheme } from '@/design-system/providers';

import { textAlignEnd } from '@/utils/rtl';

import { useDonationStats } from '../hooks/useDonations';
import { isPoolRunning } from '../utils/poolStatus';

import type { DonationGoalCategory } from '@foodwaste/shared';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { colorTokens } from '@/design-system/tokens/colors';

const { base: sp } = spacingTokens;

const CATEGORY_CONFIG: Record<
  DonationGoalCategory,
  { icon: string; labelKey: string; color: string }
> = {
  TSHIRTS: { icon: 'shirt-outline', labelKey: 'donations.categories.TSHIRTS', color: '#E88D67' },
  PANTS: {
    icon: 'accessibility-outline',
    labelKey: 'donations.categories.PANTS',
    color: '#7B8CDE',
  },
  SHOES: { icon: 'footsteps-outline', labelKey: 'donations.categories.SHOES', color: '#6BBF8A' },
  CHILDREN_STUDIES: {
    icon: 'book-outline',
    labelKey: 'donations.categories.CHILDREN_STUDIES',
    color: '#D4A259',
  },
  MEDICINE: { icon: 'medkit-outline', labelKey: 'donations.categories.MEDICINE', color: '#E07B7B' },
};

const WHITE = '#FFFFFF';
const WHITE_90 = 'rgba(255,255,255,0.9)';
const WHITE_60 = 'rgba(255,255,255,0.6)';
const WHITE_20 = 'rgba(255,255,255,0.20)';
/** The category rows' icon tile (`categoryIcon`), so the skeleton holds their shape. */
const LOADING_ROW_LEADING = { size: 36, borderRadius: 10 } as const;

function CategoryRow({
  icon,
  label,
  color,
  percent,
  totalItems,
  targetCount,
  itemPrice,
  isActive,
}: {
  icon: string;
  label: string;
  color: string;
  percent: number;
  totalItems: number;
  targetCount: number;
  itemPrice: number;
  isActive: boolean;
}) {
  const { t } = useTranslation();
  return (
    <View style={[styles.categoryRow, isActive && styles.categoryRowActive]}>
      <View style={[styles.categoryIcon, { backgroundColor: color }]}>
        <Icon name={icon} family='Ionicons' size={18} color={WHITE} />
      </View>
      <View style={styles.categoryInfo}>
        <View style={styles.categoryLabelRow}>
          <View style={styles.categoryNameRow}>
            <Text variant='body.small' weight='semibold' style={styles.categoryLabel}>
              {label}
            </Text>
            {isActive && (
              <View style={styles.activePill}>
                <Text variant='badge' style={styles.activePillText}>
                  {t('donations.active')}
                </Text>
              </View>
            )}
          </View>
          <Text variant='body.small' style={styles.categoryCount}>
            {t('donations.categoryCount', {
              total: totalItems,
              target: targetCount,
              price: itemPrice,
              currency: t('common.currency'),
            })}
          </Text>
        </View>
        <View style={styles.progressTrack}>
          <View
            style={[
              styles.progressFill,
              { width: `${Math.min(percent, 100)}%`, backgroundColor: color },
            ]}
          />
        </View>
        <Text variant='body.small' style={styles.percentText}>
          {percent.toFixed(1)}%
        </Text>
      </View>
    </View>
  );
}

export const DonationImpactScreen: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const { data: stats, isLoading, isError, refetch } = useDonationStats();

  // A failed request used to fall into the loading branch below and spin
  // forever: `!stats` is true on error too.
  if (isError && !stats) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={styles.loadingContainer}>
          <Icon
            name='alert-circle-outline'
            family='Ionicons'
            size={48}
            color={theme.colors.error}
          />
          <Text variant='body.medium' color='secondary' align='center'>
            {t('donations.loadFailed')}
          </Text>
          <Button
            variant='outline'
            size='md'
            onPress={() => {
              void refetch();
            }}
            accessibilityHint={t('common.a11yAppliesActionHint')}
          >
            {t('common.retry')}
          </Button>
        </View>
      </View>
    );
  }

  // The API answers null only before the first donation ever (a read never
  // creates one): an empty state, not a skeleton that would never resolve.
  if (stats === null) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={styles.loadingContainer} testID='donation-impact-empty'>
          <Icon
            name='heart-outline'
            family='Ionicons'
            size={48}
            color={theme.colors.onSurfaceVariant}
          />
          <Text variant='body.medium' weight='semibold' align='center'>
            {t('donations.noPoolTitle')}
          </Text>
          <Text variant='body.small' color='secondary' align='center'>
            {t('donations.noPoolBody')}
          </Text>
        </View>
      </View>
    );
  }

  if (isLoading || !stats) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={styles.loadingContainer}>
          <SkeletonRows
            rows={4}
            leading={LOADING_ROW_LEADING}
            label={t('donations.loadingImpact')}
            testID='donation-impact-loading'
          />
        </View>
      </View>
    );
  }

  const progress = stats.categoryProgress ?? [];
  // A round the old season stop left complete is not running today: no goal
  // is active, and its cause is a goal reached, not the current campaign.
  const running = isPoolRunning(stats);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Hero banner */}
        <LinearGradient
          colors={['#E8756A', '#D4547A', '#B8488E']}
          start={readingGradient(0, 1).start}
          end={readingGradient(0, 1).end}
          style={styles.heroBanner}
        >
          <Icon name='heart' family='Ionicons' size={32} color={WHITE_90} />
          <Text variant='screenTitle' style={styles.heroTitle}>
            {t('donations.togetherWeGive')}
          </Text>
          <Text variant='body.medium' style={styles.heroSubtitle}>
            {t('donations.everyOrderContributes')}
          </Text>

          <View style={styles.statsRow}>
            <View style={styles.statItem}>
              <Text variant='stat' style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
                {stats.totalDonations.toFixed(2)}
              </Text>
              <Text variant='body.small' style={styles.statLabel}>
                {t('donations.tndRaised', { currency: t('common.currency') })}
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text variant='stat' style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
                {stats.mealCount}
              </Text>
              <Text variant='body.small' style={styles.statLabel}>
                {t('donations.mealsFunded')}
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text variant='stat' style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
                {stats.contributorCount}
              </Text>
              <Text variant='body.small' style={styles.statLabel}>
                {t('donations.contributors')}
              </Text>
            </View>
          </View>

          {/* Overall progress */}
          <View style={styles.overallProgress}>
            <View style={styles.overallProgressHeader}>
              <Text variant='label.medium' weight='semibold' style={styles.overallProgressLabel}>
                {t('donations.overallProgress')}
              </Text>
              <Text variant='number' weight='bold' style={styles.overallProgressPercent}>
                {stats.progressPercentage.toFixed(1)}%
              </Text>
            </View>
            <View style={styles.overallProgressTrack}>
              <View
                style={[
                  styles.overallProgressFill,
                  { width: `${Math.min(stats.progressPercentage, 100)}%` },
                ]}
              />
            </View>
            <Text variant='body.small' style={styles.overallProgressSub}>
              {t('donations.goalProgress', {
                current: stats.totalDonations.toFixed(2),
                target: stats.targetAmount,
                currency: t('common.currency'),
              })}
            </Text>
          </View>
        </LinearGradient>

        {/* Categories section */}
        <View style={styles.categoriesSection}>
          <Text
            variant='sectionTitle'
            style={[styles.headerTitleSpacing, { color: theme.colors.onBackground }]}
          >
            {t('donations.donationCategories')}
          </Text>
          <Text
            variant='body.small'
            style={[styles.headerSubtitleSpacing, { color: theme.colors.onSurfaceVariant }]}
          >
            {t('donations.fundsAllocated')}
          </Text>

          <View style={styles.categoriesList}>
            {Object.entries(CATEGORY_CONFIG).map(([key, config]) => {
              const snap = progress.find(p => p.category === key);
              return (
                <CategoryRow
                  key={key}
                  icon={config.icon}
                  label={t(config.labelKey)}
                  color={config.color}
                  percent={snap?.percent ?? 0}
                  totalItems={snap?.totalItems ?? 0}
                  targetCount={snap?.targetCount ?? 0}
                  itemPrice={snap?.itemPrice ?? 0}
                  isActive={running && stats.activeGoalCategory === key}
                />
              );
            })}
          </View>
        </View>

        {/* Cause card */}
        <View style={[styles.causeCard, { backgroundColor: theme.colors.surfaceVariant }]}>
          <Icon
            name='ribbon-outline'
            family='Ionicons'
            size={20}
            color={theme.colors.onSurfaceVariant}
          />
          <View style={styles.causeTextContainer}>
            <Text variant='body.small' color='secondary'>
              {t(running ? 'donations.currentCampaign' : 'donations.goalReached')}
            </Text>
            <Text variant='body.small' weight='semibold'>
              {stats.cause}
            </Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  headerSubtitleSpacing: { marginBottom: 16 },
  headerTitleSpacing: { marginBottom: 4 },
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 32,
  },
  loadingContainer: {
    padding: sp[5],
  },
  heroBanner: {
    paddingHorizontal: sp[5],
    paddingTop: 24,
    paddingBottom: 24,
    alignItems: 'center',
  },
  heroTitle: {
    color: WHITE,
    marginTop: sp[3],
  },
  heroSubtitle: {
    color: WHITE_60,
    marginTop: 4,
    marginBottom: sp[5],
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    justifyContent: 'space-around',
    marginBottom: sp[5],
  },
  statItem: {
    alignItems: 'center',
  },
  statValue: {
    color: WHITE,
  },
  statLabel: {
    color: WHITE_60,
    marginTop: 2,
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: WHITE_20,
  },
  overallProgress: {
    width: '100%',
    backgroundColor: WHITE_20,
    borderRadius: 12,
    padding: 14,
  },
  overallProgressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  overallProgressLabel: {
    color: WHITE_90,
  },
  overallProgressPercent: {
    color: WHITE,
  },
  overallProgressTrack: {
    height: 8,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 4,
    overflow: 'hidden',
  },
  overallProgressFill: {
    height: '100%',
    backgroundColor: WHITE,
    borderRadius: 4,
  },
  overallProgressSub: {
    color: WHITE_60,
    marginTop: 6,
    textAlign: textAlignEnd(),
  },
  categoriesSection: {
    padding: 16,
  },
  categoriesList: {
    gap: sp[3],
  },
  categoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    padding: sp[3],
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.03)',
  },
  categoryRowActive: {
    backgroundColor: 'rgba(232,117,106,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(232,117,106,0.2)',
  },
  categoryIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  categoryInfo: {
    flex: 1,
  },
  categoryLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  categoryNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  categoryLabel: {
    color: colorTokens.base.neutral[900],
  },
  activePill: {
    backgroundColor: '#E8756A',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  activePillText: {
    color: WHITE,
  },
  categoryCount: {
    color: colorTokens.base.neutral[700],
  },
  progressTrack: {
    height: 6,
    backgroundColor: colorTokens.base.neutral[200],
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  percentText: {
    color: colorTokens.base.neutral[700],
    marginTop: 3,
    textAlign: textAlignEnd(),
  },
  causeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    marginHorizontal: 16,
    padding: 14,
    borderRadius: 12,
  },
  causeTextContainer: {
    flex: 1,
  },
});
