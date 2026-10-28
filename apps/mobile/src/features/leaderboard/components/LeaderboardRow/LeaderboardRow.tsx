/**
 * LeaderboardRow — one entry in the ranked list.
 *
 * Memoised: the list re-renders on scroll and on every countdown tick, while an
 * individual row's data changes only when the leaderboard refetches.
 *
 * Ranks 1-3 carry the podium's own metals — gold, silver, bronze — taken from
 * the same palette constants the podium uses, so the two cannot drift into
 * disagreeing about who is second. A number alone never communicated that the
 * top three are the ones who actually win; the colour, plus the rule the screen
 * draws under rank 3, is what does.
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';

import { getBadgeTitleKey } from '@/features/loyalty/constants/badges';

import { UserAvatar } from '../UserAvatar';

import {
  BG_GOLD_CARD,
  BORDER_CARD_LIGHT,
  BRONZE,
  BRONZE_BORDER,
  BRONZE_TINT,
  CHAMPION_GOLD,
  GOLD_10,
  GOLD_45,
  GOLD_INK,
  SILVER,
  SILVER_BORDER,
  SILVER_TINT,
  SURFACE,
  TEXT_MUTED,
  TEXT_PRIMARY,
  TEXT_TERTIARY,
} from '../../constants/palette';
import { leaderboardName } from '../../utils/leaderboardName';
import { DEFAULT_PRIZE_RANKS } from '../../utils/prizeTiers';

import type { LeaderboardEntry } from '../../types/leaderboard.types';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius } = spacingTokens;

const AVATAR_SIZE = 36;

/**
 * Place → its metal. Only the three winning places appear here; everything else
 * falls through to the neutral row, which is the point.
 */
const MEDAL: Record<number, { chip: string; bg: string; border: string }> = {
  1: { chip: CHAMPION_GOLD, bg: BG_GOLD_CARD, border: GOLD_45 },
  2: { chip: SILVER, bg: SILVER_TINT, border: SILVER_BORDER },
  3: { chip: BRONZE, bg: BRONZE_TINT, border: BRONZE_BORDER },
};

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    marginHorizontal: sp[5],
    marginBottom: sp.sm,
    borderRadius: radius.lg,
    backgroundColor: SURFACE,
    borderWidth: 1,
    borderColor: BORDER_CARD_LIGHT,
  },
  /** The viewer's own row, whatever their rank. */
  rowMe: { borderColor: GOLD_45, borderWidth: 1.5 },

  rankChip: {
    width: 28,
    height: 28,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BORDER_CARD_LIGHT,
  },
  rankNum: { color: TEXT_MUTED },
  rankNumMedal: { color: SURFACE },

  nameCol: { flex: 1, minWidth: 0 },
  fullName: { color: TEXT_PRIMARY },
  /**
   * Finding yourself in a long list is the row's second job. The border alone
   * is too quiet for that at a glance, so the name carries the accent too.
   */
  /** Set in bold too, through the Text atom's `weight`. */
  fullNameMe: { color: GOLD_INK },
  badgeLabel: { color: TEXT_TERTIARY, marginTop: 1 },

  /**
   * Would win the grand prize if the season closed now (`prizeNow`): a word,
   * never colour alone, and no icon so the row keeps its module graph shallow. The viewer's own outline chip says how
   * many bags they still need (concept D).
   */
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp.xs,
    paddingHorizontal: sp.sm,
    paddingVertical: 2,
    borderRadius: radius.full,
    borderWidth: 1,
  },
  chipPrize: { backgroundColor: GOLD_10, borderColor: GOLD_45 },
  chipBags: { borderColor: BORDER_CARD_LIGHT },
  chipTxt: {},
  chipTxtPrize: { color: GOLD_INK },
  chipTxtBags: { color: TEXT_MUTED },

  ptsText: { color: TEXT_PRIMARY },
  ptsTextChampion: { color: CHAMPION_GOLD },
});

export interface LeaderboardRowProps {
  entry: LeaderboardEntry;
  /** How many top ranks win the grand prize this season. */
  prizeRanks?: number;
  /**
   * Bags the viewer still needs for the grand prize: shown on their own row
   * only, while above 0. Null on every other row.
   */
  bagsToQualify?: number | null;
}

const LeaderboardRowComponent: React.FC<LeaderboardRowProps> = ({
  entry,
  prizeRanks = DEFAULT_PRIZE_RANKS,
  bagsToQualify = null,
}) => {
  const { t, i18n } = useTranslation();
  // A known badge type is shown in the reader's language; an unknown one (added
  // server-side first) falls back to the name the server sent.
  const badgeTitleKey = getBadgeTitleKey(entry.currentBadgeType);
  // Rank-based only: after a season that fell short the top ranks keep this
  // styling, because it marks position, not a prize entitlement — the tier
  // cards are what state what is actually won.
  const medal = entry.rank <= prizeRanks ? MEDAL[entry.rank] : undefined;
  const name = leaderboardName(entry, t);

  return (
    <View
      style={[
        styles.row,
        medal != null && { backgroundColor: medal.bg, borderColor: medal.border },
        entry.isCurrentUser && styles.rowMe,
      ]}
    >
      <View style={[styles.rankChip, medal != null && { backgroundColor: medal.chip }]}>
        <Text variant='number' style={[styles.rankNum, medal != null && styles.rankNumMedal]}>
          {entry.rank}
        </Text>
      </View>

      <UserAvatar
        uri={entry.profileImage}
        firstName={name.firstName}
        lastName={name.lastName}
        size={AVATAR_SIZE}
      />

      <View style={styles.nameCol}>
        <Text
          variant='cardTitle'
          {...(entry.isCurrentUser ? { weight: 'bold' as const } : {})}
          style={[styles.fullName, entry.isCurrentUser && styles.fullNameMe]}
          numberOfLines={1}
        >
          {name.firstName} {name.lastName}
        </Text>
        {entry.currentBadge != null && (
          <Text variant='body.small' style={styles.badgeLabel} numberOfLines={1}>
            {badgeTitleKey != null ? t(badgeTitleKey) : entry.currentBadge}
          </Text>
        )}
      </View>

      {entry.prizeNow === true && (
        <View
          style={[styles.chip, styles.chipPrize]}
          accessible
          accessibilityLabel={t('leaderboard.a11yPrizeChip')}
          accessibilityHint={t('leaderboard.a11yPrizeChipHint')}
          testID='leaderboard-row-prize-chip'
        >
          <Text variant='label.small' weight='bold' style={[styles.chipTxt, styles.chipTxtPrize]}>
            {t('leaderboard.prizeChip')}
          </Text>
        </View>
      )}
      {entry.isCurrentUser && bagsToQualify !== null && bagsToQualify > 0 && (
        <View style={[styles.chip, styles.chipBags]} testID='leaderboard-row-bags-chip'>
          <Text variant='label.small' weight='bold' style={[styles.chipTxt, styles.chipTxtBags]}>
            {t('leaderboard.bagsToGoChip', { count: bagsToQualify })}
          </Text>
        </View>
      )}

      <Text variant='number' style={[styles.ptsText, entry.rank === 1 && styles.ptsTextChampion]}>
        {t('leaderboard.pointsCompact', {
          count: entry.totalPoints,
          formatted: entry.totalPoints.toLocaleString(i18n.language),
        })}
      </Text>
    </View>
  );
};

export const LeaderboardRow = memo(LeaderboardRowComponent);
LeaderboardRow.displayName = 'LeaderboardRow';
