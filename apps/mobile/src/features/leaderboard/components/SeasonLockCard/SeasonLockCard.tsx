/**
 * SeasonLockCard - "Lock in your spot" (concept D, owner 2026-10-26).
 *
 * Tells the player, while a season runs, what the grand prize still needs from
 * them: the season's bag minimum (admin-set, 18 unless set), how many bags they
 * have saved toward it, and whether their rank would win once they reach it.
 * The rule is the server's (`GET /loyalty/season-progress`); this card only
 * words it, so every number in it comes from the season.
 *
 * Renders nothing with no season in play: the screen has its own no-season
 * state. Loading draws a placeholder of the card's height; a failure is a
 * retry row.
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { SkeletonBox, useShimmerAnimation } from '@/design-system/components/atoms/ShimmerBlock';
import { spacingTokens } from '@/design-system/tokens/spacing';

import {
  BG_GOLD_CARD,
  BORDER_CARD_LIGHT,
  CHAMPION_GOLD,
  DISCOUNT_INK,
  GOLD_06,
  GOLD_10,
  GOLD_15,
  GOLD_45,
  GOLD_INK,
  SURFACE,
  TEXT_MUTED,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from '../../constants/palette';
import { bagMeterFill, daysLeftUntil, seasonLockState } from '../../utils/seasonLock';

import type { SeasonProgress } from '../../services/seasonProgressService';

const { base: sp, radius } = spacingTokens;

const CARD_MIN_HEIGHT = 132;

const styles = StyleSheet.create({
  card: {
    marginHorizontal: sp[5],
    marginBottom: sp[3],
    padding: sp.md,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: BORDER_CARD_LIGHT,
    backgroundColor: SURFACE,
    gap: sp.sm,
  },
  cardLocked: { backgroundColor: BG_GOLD_CARD, borderColor: GOLD_45 },
  head: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
  title: { flex: 1, color: TEXT_PRIMARY },
  days: { color: TEXT_MUTED },
  body: { color: TEXT_SECONDARY },
  meterRow: { flexDirection: 'row', alignItems: 'center', gap: sp.sm },
  track: {
    flex: 1,
    height: 8,
    borderRadius: radius.full,
    backgroundColor: GOLD_10,
    overflow: 'hidden',
    // The fill grows from the start edge: right to left in Arabic.
    flexDirection: 'row',
  },
  fill: { height: 8, borderRadius: radius.full, backgroundColor: CHAMPION_GOLD },
  fillDone: { backgroundColor: DISCOUNT_INK },
  meterLabel: { color: GOLD_INK },
  cta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: sp[5],
    marginTop: sp.xs,
    backgroundColor: GOLD_06,
    borderWidth: 1,
    borderColor: GOLD_15,
  },
  ctaTxt: { color: CHAMPION_GOLD },
  placeholder: {
    marginHorizontal: sp[5],
    marginBottom: sp[3],
  },
  retry: {
    marginHorizontal: sp[5],
    marginBottom: sp[3],
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.sm,
  },
  retryTxt: { flex: 1, color: TEXT_MUTED },
});

interface SeasonLockCardProps {
  /** Undefined while loading or after a failure; null with no season in play. */
  progress: SeasonProgress | null | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onFindBag: () => void;
}

const LoadingCard: React.FC = () => {
  const anim = useShimmerAnimation('pulse');
  return (
    <View style={styles.placeholder} testID='season-lock-loading'>
      <SkeletonBox
        animValue={anim}
        width='100%'
        height={CARD_MIN_HEIGHT}
        borderRadius={radius.xl}
      />
    </View>
  );
};

const SeasonLockCardComponent: React.FC<SeasonLockCardProps> = ({
  progress,
  isLoading,
  isError,
  onRetry,
  onFindBag,
}) => {
  const { t } = useTranslation();

  if (progress === undefined) {
    if (isLoading) {
      return <LoadingCard />;
    }
    if (isError) {
      return (
        <Pressable
          style={styles.retry}
          onPress={onRetry}
          accessibilityRole='button'
          testID='season-lock-error'
        >
          <Icon name='refresh-outline' family='Ionicons' size={20} color={TEXT_MUTED} />
          <Text variant='body.small' style={styles.retryTxt}>
            {t('leaderboard.lockLoadError')}
          </Text>
        </Pressable>
      );
    }
    return null;
  }
  if (progress === null) {
    return null;
  }

  const state = seasonLockState(progress);
  const daysLeft = daysLeftUntil(progress.endsAt);
  const fill = bagMeterFill(progress.bagsThisSeason, progress.minimumBags);
  const rank = progress.rank ?? 0;

  const title = {
    firstBag: t('leaderboard.lockTitleFirstBag'),
    locked: t('leaderboard.lockTitleLocked'),
    qualified: t('leaderboard.lockTitleQualified'),
    inZone: t('leaderboard.lockTitleInZone', { rank }),
    qualify: t('leaderboard.lockTitleQualify'),
  }[state];
  const body = {
    firstBag: t('leaderboard.lockBodyFirstBag', { count: progress.minimumBags }),
    locked: t('leaderboard.lockBodyLocked', { rank }),
    qualified: t('leaderboard.lockBodyQualified', { count: progress.recipientCount }),
    inZone: t('leaderboard.lockBodyInZone', { count: progress.bagsToQualify }),
    qualify: t('leaderboard.lockBodyQualify', { count: progress.bagsToQualify }),
  }[state];
  const meterLabel = t('leaderboard.lockMeter', {
    count: progress.minimumBags,
    bags: progress.bagsThisSeason,
  });

  return (
    <View
      style={[styles.card, state === 'locked' && styles.cardLocked]}
      testID={`season-lock-${state}`}
    >
      <View style={styles.head}>
        <Text variant='cardTitle' style={styles.title}>
          {title}
        </Text>
        {daysLeft !== null && (
          <Text variant='label.medium' weight='bold' style={styles.days}>
            {daysLeft === 0
              ? t('leaderboard.lockEndsToday')
              : t('leaderboard.lockDaysLeft', { count: daysLeft })}
          </Text>
        )}
      </View>
      <Text variant='body.small' style={styles.body}>
        {body}
      </Text>
      <View style={styles.meterRow}>
        <View
          style={styles.track}
          accessible
          accessibilityRole='progressbar'
          accessibilityLabel={t('leaderboard.a11yLockMeter')}
          accessibilityHint={t('leaderboard.a11yLockMeterHint')}
          accessibilityValue={{
            min: 0,
            max: progress.minimumBags,
            now: Math.min(progress.bagsThisSeason, progress.minimumBags),
          }}
        >
          <View
            style={[
              styles.fill,
              progress.qualified && styles.fillDone,
              { width: `${fill * 100}%` },
            ]}
          />
        </View>
        <Text variant='label.medium' weight='bold' style={styles.meterLabel}>
          {meterLabel}
        </Text>
      </View>
      {!progress.qualified && (
        <Pressable
          style={styles.cta}
          onPress={onFindBag}
          accessibilityRole='button'
          testID='season-lock-cta'
        >
          <Text variant='button' style={styles.ctaTxt}>
            {t('leaderboard.lockCta')}
          </Text>
        </Pressable>
      )}
    </View>
  );
};

export const SeasonLockCard = memo(SeasonLockCardComponent);
SeasonLockCard.displayName = 'SeasonLockCard';
