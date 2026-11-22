/**
 * VotingCard
 * Community voting card with glassmorphism design — transparent background,
 * animated neon green border glow.
 *
 * States:
 *   ACTIVE            → community challenge progress bar
 *   BALLOT_OPEN + can vote    → "Vote Now" CTA + "Voting open until 30 June"
 *   BALLOT_OPEN + voted       → checkmark + voted prize name + the closing day
 *   BALLOT_OPEN + not eligible → locked + "Save X more bags and you can still
 *                                vote" (late qualifiers vote) + the closing day
 *   BALLOT_OPEN past its close, or TALLYING → "Counting votes" (the server
 *                                refuses votes from the close; the job that
 *                                moves the status runs later)
 *   COMPLETED (≤7 days)       → Victory Lap: gold glow + confetti
 *   COMPLETED (>7 days)       → Anticipation Hook: teaser card
 *   no cycle / loading        → null
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type DimensionValue,
} from 'react-native';

import { ballotCloseInstant } from '@foodwaste/shared';

import { Icon, Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

import { useActiveVotingCycle } from '../hooks/useVoting';
import {
  useClaimVotingPrize,
  useVotingPrizeStatus,
  votingPrizeToClaimData,
} from '../hooks/useVotingPrize';

import { WinnerCelebrationModal } from '@/features/leaderboard/components/WinnerCelebrationModal';
import { VoteBottomSheet } from './VoteBottomSheet';
import { useBallotClosed } from '../hooks/useBallotClosed';
import { votingOpenUntilDay } from '../utils/votingOpenUntil';
import { useCurrentUser } from '@/features/auth/hooks/useCurrentUser';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

// Colors from design system
const PRIMARY_500 = colorTokens.base.primary[500];
const PRIMARY_300 = colorTokens.base.primary[300];
const PRIMARY_200 = colorTokens.base.primary[200];
const PRIMARY_50 = colorTokens.base.primary[50];
const ACCENT_500 = colorTokens.base.accent[500];
const SUCCESS = colorTokens.base.success[500];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const GOLD = '#B8860B';
const GOLD_BORDER = '#FFD700';

const MS_PER_DAY = 86_400_000;
const VICTORY_LAP_DAYS = 7;

// ── Helpers ──

function getDaysSinceAnnounced(announcedAt: string | null | undefined): number {
  if (!announcedAt) return Infinity;
  return (Date.now() - new Date(announcedAt).getTime()) / MS_PER_DAY;
}

// ── Animated Border Wrapper ──

interface GlowCardProps {
  children: React.ReactNode;
  variant: 'neon' | 'neon-slow' | 'gold' | 'gold-slow' | 'static';
}

const GlowCard: React.FC<GlowCardProps> = ({ children, variant }) => {
  const glowAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (variant === 'static') return;

    const duration =
      variant === 'neon' ? 3000 : variant === 'neon-slow' ? 6000 : variant === 'gold' ? 3000 : 6000;

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(glowAnim, {
          toValue: 1,
          duration: duration / 2,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.timing(glowAnim, {
          toValue: 0,
          duration: duration / 2,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [glowAnim, variant]);

  const isGold = variant === 'gold' || variant === 'gold-slow';
  const baseColor = isGold ? GOLD_BORDER : PRIMARY_300;
  const shadowColor = isGold ? GOLD_BORDER : PRIMARY_200;

  const borderOpacity =
    variant === 'static'
      ? 0.3
      : glowAnim.interpolate({
          inputRange: [0, 1],
          outputRange: isGold
            ? variant === 'gold-slow'
              ? [0.3, 0.6]
              : [0.4, 0.9]
            : variant === 'neon-slow'
              ? [0.4, 0.7]
              : [0.6, 1.0],
        });

  const shadowOpacity =
    variant === 'static'
      ? 0.1
      : glowAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [0.15, 0.4],
        });

  return (
    <Animated.View
      style={[
        styles.card,
        Platform.OS === 'ios' && styles.iosGlowGeometry,
        Platform.OS === 'ios' && {
          shadowColor: shadowColor,
          shadowOpacity: shadowOpacity as unknown as number,
        },
      ]}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          styles.cardBorderOverlay,
          { borderColor: baseColor, opacity: borderOpacity as unknown as number },
        ]}
      />
      {children}
    </Animated.View>
  );
};

// ── Confetti Particle ──

/** The design-system Text, animated: the confetti takes its size from a role. */
const AnimatedText = Animated.createAnimatedComponent(Text);

const ConfettiParticle: React.FC<{ emoji: string; delay: number; left: DimensionValue }> = ({
  emoji,
  delay,
  left,
}) => {
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(anim, {
          toValue: 1,
          duration: 4000,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(anim, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [anim, delay]);

  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [60, -30] });
  const opacity = anim.interpolate({
    inputRange: [0, 0.2, 0.8, 1],
    outputRange: [0, 1, 0.6, 0],
  });
  const rotate = anim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '25deg'] });

  return (
    <AnimatedText
      variant='body.large'
      style={[
        styles.confetti,
        {
          left,
          transform: [{ translateY }, { rotate }],
          opacity,
        },
      ]}
    >
      {emoji}
    </AnimatedText>
  );
};

// ── Main Component ──

export const VotingCard: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { cycle, eligibility, myVote, isLoading } = useActiveVotingCycle();
  const [showVoteSheet, setShowVoteSheet] = useState(false);
  const [showPrizeModal, setShowPrizeModal] = useState(false);

  // Prize hooks — must be declared before any early return (rules-of-hooks).
  // isCompletedCycle uses optional chaining so it's safe when cycle is null.
  const isCompletedCycle = cycle?.status === 'COMPLETED';
  const { data: votingPrize } = useVotingPrizeStatus(isCompletedCycle);
  const claimVotingPrize = useClaimVotingPrize();
  const { user } = useCurrentUser();
  const firstName = user?.firstName ?? '';

  /*
   * Voting stays open until `ballotClosesAt` (the season's end, fixed
   * half-years in Tunis time; an older season without it closes at its end),
   * so the card names the closing day rather than counting hours down.
   * Memoised: the card re-renders on every poll of the active cycle.
   */
  const ballotClosesAt = cycle?.ballotClosesAt;
  const cycleEndDate = cycle?.cycleEndDate;
  const language = i18n.language;
  const openUntil = useMemo(() => {
    const closesAt = ballotCloseInstant({ ballotClosesAt, cycleEndDate });
    const day = votingOpenUntilDay(closesAt?.toISOString(), language);
    return day === null ? null : t('voting.openUntil', { date: day });
  }, [ballotClosesAt, cycleEndDate, language, t]);
  const ballotClosed = useBallotClosed(ballotClosesAt, cycleEndDate);

  if (isLoading || !cycle) return null;
  if (cycle.status === 'ARCHIVED' || cycle.status === 'EXPIRED') return null;

  // ── Phase determination ──
  const isCompleted = cycle.status === 'COMPLETED';
  // Past its close, an open ballot is counted, not offered: the server already
  // refuses the vote, and "Save X more bags and you can still vote" is untrue.
  const isBallotOpen = cycle.status === 'BALLOT_OPEN' && !ballotClosed;
  const isTallying =
    cycle.status === 'TALLYING' || (cycle.status === 'BALLOT_OPEN' && ballotClosed);
  const daysSinceAnnounced = isCompleted ? getDaysSinceAnnounced(cycle.winner?.announcedAt) : 0;
  const isVictoryLap = isCompleted && cycle.winner && daysSinceAnnounced <= VICTORY_LAP_DAYS;
  const isAnticipationHook = isCompleted && !isVictoryLap;

  // ── Victory Lap ──
  if (isVictoryLap) {
    const isPrizeWinner = votingPrize?.isWinner === true;
    const prizeClaimed = votingPrize?.hasClaimed === true;
    const claimData = votingPrize ? votingPrizeToClaimData(votingPrize) : null;

    return (
      <View style={styles.container}>
        <Text
          variant='label.small'
          weight='semibold'
          transform='uppercase'
          style={[styles.sectionLabel, { color: GOLD }]}
        >
          {t('voting.sectionChampion')}
        </Text>
        <GlowCard variant='gold'>
          <View style={styles.confettiContainer} pointerEvents='none'>
            <ConfettiParticle emoji='🎉' delay={0} left='15%' />
            <ConfettiParticle emoji='✨' delay={1200} left='45%' />
            <ConfettiParticle emoji='🎊' delay={2500} left='70%' />
            <ConfettiParticle emoji='✨' delay={3800} left='88%' />
          </View>
          <View style={styles.iconRow}>
            <Text variant='title.large'>🏆</Text>
            <Text variant='cardTitle' style={[styles.headingText, { color: GOLD }]}>
              {t('voting.communityHasSpoken')}
            </Text>
          </View>
          <Text variant='body.medium' style={styles.subText}>
            {cycle.winner?.name
              ? t('voting.wonChampionship', { name: cycle.winner.name })
              : t('voting.winnerAnnounced')}
          </Text>

          {isPrizeWinner && (
            <Pressable
              style={({ pressed }) => [styles.voteButton, pressed && styles.voteButtonPressed]}
              onPress={() => setShowPrizeModal(true)}
              accessibilityRole='button'
              accessibilityLabel={prizeClaimed ? t('voting.viewVoucher') : t('voting.claimPrize')}
              accessibilityHint={t('common.a11yOpensDetailsHint')}
            >
              <Text variant='button' style={styles.voteButtonText}>
                {prizeClaimed ? t('voting.viewVoucher') : t('voting.claimPrize')}
              </Text>
            </Pressable>
          )}
        </GlowCard>

        {/*
         * The celebration modal, not the discount picker. The grand prize is a
         * physical item an admin delivers, so there is no business to choose —
         * asking which restaurant you want your scooter from made no sense.
         */}
        {isPrizeWinner && (
          <WinnerCelebrationModal
            visible={showPrizeModal}
            onClose={() => setShowPrizeModal(false)}
            rank={votingPrize?.rank ?? 0}
            hasClaimed={prizeClaimed}
            claimData={claimData}
            prizeName={votingPrize?.prizeName ?? null}
            onClaim={() => claimVotingPrize.mutate()}
            isClaiming={claimVotingPrize.isPending}
            error={claimVotingPrize.error != null ? claimVotingPrize.error.message : null}
            firstName={firstName}
          />
        )}
      </View>
    );
  }

  // ── Anticipation Hook ──
  if (isAnticipationHook) {
    return (
      <View style={styles.container}>
        <Text
          variant='label.small'
          weight='semibold'
          transform='uppercase'
          style={[styles.sectionLabel, { color: GOLD }]}
        >
          {t('voting.sectionComingSoon')}
        </Text>
        <GlowCard variant='gold-slow'>
          <View style={styles.iconRow}>
            <Text variant='title.large'>🏆</Text>
            <Text variant='cardTitle' style={[styles.headingText, { color: TEXT_PRIMARY }]}>
              {t('voting.nextVoteSoon')}
            </Text>
          </View>
          <Text variant='body.small' style={[styles.subtleText, { color: TEXT_SECONDARY }]}>
            {t('voting.keepSaving')}
          </Text>
        </GlowCard>
      </View>
    );
  }

  // ── Ballot Open: Voted ──
  if (isBallotOpen && myVote) {
    const votedPrizeName =
      cycle.prizes.find(p => p._id === myVote.prizeId)?.name ?? t('voting.yourChoice');
    return (
      <View style={styles.container}>
        <Text
          variant='label.small'
          weight='semibold'
          transform='uppercase'
          style={styles.sectionLabel}
        >
          {t('voting.sectionVote')}
        </Text>
        <GlowCard variant='neon-slow'>
          <View style={styles.iconRow}>
            <Icon name='checkmark-circle' family='Ionicons' size={22} color={SUCCESS} />
            <Text variant='cardTitle' style={[styles.headingText, { color: SUCCESS }]}>
              {t('voting.youVoted')}
            </Text>
          </View>
          <Text variant='body.medium' style={styles.subText}>
            {votedPrizeName}
          </Text>
          {openUntil !== null && (
            <Text variant='body.small' style={styles.subtleText}>
              {openUntil}
            </Text>
          )}
        </GlowCard>
      </View>
    );
  }

  // ── Ballot Open: Vote Now ──
  if (isBallotOpen && eligibility?.canVote) {
    return (
      <View style={styles.container}>
        <Text
          variant='label.small'
          weight='semibold'
          transform='uppercase'
          style={styles.sectionLabel}
        >
          {t('voting.sectionVote')}
        </Text>
        <GlowCard variant='neon'>
          <View style={styles.iconRow}>
            <Text variant='title.large'>🏆</Text>
            <Text variant='cardTitle' style={[styles.headingText, { color: PRIMARY_500 }]}>
              {t('voting.votingLive')}
            </Text>
          </View>
          {openUntil !== null && (
            <Text variant='body.small' style={styles.subtleText}>
              {openUntil}
            </Text>
          )}
          <Pressable
            style={({ pressed }) => [styles.voteButton, pressed && styles.voteButtonPressed]}
            onPress={() => setShowVoteSheet(true)}
            accessibilityRole='button'
            accessibilityLabel={t('voting.voteNow')}
            accessibilityHint={t('common.a11yAppliesActionHint')}
          >
            <Text variant='button' style={styles.voteButtonText}>
              {t('voting.voteNow')}
            </Text>
          </Pressable>
        </GlowCard>

        {showVoteSheet && (
          <VoteBottomSheet
            visible={showVoteSheet}
            onClose={() => setShowVoteSheet(false)}
            prizes={cycle.prizes}
          />
        )}
      </View>
    );
  }

  // ── Ballot Open: Not Eligible ──
  // Eligibility is live: a player who reaches the minimum while voting is open
  // can still vote once, so the copy says so rather than "you are out".
  if (isBallotOpen) {
    const needed =
      (eligibility?.requiredBags ?? cycle.minimumBags) - (eligibility?.userBagsInCycle ?? 0);
    return (
      <View style={styles.container}>
        <Text
          variant='label.small'
          weight='semibold'
          transform='uppercase'
          style={styles.sectionLabel}
        >
          {t('voting.sectionVote')}
        </Text>
        <GlowCard variant='static'>
          <View style={styles.iconRow}>
            <Icon name='lock-closed-outline' family='Ionicons' size={22} color={TEXT_SECONDARY} />
            <Text variant='cardTitle' style={[styles.headingText, { color: TEXT_SECONDARY }]}>
              {t('voting.votingLive')}
            </Text>
          </View>
          {needed > 0 && (
            <Text variant='body.medium' style={styles.subText}>
              {t('voting.saveToStillVote', { count: needed })}
            </Text>
          )}
          {openUntil !== null && (
            <Text variant='body.small' style={styles.subtleText}>
              {openUntil}
            </Text>
          )}
        </GlowCard>
      </View>
    );
  }

  // ── Tallying ──
  if (isTallying) {
    const votedPrizeName = myVote
      ? (cycle.prizes.find(p => p._id === myVote.prizeId)?.name ?? t('voting.yourChoice'))
      : null;
    return (
      <View style={styles.container}>
        <Text
          variant='label.small'
          weight='semibold'
          transform='uppercase'
          style={styles.sectionLabel}
        >
          {t('voting.sectionVote')}
        </Text>
        <GlowCard variant='neon-slow'>
          <View style={styles.iconRow}>
            <Text variant='title.large'>⏳</Text>
            <Text variant='cardTitle' style={styles.headingText}>
              {t('voting.countingVotes')}
            </Text>
          </View>
          {votedPrizeName !== null && (
            <Text variant='body.medium' style={styles.subText}>
              {t('voting.youVotedFor', { prize: votedPrizeName })}
            </Text>
          )}
          <Text variant='body.small' style={styles.subtleText}>
            {t('voting.resultsSoon')}
          </Text>
        </GlowCard>
      </View>
    );
  }

  // ── ACTIVE: Community Challenge ──
  const progress = cycle.seasonBagProgress;
  const target = cycle.seasonBagTarget;
  const ratio = target > 0 ? Math.min(progress / target, 1) : 0;
  const pct = Math.round(ratio * 100);
  const userBags = eligibility?.userBagsInCycle ?? 0;
  const requiredBags = eligibility?.requiredBags ?? cycle.minimumBags;
  const isEligibleAlready = userBags >= requiredBags;

  return (
    <View style={styles.container}>
      <Text
        variant='label.small'
        weight='semibold'
        transform='uppercase'
        style={styles.sectionLabel}
      >
        {t('voting.sectionChallenge')}
      </Text>
      <GlowCard variant='neon'>
        <View style={styles.iconRow}>
          <Text variant='title.large'>🌍</Text>
          <Text variant='cardTitle' style={[styles.headingText, { color: PRIMARY_500 }]}>
            {cycle.name}
          </Text>
        </View>
        <View style={styles.progressTrack}>
          {}
          <View style={[styles.progressFill, { width: `${pct}%` }]} />
        </View>
        <Text variant='body.small' style={styles.subtleText}>
          {t('voting.challengeProgress', {
            progress: progress.toLocaleString(i18n.language),
            target: target.toLocaleString(i18n.language),
            pct,
          })}
        </Text>
        {!isEligibleAlready && (
          <Text variant='body.small' style={styles.eligibilityHint}>
            {t('voting.saveToUnlock', { count: requiredBags - userBags })}
          </Text>
        )}
      </GlowCard>
    </View>
  );
};

VotingCard.displayName = 'VotingCard';

// ── Styles ──

const styles = StyleSheet.create({
  // Fixed geometry of the iOS glow. Only colour and opacity are animated, so
  // only those two need to stay inline.
  iosGlowGeometry: { shadowOffset: { width: 0, height: 0 }, shadowRadius: 15 },
  container: {
    marginBottom: 16,
  },
  sectionLabel: {
    color: PRIMARY_300,
    marginBottom: 10,
    paddingHorizontal: 4,
    textTransform: 'uppercase',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: sp[5],
    position: 'relative',
    overflow: 'hidden',
  },
  cardBorderOverlay: {
    borderRadius: 16,
    borderWidth: 1.5,
  },
  iconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headingText: {
    color: TEXT_PRIMARY,
    flex: 1,
  },
  subText: {
    color: TEXT_PRIMARY,
    marginTop: 4,
  },
  subtleText: {
    color: TEXT_SECONDARY,
    fontStyle: 'italic',
    marginTop: 4,
  },
  eligibilityHint: {
    color: TEXT_SECONDARY,
    fontStyle: 'italic',
    marginTop: 4,
  },
  // Progress bar
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: PRIMARY_50,
    overflow: 'hidden',
    marginTop: sp[3],
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: PRIMARY_300,
  },
  // Vote button
  voteButton: {
    backgroundColor: ACCENT_500,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 28,
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: sp[3],
    ...Platform.select({
      ios: {
        shadowColor: ACCENT_500,
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 0.35,
        shadowRadius: 12,
      },
      android: { elevation: 4 },
    }),
  },
  voteButtonPressed: {
    transform: [{ scale: 0.96 }],
  },
  voteButtonText: {
    color: '#FFFFFF',
  },
  // Confetti
  confettiContainer: {
    ...StyleSheet.absoluteFill,
    overflow: 'hidden',
  },
  confetti: {
    position: 'absolute',
    bottom: 0,
  },
});
