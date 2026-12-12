import React from 'react';
import { readingGradient } from '@/utils/rtl';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, ScrollView } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { Button, Text, Icon } from '@/design-system/components/atoms';
import { SkeletonRows } from '@/design-system/components/molecules/SkeletonRows';
import { useTheme } from '@/design-system/providers';

import { GoalChoice } from '../components/GoalChoice';
import { GOAL_CATEGORIES, GOAL_CATEGORY_CONFIG } from '../constants/goalCategories';
import { useDonationStats } from '../hooks/useDonations';
import { goalBarWidth, goalProgressOf } from '../utils/goalProgress';
import { spacingTokens } from '@/design-system/tokens/spacing';

import type { DonationGoal } from '../services/donationsApi';
import { formatOfferPrice } from '@foodwaste/shared';
import type { DonationGoalProgress } from '@foodwaste/shared';

const { base: sp } = spacingTokens;

const WHITE = '#FFFFFF';
const WHITE_90 = 'rgba(255,255,255,0.9)';
const WHITE_20 = 'rgba(255,255,255,0.20)';
/** The goal cards' icon tile (`goalIcon`), so the skeleton holds their shape. */
const LOADING_ROW_LEADING = { size: 36, borderRadius: 10 } as const;

/**
 * One goal as an equal card: its name, round, "X of Y" in money, "N of M"
 * items funded and its own bar. A goal the answer left out shows its name and
 * says it has no figures: no bar, no zeros that would read as real.
 */
function GoalCard({
  category,
  goal,
  currency,
}: {
  category: DonationGoal;
  goal: DonationGoalProgress | undefined;
  currency: string;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const config = GOAL_CATEGORY_CONFIG[category];
  const name = t(config.labelKey);
  const width = goal === undefined ? 0 : goalBarWidth(goal);

  return (
    <View
      style={[styles.goalCard, { backgroundColor: theme.colors.surfaceVariant }]}
      testID={`goal-card-${category}`}
    >
      <View style={[styles.goalIcon, { backgroundColor: config.color }]}>
        <Icon name={config.icon} family='Ionicons' size={18} color={WHITE} />
      </View>
      <View style={styles.goalInfo}>
        <View style={styles.goalHeaderRow}>
          <Text
            variant='body.small'
            weight='semibold'
            style={[styles.goalName, { color: theme.colors.onSurface }]}
          >
            {name}
          </Text>
          {goal !== undefined ? (
            <Text variant='body.small' style={{ color: theme.colors.onSurfaceVariant }}>
              {t('donations.goalRound', { round: goal.round })}
            </Text>
          ) : null}
        </View>
        {goal === undefined ? (
          <Text variant='body.small' style={{ color: theme.colors.onSurfaceVariant }}>
            {t('donations.goalNoFigures')}
          </Text>
        ) : (
          <>
            <Text variant='body.small' style={{ color: theme.colors.onSurface }}>
              {t('donations.goalAmount', {
                current: formatOfferPrice(goal.currentAmount, currency),
                target: formatOfferPrice(goal.targetAmount, currency),
              })}
            </Text>
            <View
              style={[styles.progressTrack, { backgroundColor: theme.colors.outlineVariant }]}
              accessibilityRole='progressbar'
              accessibilityValue={{ min: 0, max: 100, now: Math.round(width) }}
            >
              <View
                testID={`goal-bar-${category}`}
                style={[styles.progressFill, { width: `${width}%`, backgroundColor: config.color }]}
              />
            </View>
            <View style={styles.goalFooterRow}>
              <Text variant='body.small' style={{ color: theme.colors.onSurfaceVariant }}>
                {t('donations.goalItems', { funded: goal.itemsFunded, target: goal.targetCount })}
              </Text>
              {goal.roundsCompleted > 0 ? (
                <Text variant='body.small' style={{ color: theme.colors.onSurfaceVariant }}>
                  {t('donations.goalRoundsCompleted', { count: goal.roundsCompleted })}
                </Text>
              ) : null}
            </View>
          </>
        )}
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
        {/* The choice needs only the waiting gifts, not the stats that failed. */}
        <GoalChoice style={styles.choice} />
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

  // Money as every other consumer screen prints it (formatOfferPrice, the API's currency).
  const { currency } = stats;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Gifts waiting for their goal: the choice comes first (nothing when none waits). */}
        <GoalChoice style={styles.choice} />

        {/* Hero banner: everyone's gifts, every goal and every round. */}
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
          <Text variant='body.medium' align='center' style={styles.heroSubtitle}>
            {t('donations.goalsIntro')}
          </Text>

          <View style={styles.statsRow}>
            <View style={styles.statItem}>
              <Text variant='stat' style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
                {stats.totalGivenToGoals.toFixed(2)}
              </Text>
              <Text variant='body.small' style={styles.statLabel}>
                {t('donations.givenToGoals', { currency })}
              </Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text variant='stat' style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
                {stats.totalContributors}
              </Text>
              <Text variant='body.small' style={styles.statLabel}>
                {t('donations.contributors')}
              </Text>
            </View>
          </View>
          {stats.pendingAmount > 0 ? (
            <Text variant='body.small' style={styles.waitingLine} testID='donation-impact-waiting'>
              {t('donations.waitingForGoal', {
                amount: formatOfferPrice(stats.pendingAmount, currency),
              })}
            </Text>
          ) : null}
        </LinearGradient>

        {/* The five goals, equal, in sequence order: none is "the" goal. */}
        <View style={styles.goalsSection}>
          <Text
            variant='sectionTitle'
            style={[styles.headerTitleSpacing, { color: theme.colors.onBackground }]}
          >
            {t('donations.goalsTitle')}
          </Text>
          <Text
            variant='body.small'
            style={[styles.headerSubtitleSpacing, { color: theme.colors.onSurfaceVariant }]}
          >
            {t('donations.goalsBody')}
          </Text>

          <View style={styles.goalsList}>
            {GOAL_CATEGORIES.map(category => (
              <GoalCard
                key={category}
                category={category}
                goal={goalProgressOf(stats, category)}
                currency={currency}
              />
            ))}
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
  /** A margin on the choice itself, so nothing is left when it renders nothing. */
  choice: {
    marginHorizontal: sp.md,
    marginTop: sp.md,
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
    color: WHITE_90,
    marginTop: 4,
    marginBottom: sp[5],
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    justifyContent: 'space-around',
  },
  statItem: {
    alignItems: 'center',
  },
  statValue: {
    color: WHITE,
  },
  statLabel: {
    color: WHITE_90,
    marginTop: 2,
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: WHITE_20,
  },
  waitingLine: {
    color: WHITE_90,
    marginTop: sp[3],
  },
  goalsSection: {
    padding: 16,
  },
  goalsList: {
    gap: sp[3],
  },
  goalCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: sp[3],
    padding: sp[3],
    borderRadius: 12,
  },
  goalIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  goalInfo: {
    flex: 1,
    gap: sp.xs,
  },
  goalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: sp.sm,
  },
  goalName: {
    flexShrink: 1,
  },
  goalFooterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: sp.sm,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
});
