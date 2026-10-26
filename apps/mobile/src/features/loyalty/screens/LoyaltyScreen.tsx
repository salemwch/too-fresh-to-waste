/**
 * LoyaltyScreen
 * Premium points & rewards screen composing all loyalty components.
 *
 * Data flow:
 *   useLoyalty → loyaltyService.getAccount + getGamification
 *   useLoginStreak → fire-and-forget login streak recording on mount
 *   useSocialPostBox → the review points and the link box (Write Review sheet)
 */

import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, ScrollView, RefreshControl } from 'react-native';

import { Text, Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';

import { BadgeScroll } from '../components/BadgeScroll';
import { HowYouEarnGrid } from '../components/HowYouEarnGrid';
import { ImpactStatsRow } from '../components/ImpactStatsRow';
import { PremiumPointsCard } from '../components/PremiumPointsCard';
import { RecentActivityList } from '../components/RecentActivityList';
import { SkeletonLoyaltyScreen } from '../components/SkeletonLoyaltyScreen';
import { StreakCard } from '../components/StreakCard';
import { useLoginStreak } from '../hooks/useLoginStreak';
import { useLoyalty } from '../hooks/useLoyalty';
import { ReferralBottomSheet } from '../components/ReferralBottomSheet';
import { WriteReviewSheet } from '../components/WriteReviewSheet';
import { useSocialPostBox } from '../hooks/useSocialPostBox';
import { VotingCard } from '../../voting/components/VotingCard';
import { useActiveVotingCycle } from '../../voting/hooks/useVoting';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

export const LoyaltyScreen: React.FC = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const { account, gamification, isLoading, isRefetching, error, refetch } = useLoyalty();
  const { cycle: votingCycle } = useActiveVotingCycle();
  const votingLive =
    votingCycle !== null &&
    (votingCycle.status === 'ACTIVE' || votingCycle.status === 'BALLOT_OPEN');

  // Fire-and-forget: record daily login streak
  useLoginStreak();

  const [referralSheetVisible, setReferralSheetVisible] = useState(false);
  const [writeReviewVisible, setWriteReviewVisible] = useState(false);
  const { data: socialPostBox } = useSocialPostBox();

  const handleReferPress = useCallback(() => {
    setReferralSheetVisible(true);
  }, []);
  const handleReviewPress = useCallback(() => {
    setWriteReviewVisible(true);
  }, []);
  const closeWriteReview = useCallback(() => {
    setWriteReviewVisible(false);
  }, []);

  const handleRefresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  // Loading state
  if (isLoading && !account) {
    return <SkeletonLoyaltyScreen />;
  }

  // Error state
  if (error && !account) {
    return (
      <View style={[styles.centerContainer, { backgroundColor: theme.colors.background }]}>
        <Icon name='alert-circle-outline' family='Ionicons' size={48} color={theme.colors.error} />
        <Text variant='body' size='md' color='secondary' style={styles.errorText}>
          {t('loyalty.loadFailed')}
        </Text>
        <Text
          variant='body'
          size='sm'
          color='primary'
          style={styles.retryText}
          accessibilityRole='button'
          onPress={() => {
            void refetch();
          }}
        >
          {t('leaderboard.tapToRetry')}
        </Text>
      </View>
    );
  }

  if (!account) return null;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={() => {
              void handleRefresh();
            }}
            tintColor={theme.colors.primary}
            colors={[theme.colors.primary]}
          />
        }
      >
        {/* Hero Card */}
        <PremiumPointsCard
          availablePoints={account.availablePoints}
          lifetimePointsEarned={account.lifetimePointsEarned}
          currentTier={account.currentTier}
          votingLive={votingLive}
        />

        {/* Impact Stats — uses totalBagsSaved; falls back to totalOrdersCount for legacy accounts */}
        <ImpactStatsRow totalBagsSaved={account.totalBagsSaved || account.totalOrdersCount} />

        {/* Voting Card — shows only when an active cycle exists */}
        <VotingCard />

        {/* How You Earn */}
        <HowYouEarnGrid
          onReferPress={handleReferPress}
          onReviewPress={handleReviewPress}
          reviewUpTo={socialPostBox?.points.video ?? null}
        />

        {/* Active Streaks */}
        {gamification && <StreakCard gamification={gamification} />}

        {/* Badges */}
        <BadgeScroll earnedBadges={account.badges} />

        {/* Recent Activity */}
        <RecentActivityList transactions={account.pointsHistory} />
      </ScrollView>
      <ReferralBottomSheet
        visible={referralSheetVisible}
        onClose={() => setReferralSheetVisible(false)}
      />
      <WriteReviewSheet visible={writeReviewVisible} onClose={closeWriteReview} />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  errorText: {
    marginTop: sp[3],
    textAlign: 'center',
  },
  retryText: {
    marginTop: 8,
  },
});
