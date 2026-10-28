/**
 * LeaderboardScreen — Grand Prize Community Challenge
 *
 * Layout (cream ground, dark hero):
 *  Block 1: Grand Prize hero card — trophy, countdown, end date
 *  Block 2: Prize tier cards (grand prize / discount) with "your tier" marker
 *  Block 3: Top 3 podium (order: 3, 1, 2 — champion centre)
 *  Block 4: Ranked list, the winning band named above it and a rule beneath
 *           the last winning place
 *
 * The screen was a dark surface until the 2026-09-02 redesign. The two dark
 * cards that remain — the hero and the countdown inside it — are the reason
 * `constants/palette.ts` still carries its dark-ground values.
 */

import { resolveSeasonDiscountPercent } from '@foodwaste/shared';
import { FlashList } from '@shopify/flash-list';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Pressable } from 'react-native';

import { SkeletonLeaderboardScreen } from '../components/SkeletonLeaderboardScreen';

import { Icon, Text } from '@/design-system/components/atoms';
import { useMonthlyBagGoal } from '@/features/home/hooks/useMonthlyBagGoal';
import { useLoyaltyAccount } from '@/features/loyalty/hooks/useLoyalty';
import { useUserProfile } from '@/hooks/useUserProfile';

import { DiscountClaimModal } from '../components/DiscountClaimModal';
import { FloatingPositionBar } from '../components/FloatingPositionBar';
import { LeaderboardListFooter } from '../components/LeaderboardListFooter';
import { PrivacyConsentModal } from '../components/PrivacyConsentModal';
import { WinnerCelebrationModal } from '../components/WinnerCelebrationModal';
import { LeaderboardRow } from '../components/LeaderboardRow';
import { ChallengeHeader } from '../components/ChallengeHeader';
import { PodiumTop3 } from '../components/PodiumTop3';
import { PrizeTierCards } from '../components/PrizeTierCards';
import { PrizeInfoModal } from '../components/PrizeInfoModal';
import { SeasonLockCard } from '../components/SeasonLockCard';
import { SpotLockedInModal } from '../components/SpotLockedInModal';
import { useLeaderboard } from '../hooks/useLeaderboard';
import { useUserRowTracking } from '../hooks/useUserRowTracking';
import { usePrizeClaimStatus, useClaimDiscount } from '../hooks/usePrizeClaim';
import { useMarkLockedInSeen, useSeasonProgress } from '../hooks/useSeasonProgress';
import { shouldShowLockedIn } from '../utils/seasonLock';
import {
  useVotingPrizeStatus,
  useClaimVotingPrize,
  votingPrizeToClaimData,
} from '@/features/voting/hooks/useVotingPrize';
import { useActiveVotingCycle } from '@/features/voting/hooks/useVoting';
import { getBallotPrizeRows, getGrandPrizePresentation } from '../utils/prizePresentation';
import {
  BG_CREAM,
  CHAMPION_GOLD,
  DIVIDER,
  GOLD_06,
  GOLD_15,
  GOLD_INK,
  TEXT_MUTED,
  TEXT_PRIMARY,
} from '../constants/palette';
import { getUserTier, tierForEligiblePrize } from '../utils/prizeTiers';

import type { LeaderboardEntry, LeaderboardNeighborhoodEntry } from '../types/leaderboard.types';
import type { MainStackNavigationProp } from '@/navigation/types';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

/**
 * Frozen empty fallback. An inline empty array would hand
 * LeaderboardListFooter a new identity every render and defeat its memo.
 */
const NO_ENTRIES: LeaderboardNeighborhoodEntry[] = [];

// ─── Main screen ─────────────────────────────────────────────────────────────
interface Props {
  navigation: MainStackNavigationProp;
}

export const LeaderboardScreen: React.FC<Props> = ({ navigation }) => {
  const { t, i18n } = useTranslation();
  const { user } = useUserProfile();
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useLeaderboard();
  const { data: goal } = useMonthlyBagGoal();

  const challengeEnded = goal?.endDate ? new Date(goal.endDate).getTime() <= Date.now() : false;
  /*
   * Names the prize the community voted for, so the celebration says "Electric
   * Scooter" rather than assuming a phone. Gated on the challenge having ended
   * — there is no prize to name before then, and this must not add a request
   * to the normal leaderboard load.
   */
  const { data: votingPrize } = useVotingPrizeStatus(challengeEnded);
  // The single grand-prize path, shared with the voting card. The leaderboard
  // used to POST /loyalty/prize-claim/smartphone, so a top-ranked user could
  // claim the same season twice — once from each screen.
  const claimGrandPrize = useClaimVotingPrize();
  const claimDiscount = useClaimDiscount();

  /**
   * The season's ballot: which prize it elected, and everything that was on it.
   *
   * Not gated on `challengeEnded` like the claim status above, because the tier
   * card and the info modal have to be right for the whole season — someone
   * asking what they can win on day two is exactly who this is for. The cycle is
   * already fetched by the voting screen, so React Query serves it from cache.
   */
  const {
    cycle: activeCycle,
    hasLoaded: seasonKnown,
    isLoading: seasonLoading,
    refetch: refetchSeason,
  } = useActiveVotingCycle();
  /*
   * Two seasons can be on the wire: the one running (the live cycle, live only
   * until it closes) and the latest closed one (the claim status). The tier
   * cards, the prize info sheet and the discount-band rule describe the season
   * in play: the running one, else the closed one. The claim status describes
   * the closed season only, and sends `recipientCount: null` when no season
   * has closed yet, so it must never stand in for a running season.
   *
   * With no season running it is asked for whatever the monthly challenge's
   * end date says (that date is not the voting season's), and until it has
   * named a closed season nothing is projected: it is loading (the skeleton),
   * failed (the retry), or no season has closed (the no-season state).
   */
  const seasonRunning = activeCycle !== null;
  const closedSeasonWanted = seasonKnown && !seasonRunning;
  const {
    data: claimStatus,
    isLoading: claimLoading,
    isError: claimFailed,
    refetch: refetchClaim,
  } = usePrizeClaimStatus(challengeEnded || closedSeasonWanted);
  const closedRanks = closedSeasonWanted ? (claimStatus?.recipientCount ?? null) : null;
  // The prize section states a cutoff, a tier or a percent only for a season it knows.
  const prizesKnown = seasonRunning || closedRanks !== null;
  const noSeason = closedSeasonWanted && claimStatus !== undefined && closedRanks === null;
  const grandPrize = useMemo(
    () => getGrandPrizePresentation(activeCycle, i18n.language),
    [activeCycle, i18n.language],
  );
  const ballotPrizes = useMemo(
    () => getBallotPrizeRows(activeCycle, i18n.language),
    [activeCycle, i18n.language],
  );

  /*
   * The race for the running season's grand prize (concept D): bags against
   * the season's minimum, and whether the rank would win. Asked only while a
   * season runs; the closed season speaks through the claim status.
   */
  const {
    data: progressData,
    isLoading: progressLoading,
    isError: progressFailed,
    refetch: refetchProgress,
  } = useSeasonProgress(seasonRunning);
  // A disabled query keeps its last data: a closed season's progress must
  // not drive the chip or the sheet.
  const seasonProgress = seasonRunning ? progressData : undefined;
  const markLockedInSeen = useMarkLockedInSeen();
  // A number or null, so renderItem and the rows keep a stable input.
  const bagsToQualify =
    seasonProgress && !seasonProgress.qualified ? seasonProgress.bagsToQualify : null;
  // The rule the info sheet states, from the season in play only.
  const seasonRule = useMemo(
    () =>
      activeCycle
        ? {
            minimumBags: activeCycle.minimumBags,
            startsAt: activeCycle.cycleStartDate,
            endsAt: activeCycle.cycleEndDate,
          }
        : undefined,
    [activeCycle],
  );

  const firstName = user?.firstName ?? '';

  const allEntries = useMemo(() => data?.pages.flatMap(p => p.entries) ?? [], [data]);

  // Consent gate
  const hasSetConsent = data?.pages[0]?.hasSetConsent ?? true;
  const [consentModalVisible, setConsentModalVisible] = useState(false);
  const consentChecked = useRef(false);

  useEffect(() => {
    if (!isLoading && !consentChecked.current) {
      consentChecked.current = true;
      if (!hasSetConsent) setConsentModalVisible(true);
    }
  }, [isLoading, hasSetConsent]);

  const userEntry = useMemo(
    () => data?.pages[0]?.currentUserEntry ?? allEntries.find(e => e.isCurrentUser) ?? null,
    [data, allEntries],
  );
  // The bag count the server's prize rule reads; null until it has loaded.
  const { data: loyaltyAccount } = useLoyaltyAccount();
  const totalBagsSaved = loyaltyAccount?.totalBagsSaved ?? null;

  /*
   * Until GET /voting/active has answered, `activeCycle` is null whether or
   * not a season runs, so the prize section shows its loading or error state
   * (`seasonKnown`) rather than the closed season's values.
   */
  const prizeRanks = seasonRunning ? activeCycle.recipientCount : (closedRanks ?? 0);
  // Medals and the winning rule follow the cutoff only once it is known.
  const rowPrizeRanks = prizesKnown ? prizeRanks : 0;
  /*
   * Where winning stops. The grand prize goes to the first qualified ranks,
   * so while a season runs and the server names who is in line (`prizeNow`),
   * a qualified player below rank N can be one of them: the rule is drawn
   * after the last row in line, never above it.
   */
  const cutAfterRank = useMemo(
    () =>
      allEntries.reduce(
        (last, entry) => (entry.prizeNow === true && entry.rank > last ? entry.rank : last),
        prizeRanks,
      ),
    [allEntries, prizeRanks],
  );
  /*
   * After the close the server has decided, on the rank the season froze at:
   * `eligiblePrizeType` is the grand prize only when the season elected one
   * (`hasGrandPrize`), and null for an account it does not rank. While a
   * season runs, the live rank projects the tier, assuming a prize will be
   * elected; an account with 0 points, or with points and no bag saved, is on
   * no tier at all.
   */
  const userTier = seasonRunning
    ? getUserTier(userEntry, prizeRanks, totalBagsSaved)
    : tierForEligiblePrize(claimStatus?.eligiblePrizeType ?? null);

  const [showPrizeModal, setShowPrizeModal] = useState(false);
  const [showWinnerModal, setShowWinnerModal] = useState(false);
  const [showDiscountModal, setShowDiscountModal] = useState(false);

  const [debugWinner, setDebugWinner] = useState(false);
  const [debugWinnerClaimed, setDebugWinnerClaimed] = useState(false);
  const [debugDiscount, setDebugDiscount] = useState(false);
  const [debugDiscountClaimed, setDebugDiscountClaimed] = useState(false);
  const prizeModalShown = useRef(false);
  // Closed in this visit: the sheet stays shut even if marking it seen failed.
  const [lockedInDismissed, setLockedInDismissed] = useState(false);

  useEffect(() => {
    if (!challengeEnded || !claimStatus || prizeModalShown.current) return;
    if (claimStatus.hasClaimed) return;
    prizeModalShown.current = true;
    /*
     * Both values mean "you are in the top ranks". `smartphone` is the legacy
     * spelling still returned by the bag-goal endpoint; `grand_prize` is what
     * the voting path writes. Accepting both keeps the modal working while the
     * two prize paths are consolidated.
     */
    if (
      claimStatus.eligiblePrizeType === 'grand_prize' ||
      // Legacy spelling, still on claims written before the paths merged.
      claimStatus.eligiblePrizeType === 'smartphone'
    ) {
      setShowWinnerModal(true);
    } else if (claimStatus.eligiblePrizeType === 'discount') {
      setShowDiscountModal(true);
    }
  }, [challengeEnded, claimStatus]);

  /*
   * The percent of the season in play (see above), else 10 (an API older than
   * the field sends none). A number, so the memoised children and renderItem
   * below keep a stable input. The closed season's claim reads the claim
   * status's own percent instead (DiscountClaimModal below).
   */
  const discountPercent = resolveSeasonDiscountPercent(
    seasonRunning ? activeCycle.discountPercent : claimStatus?.discountPercent,
  );
  const grandPrizeClaimed = (claimStatus?.hasClaimed ?? false) || claimGrandPrize.isSuccess;
  const discountClaimed = (claimStatus?.hasClaimed ?? false) || claimDiscount.isSuccess;
  /*
   * The voting endpoint returns a prize *status*, not a claim record. The same
   * helper the voting card uses maps it into the shape the modal expects.
   */
  const grandPrizeClaimData =
    claimStatus?.claim ??
    (claimGrandPrize.data ? votingPrizeToClaimData(claimGrandPrize.data) : null);
  const discountClaimData = claimStatus?.claim ?? claimDiscount.data ?? null;

  /*
   * The one-time "spot locked in" sheet. Waits for every other sheet so two
   * never stack; the server remembers it was shown, for every device.
   */
  const showLockedIn =
    !lockedInDismissed &&
    shouldShowLockedIn(seasonProgress) &&
    !consentModalVisible &&
    !showWinnerModal &&
    !showDiscountModal &&
    !showPrizeModal;
  const { mutate: markSeen } = markLockedInSeen;
  const lockedInCycleId = seasonProgress?.cycleId ?? null;
  const closeLockedIn = useCallback(() => {
    setLockedInDismissed(true);
    if (lockedInCycleId !== null) markSeen(lockedInCycleId);
  }, [markSeen, lockedInCycleId]);

  const openPrizeModal = useCallback(() => setShowPrizeModal(true), []);
  const closePrizeModal = useCallback(() => setShowPrizeModal(false), []);

  /*
   * The info button lives in the navigation header rather than in the hero
   * card, because the trophy now occupies the card's top-right corner where it
   * used to sit. The header is already rendered for this screen and already
   * follows the theme, so this is the button's natural home.
   */
  useLayoutEffect(() => {
    navigation.setOptions({
      // No sheet until the season is known: it would print a guessed percent.
      headerRight: () =>
        prizesKnown ? (
          <Pressable
            style={styles.headerBtn}
            hitSlop={8}
            onPress={openPrizeModal}
            accessibilityRole='button'
            accessibilityLabel={t('leaderboard.a11yShowPrizeInfo')}
            accessibilityHint={t('common.a11yOpensDetailsHint')}
            testID='leaderboard-info-button'
          >
            <Icon
              name='information-circle-outline'
              family='Ionicons'
              size={24}
              color={TEXT_PRIMARY}
            />
          </Pressable>
        ) : null,
    });
  }, [navigation, openPrizeModal, prizesKnown, t]);

  const handleRetry = useCallback(() => {
    refetch().catch(() => undefined);
  }, [refetch]);
  const handleSeasonRetry = useCallback(() => {
    refetchSeason().catch(() => undefined);
  }, [refetchSeason]);
  const handleClaimRetry = useCallback(() => {
    refetchClaim().catch(() => undefined);
  }, [refetchClaim]);
  const handleFindBag = useCallback(() => navigation.navigate('Search'), [navigation]);
  const handleProgressRetry = useCallback(() => {
    refetchProgress().catch(() => undefined);
  }, [refetchProgress]);

  // The season loading is part of the first paint: the prize section needs it,
  // and the closed season's claim status when no season runs.
  const showSkeleton =
    isLoading || (!seasonKnown && seasonLoading) || (closedSeasonWanted && claimLoading);
  const seasonFailed = !seasonKnown && !seasonLoading;
  const claimStatusFailed = closedSeasonWanted && claimFailed && claimStatus === undefined;
  const handleViewMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage().catch(() => undefined);
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const {
    listRef,
    showFloatingBar,
    userIsInList,
    neighborhoodEnabled,
    neighborhoodEntries,
    neighborhoodLoading,
    onViewableItemsChanged,
    viewabilityConfig,
    handleFloatingBarPress,
  } = useUserRowTracking({ allEntries, userEntry, isLoading });

  const keyExtractor = useCallback((item: LeaderboardEntry) => item.userId, []);
  const renderItem = useCallback(
    ({ item }: { item: LeaderboardEntry }) => (
      <>
        {/*
         * The rule that says where winning stops. Drawn before the first row
         * that wins nothing, so it reads as a boundary rather than a heading,
         * and it names what the ranks below it do get — the medals alone say
         * "these three are special" without saying what the others receive.
         */}
        {prizesKnown && item.rank === cutAfterRank + 1 && (
          <View style={styles.cutline}>
            <View style={styles.cutlineRule} />
            <Text variant='label.medium' weight='bold' style={styles.cutlineText}>
              {t('leaderboard.discountBand', { rank: item.rank, percent: discountPercent })}
            </Text>
            <View style={styles.cutlineRule} />
          </View>
        )}
        <LeaderboardRow entry={item} prizeRanks={rowPrizeRanks} bagsToQualify={bagsToQualify} />
      </>
    ),
    // The medals follow the season's real winner count (rowPrizeRanks), the rule
    // the last row in line for the prize (cutAfterRank), never the module default.
    [prizesKnown, cutAfterRank, rowPrizeRanks, discountPercent, bagsToQualify, t],
  );

  /*
   * Nobody on the board yet (a new season, or a new platform): the "nothing
   * yet" empty, so it says how to get on it. Not shown while the board failed,
   * which has its own retry above.
   */
  const ListEmpty = useMemo(
    () =>
      isError ? null : (
        <View style={styles.emptyState}>
          <Icon name='trophy-outline' family='Ionicons' size={48} color={TEXT_MUTED} />
          <Text variant='cardTitle' style={styles.emptyTitle}>
            {t('leaderboard.emptyTitle')}
          </Text>
          <Text variant='body.medium' style={styles.emptyBody}>
            {t('leaderboard.emptyBody')}
          </Text>
          <Pressable style={styles.emptyCta} onPress={handleFindBag} accessibilityRole='button'>
            <Text variant='button' style={styles.emptyCtaTxt}>
              {t('leaderboard.emptyCta')}
            </Text>
          </Pressable>
        </View>
      ),
    [isError, handleFindBag, t],
  );

  // ── List header ────────────────────────────────────────────────────────────
  const ListHeader = useMemo(
    () => (
      <View>
        <ChallengeHeader endDate={goal?.endDate} />

        {prizesKnown && (
          <PrizeTierCards
            userTier={userTier}
            prizeRanks={prizeRanks}
            discountPercent={discountPercent}
            grandPrize={grandPrize}
          />
        )}
        {seasonRunning && (
          <SeasonLockCard
            progress={seasonProgress}
            isLoading={progressLoading}
            isError={progressFailed}
            onRetry={handleProgressRetry}
            onFindBag={handleFindBag}
          />
        )}
        {(seasonFailed || claimStatusFailed) && (
          <Pressable
            style={styles.centerState}
            onPress={seasonFailed ? handleSeasonRetry : handleClaimRetry}
            accessibilityRole='button'
          >
            <Icon name='refresh-outline' family='Ionicons' size={28} color={TEXT_MUTED} />
            <Text variant='body.medium' style={styles.errorText}>
              {t('leaderboard.prizesLoadError')}
            </Text>
          </Pressable>
        )}
        {noSeason && (
          <View style={styles.emptyState}>
            <Icon name='trophy-outline' family='Ionicons' size={48} color={TEXT_MUTED} />
            <Text variant='cardTitle' style={styles.emptyTitle}>
              {t('leaderboard.noSeasonTitle')}
            </Text>
            <Text variant='body.medium' style={styles.emptyBody}>
              {t('leaderboard.noSeasonBody')}
            </Text>
          </View>
        )}

        {/* Block 3: Podium */}
        {allEntries.length >= 2 && <PodiumTop3 entries={allEntries} />}

        {/* Section header for list */}
        <View style={styles.listHeader}>
          <Text variant='sectionTitle' style={styles.listTitle}>
            {t('leaderboard.rankings')}
          </Text>
          <Text variant='label.medium' weight='semibold' style={styles.listMeta}>
            {t('leaderboard.participantCount', {
              count: data?.pages[0]?.total ?? allEntries.length,
            })}
          </Text>
        </View>

        {/* Names the winning band before the first row, so the medals below
            are read as a prize tier rather than as decoration. */}
        {prizesKnown && allEntries.length > 0 && (
          <Text variant='badge' style={styles.winBand}>
            {t('leaderboard.winningBand', { count: prizeRanks })}
          </Text>
        )}

        {/* Error state */}
        {isError && (
          <Pressable style={styles.centerState} onPress={handleRetry} accessibilityRole='button'>
            <Icon name='refresh-outline' family='Ionicons' size={28} color={TEXT_MUTED} />
            <Text variant='body.medium' style={styles.errorText}>
              {t('leaderboard.tapToRetry')}
            </Text>
          </Pressable>
        )}
      </View>
    ),
    [
      allEntries,
      goal?.endDate,
      isError,
      handleRetry,
      prizesKnown,
      seasonFailed,
      claimStatusFailed,
      noSeason,
      handleSeasonRetry,
      handleClaimRetry,
      userTier,
      prizeRanks,
      discountPercent,
      grandPrize,
      seasonRunning,
      seasonProgress,
      progressLoading,
      progressFailed,
      handleProgressRetry,
      handleFindBag,
      data,
      t,
    ],
  );

  return (
    <View style={styles.container}>
      <PrivacyConsentModal
        visible={consentModalVisible}
        onConsentSaved={() => setConsentModalVisible(false)}
      />
      <PrizeInfoModal
        visible={showPrizeModal}
        onClose={closePrizeModal}
        daysLeft={
          goal?.endDate
            ? Math.max(0, Math.ceil((new Date(goal.endDate).getTime() - Date.now()) / 86_400_000))
            : null
        }
        prizeRanks={prizeRanks}
        discountPercent={discountPercent}
        grandPrize={grandPrize}
        ballotPrizes={ballotPrizes}
        seasonRule={seasonRule}
      />
      <SpotLockedInModal
        visible={showLockedIn}
        onClose={closeLockedIn}
        recipientCount={seasonProgress?.recipientCount ?? prizeRanks}
      />
      <WinnerCelebrationModal
        visible={showWinnerModal}
        onClose={() => setShowWinnerModal(false)}
        rank={claimStatus?.rank ?? 0}
        hasClaimed={grandPrizeClaimed}
        claimData={grandPrizeClaimData}
        prizeName={votingPrize?.prizeName ?? null}
        onClaim={() => claimGrandPrize.mutate()}
        isClaiming={claimGrandPrize.isPending}
        error={claimGrandPrize.error instanceof Error ? claimGrandPrize.error.message : null}
        firstName={firstName}
      />
      <DiscountClaimModal
        visible={showDiscountModal}
        onClose={() => setShowDiscountModal(false)}
        rank={claimStatus?.rank ?? 0}
        hasClaimed={discountClaimed}
        claimData={discountClaimData}
        onClaim={(establishmentId: string) => claimDiscount.mutate(establishmentId)}
        isClaiming={claimDiscount.isPending}
        error={claimDiscount.error instanceof Error ? claimDiscount.error.message : null}
        firstName={firstName}
        discountPercent={claimStatus?.discountPercent}
        grandPrizeMiss={claimStatus?.grandPrizeMiss}
      />
      {__DEV__ && (
        <>
          <WinnerCelebrationModal
            visible={debugWinner}
            onClose={() => {
              setDebugWinner(false);
              setDebugWinnerClaimed(false);
            }}
            rank={2}
            hasClaimed={debugWinnerClaimed}
            claimData={
              debugWinnerClaimed
                ? {
                    id: 'debug',
                    userId: 'debug',
                    prizeType: 'smartphone' as never,
                    status: 'pending' as never,
                    rank: 2,
                    totalPoints: 4200,
                    cycleNumber: 1,
                    createdAt: new Date().toISOString(),
                  }
                : null
            }
            onClaim={() => setDebugWinnerClaimed(true)}
            isClaiming={false}
            error={null}
            firstName={firstName || 'Salem'}
          />
          <DiscountClaimModal
            visible={debugDiscount}
            onClose={() => {
              setDebugDiscount(false);
              setDebugDiscountClaimed(false);
            }}
            rank={8}
            hasClaimed={debugDiscountClaimed}
            claimData={
              debugDiscountClaimed
                ? {
                    id: 'debug',
                    userId: 'debug',
                    prizeType: 'discount' as never,
                    status: 'pending' as never,
                    rank: 8,
                    totalPoints: 1200,
                    cycleNumber: 1,
                    establishmentName: 'Selected Business',
                    createdAt: new Date().toISOString(),
                  }
                : null
            }
            onClaim={() => setDebugDiscountClaimed(true)}
            isClaiming={false}
            error={null}
            firstName={firstName || 'Salem'}
          />
        </>
      )}
      <FlashList
        ref={listRef}
        data={allEntries}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        estimatedItemSize={56}
        ListHeaderComponent={showSkeleton ? undefined : ListHeader}
        ListEmptyComponent={showSkeleton ? undefined : ListEmpty}
        ListFooterComponent={
          showSkeleton ? undefined : (
            <LeaderboardListFooter
              isFetchingNextPage={isFetchingNextPage}
              hasNextPage={hasNextPage === true}
              onViewMore={handleViewMore}
              showNeighborhood={neighborhoodEnabled}
              neighborhoodEntries={neighborhoodEntries?.entries ?? NO_ENTRIES}
              neighborhoodLoading={neighborhoodLoading}
            />
          )
        }
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.listContent}
        onViewableItemsChanged={userIsInList ? onViewableItemsChanged : undefined}
        viewabilityConfig={userIsInList ? viewabilityConfig : undefined}
      />
      {showSkeleton && (
        <View style={styles.skeletonOverlay}>
          <SkeletonLeaderboardScreen />
        </View>
      )}
      {showFloatingBar && userEntry != null && (
        <FloatingPositionBar
          entry={userEntry}
          visible={showFloatingBar}
          onPress={handleFloatingBarPress}
        />
      )}
    </View>
  );
};

// ─── Styles ──────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG_CREAM },
  skeletonOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: BG_CREAM,
  },
  listContent: { paddingBottom: 80 },
  /**
   * A full 44x44 box rather than a smaller one propped up by hitSlop. The
   * button this replaces was 36x36 + hitSlop, which met the target only because
   * of the slop; sizing the box itself means the visual and the tappable area
   * are the same thing.
   */
  headerBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: sp.sm,
  },

  // ── Block 4: List ──
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: sp[5],
    marginBottom: sp[3],
    marginTop: sp.xs,
  },
  listTitle: { color: TEXT_PRIMARY },
  listMeta: { color: TEXT_MUTED },

  winBand: {
    paddingHorizontal: sp[5],
    marginBottom: sp.sm,
    textTransform: 'uppercase',
    color: GOLD_INK,
  },
  cutline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
    paddingHorizontal: sp[5],
    marginTop: sp.xs,
    marginBottom: 10,
  },
  cutlineRule: { flex: 1, height: 1, backgroundColor: DIVIDER },
  cutlineText: { color: TEXT_MUTED },

  // ── States ──
  centerState: { alignItems: 'center', paddingVertical: 40, gap: 8 },
  errorText: { color: TEXT_MUTED, textAlign: 'center' },
  emptyState: {
    alignItems: 'center',
    paddingHorizontal: sp[5],
    paddingVertical: sp.xl,
    gap: sp.sm,
  },
  emptyTitle: { color: TEXT_PRIMARY, textAlign: 'center' },
  emptyBody: { color: TEXT_MUTED, textAlign: 'center' },
  loadMoreSpinner: { alignItems: 'center', paddingVertical: 16 },
  emptyCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    borderRadius: 12,
    paddingVertical: sp[3],
    paddingHorizontal: sp[5],
    marginTop: sp.sm,
    backgroundColor: GOLD_06,
    borderWidth: 1,
    borderColor: GOLD_15,
  },
  emptyCtaTxt: {
    color: CHAMPION_GOLD,
  },
});
