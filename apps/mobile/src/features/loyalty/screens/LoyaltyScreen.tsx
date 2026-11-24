/**
 * LoyaltyScreen
 * Premium points & rewards screen composing all loyalty components.
 *
 * Data flow:
 *   useLoyalty → loyaltyService.getAccount + getGamification
 *   useLoginStreak → fire-and-forget login streak recording on mount
 *   useSocialPostBox → the review points and the link box (Write Review sheet)
 *
 * route.params.openWriteReview (a social_post_decided push tap) opens the
 * Write Review sheet, where the link box shows the decision; the param is
 * cleared at once, so a later visit or remount does not open it again.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, ScrollView, RefreshControl } from 'react-native';

import { Text, Icon } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';

import { BadgeScroll } from '../components/BadgeScroll';
import { HowYouEarnGrid } from '../components/HowYouEarnGrid';
import { ImpactStatsRow } from '../components/ImpactStatsRow';
import { PremiumPointsCard } from '../components/PremiumPointsCard';
import { RecentActivityList } from '../components/RecentActivityList';
import { SkeletonLoyaltyScreen } from '../components/SkeletonLoyaltyScreen';
import { StreakCard } from '../components/StreakCard';
import { useLoginStreak } from '../hooks/useLoginStreak';
import { useLoyalty } from '../hooks/useLoyalty';
import { usePrefetchReferralLink } from '../hooks/useReferralLink';
import { ReferralBottomSheet } from '../components/ReferralBottomSheet';
import { WriteReviewSheet } from '../components/WriteReviewSheet';
import { useSocialPostBox } from '../hooks/useSocialPostBox';
import { VotingCard } from '../../voting/components/VotingCard';
import { useActiveVotingCycle } from '../../voting/hooks/useVoting';
import { spacingTokens } from '@/design-system/tokens/spacing';

import type { MainStackParamList } from '@/navigation/types';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

const { base: sp } = spacingTokens;

type LoyaltyScreenProps = NativeStackScreenProps<MainStackParamList, 'Loyalty'>;

/** The most one bag earns: the review and a post (a video) are separate awards. */
function reviewUpToPoints(points: { review: number; video: number } | undefined): number | null {
  return points ? points.review + points.video : null;
}

export const LoyaltyScreen: React.FC<LoyaltyScreenProps> = ({ navigation, route }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const { account, gamification, isLoading, error, refetch } = useLoyalty();
  // "Refer and earn" opens with its link: read while this screen is up.
  const prefetchReferralLink = usePrefetchReferralLink();
  useEffect(() => {
    prefetchReferralLink();
  }, [prefetchReferralLink]);
  const { cycle: votingCycle } = useActiveVotingCycle();
  const votingLive =
    votingCycle !== null &&
    (votingCycle.status === 'ACTIVE' || votingCycle.status === 'BALLOT_OPEN');

  // Fire-and-forget: record daily login streak
  useLoginStreak();

  const [referralSheetVisible, setReferralSheetVisible] = useState(false);
  const [writeReviewVisible, setWriteReviewVisible] = useState(false);
  const { data: socialPostBox } = useSocialPostBox();

  const openWriteReviewParam = route.params?.openWriteReview === true;
  useEffect(() => {
    if (!openWriteReviewParam) return;
    setWriteReviewVisible(true);
    navigation.setParams({ openWriteReview: undefined });
  }, [openWriteReviewParam, navigation]);

  const handleReferPress = useCallback(() => {
    setReferralSheetVisible(true);
  }, []);
  const handleReviewPress = useCallback(() => {
    setWriteReviewVisible(true);
  }, []);
  const closeWriteReview = useCallback(() => {
    setWriteReviewVisible(false);
  }, []);

  const { refreshing, onRefresh } = usePullToRefresh(refetch);

  // Loading state
  if (isLoading && !account) {
    return <SkeletonLoyaltyScreen />;
  }

  // Error state
  if (error && !account) {
    return (
      <View style={[styles.centerContainer, { backgroundColor: theme.colors.background }]}>
        <Icon name='alert-circle-outline' family='Ionicons' size={48} color={theme.colors.error} />
        <Text variant='body.medium' color='secondary' style={styles.errorText}>
          {t('loyalty.loadFailed')}
        </Text>
        <Text
          variant='button'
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
            refreshing={refreshing}
            onRefresh={onRefresh}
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
        <ImpactStatsRow
          totalBagsSaved={account.totalBagsSaved || account.totalOrdersCount}
          impact={account.impact}
        />

        {/* Voting Card — shows only when an active cycle exists */}
        <VotingCard />

        {/* How You Earn */}
        <HowYouEarnGrid
          onReferPress={handleReferPress}
          onReviewPress={handleReviewPress}
          reviewUpTo={reviewUpToPoints(socialPostBox?.points)}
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
