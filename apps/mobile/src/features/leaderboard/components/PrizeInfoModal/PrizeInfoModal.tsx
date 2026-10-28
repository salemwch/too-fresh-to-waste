/**
 * PrizeInfoModal — explains how the grand prize works.
 *
 * Keeps a light surface deliberately, unlike the rest of the leaderboard: this
 * is a wall of explanatory text and reads better on white.
 */

import { MIN_BAGS_FOR_DISCOUNT, resolveSeasonDiscountPercent } from '@foodwaste/shared';
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  BG_DARK,
  BORDER_SUBTLE,
  DISCOUNT_TINT,
  HANDLE_GREY,
  OVERLAY,
  PRIMARY,
  SURFACE,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
  TEXT_TERTIARY,
  TEXT_WHITE,
} from '../../constants/palette';
import { DEFAULT_PRIZE_RANKS, firstDiscountRank } from '../../utils/prizeTiers';

import type { GrandPrizePresentation, PrizeRow } from '../../utils/prizePresentation';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { shortDate } from '@/utils/shortDate';

const { base: sp } = spacingTokens;

/** Minimum bottom padding when the device has no home indicator. */
const MIN_BOTTOM_PAD = 24;

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: OVERLAY,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: SURFACE,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 24,
    paddingTop: sp[3],
    maxHeight: '85%',
  },
  scrollContent: { paddingBottom: 16 },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: HANDLE_GREY,
    alignSelf: 'center',
    marginBottom: sp[5],
  },
  title: {
    color: TEXT_PRIMARY,
    marginBottom: sp[3],
  },
  goalRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 16,
  },
  goalDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: PRIMARY,
    marginTop: 6,
  },
  goalTxt: { flex: 1, color: TEXT_SECONDARY },
  goalBold: { color: TEXT_PRIMARY },
  divider: {
    height: 1,
    backgroundColor: BORDER_SUBTLE,
    marginVertical: 16,
  },
  tier: {
    flexDirection: 'row',
    gap: 14,
    marginBottom: 16,
    alignItems: 'flex-start',
  },
  tierIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tierIconPhone: { backgroundColor: `${PRIMARY}12` },
  tierIconDiscount: { backgroundColor: DISCOUNT_TINT },
  tierEmoji: {},
  tierInfo: { flex: 1 },
  tierTitle: { color: TEXT_PRIMARY, marginBottom: 2 },
  tierRank: { color: PRIMARY, marginBottom: 4 },
  tierDesc: { color: TEXT_SECONDARY },
  note: { color: TEXT_TERTIARY, marginBottom: sp[3] },
  sectionTitle: {
    color: TEXT_PRIMARY,
    marginBottom: 6,
  },
  prizeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    paddingVertical: 8,
  },
  prizeEmoji: { width: 26, textAlign: 'center' },
  prizeName: { color: TEXT_PRIMARY },
  prizeValue: { color: TEXT_TERTIARY, marginTop: 1 },
  electedBadge: {
    color: PRIMARY,
    backgroundColor: `${PRIMARY}12`,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    overflow: 'hidden',
  },
  ruleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: sp.sm,
  },
  ruleDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: TEXT_TERTIARY,
    marginTop: 7,
  },
  btn: {
    backgroundColor: BG_DARK,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginBottom: 8,
  },
  btnTxt: { color: TEXT_WHITE },
});

export interface PrizeInfoModalProps {
  visible: boolean;
  onClose: () => void;
  /** Days until prizes unlock; null or 0 means the drop is already live. */
  daysLeft: number | null;
  /** How many top ranks win the grand prize this season. */
  prizeRanks?: number;
  /** The season's discount in percent; absent from an older API, which reads as 10. */
  discountPercent?: number | undefined;
  /** The prize this season elected, or the undecided placeholder. */
  grandPrize?: GrandPrizePresentation;
  /** Everything on this season's ballot — what the user can actually win. */
  ballotPrizes?: PrizeRow[];
  /**
   * The running season's grand prize rule: its bag minimum (admin-set) and
   * its dates. Absent while no season runs or before it has loaded; the "who
   * can win" block is then left out rather than guessed.
   */
  seasonRule?: SeasonRule | undefined;
}

interface SeasonRule {
  minimumBags: number;
  startsAt: string;
  endsAt: string;
}

const UNDECIDED_PRIZE: GrandPrizePresentation = { icon: '🏆', name: null };
const NO_PRIZES: PrizeRow[] = [];

export const PrizeInfoModal: React.FC<PrizeInfoModalProps> = ({
  visible,
  onClose,
  daysLeft,
  prizeRanks = DEFAULT_PRIZE_RANKS,
  discountPercent,
  grandPrize = UNDECIDED_PRIZE,
  ballotPrizes = NO_PRIZES,
  seasonRule,
}) => {
  const { t, i18n } = useTranslation();
  const ruleDates = useMemo(() => {
    if (!seasonRule) return null;
    const start = shortDate(seasonRule.startsAt, i18n.language);
    const end = shortDate(seasonRule.endsAt, i18n.language);
    return start !== null && end !== null ? { start, end } : null;
  }, [seasonRule, i18n.language]);
  const percent = resolveSeasonDiscountPercent(discountPercent);
  const insets = useSafeAreaInsets();
  const sheetBottomPad = Math.max(insets.bottom, MIN_BOTTOM_PAD);

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      onRequestClose={onClose}
    >
      {/* Outer press dismisses; the inner one swallows presses on the sheet. */}
      <Pressable style={styles.overlay} onPress={onClose} accessible={false}>
        <Pressable
          accessible={false}
          style={[styles.sheet, { paddingBottom: sheetBottomPad }]}
          onPress={() => undefined}
        >
          <View style={styles.handle} />
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            <Text variant='sectionTitle' style={styles.title}>
              {t('leaderboard.howGrandPrizeWorks')}
            </Text>

            <View style={styles.goalRow}>
              <View style={styles.goalDot} />
              <Text variant='body.medium' style={styles.goalTxt}>
                {daysLeft != null && daysLeft > 0 ? (
                  <Text variant='body.medium' weight='bold' style={styles.goalBold}>
                    {t('leaderboard.prizesUnlockIn', { count: daysLeft })}
                  </Text>
                ) : (
                  <Text variant='body.medium' weight='bold' style={styles.goalBold}>
                    {t('leaderboard.prizeDropLive')}
                  </Text>
                )}
              </Text>
            </View>

            <View style={styles.divider} />

            <View style={styles.tier}>
              <View style={[styles.tierIcon, styles.tierIconPhone]}>
                <Text variant='sectionTitle' style={styles.tierEmoji}>
                  {grandPrize.icon}
                </Text>
              </View>
              <View style={styles.tierInfo}>
                <Text variant='cardTitle' style={styles.tierTitle}>
                  {grandPrize.name ?? t('leaderboard.prizeVotedByCommunity')}
                </Text>
                <Text variant='label.medium' weight='semibold' style={styles.tierRank}>
                  {t('leaderboard.grandPrizeRank', { count: prizeRanks })}
                </Text>
                <Text variant='body.small' style={styles.tierDesc}>
                  {grandPrize.name
                    ? t('leaderboard.grandPrizeDesc', { count: prizeRanks })
                    : t('leaderboard.grandPrizeUndecidedDesc', { count: prizeRanks })}
                </Text>
              </View>
            </View>

            <View style={styles.tier}>
              <View style={[styles.tierIcon, styles.tierIconDiscount]}>
                <Text variant='sectionTitle' style={styles.tierEmoji}>
                  🎁
                </Text>
              </View>
              <View style={styles.tierInfo}>
                <Text variant='cardTitle' style={styles.tierTitle}>
                  {t('leaderboard.prizeDiscount', { percent })}
                </Text>
                <Text variant='label.medium' weight='semibold' style={styles.tierRank}>
                  {t('leaderboard.prizeDiscountRank', { rank: firstDiscountRank(prizeRanks) })}
                </Text>
                <Text variant='body.small' style={styles.tierDesc}>
                  {t('leaderboard.prizeDiscountDesc', { percent })}
                </Text>
              </View>
            </View>

            {/* The rule that decides who wins: the bag minimum gates the grand
                prize, an unqualified player above is passed over. */}
            {seasonRule && ruleDates && (
              <View testID='prize-info-season-rule'>
                <View style={styles.divider} />
                <Text variant='cardTitle' style={styles.sectionTitle}>
                  {t('leaderboard.whoCanWinTitle')}
                </Text>
                {[
                  t('leaderboard.qualifyRule', {
                    count: seasonRule.minimumBags,
                    start: ruleDates.start,
                    end: ruleDates.end,
                  }),
                  t('leaderboard.winnersRule', { count: prizeRanks }),
                  t('leaderboard.passesRule'),
                  t('leaderboard.discountRule', { count: MIN_BAGS_FOR_DISCOUNT, percent }),
                ].map(rule => (
                  <View key={rule} style={styles.ruleRow}>
                    <View style={styles.ruleDot} />
                    <Text variant='body.medium' style={styles.goalTxt}>
                      {rule}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {/* What is actually on offer. Read from the season's own ballot, so a
                prize added by an admin appears here without an app release. */}
            {ballotPrizes.length > 0 && (
              <>
                <View style={styles.divider} />
                <Text variant='cardTitle' style={styles.sectionTitle}>
                  {t('leaderboard.whatYouCanWin')}
                </Text>
                <Text variant='body.small' style={styles.note}>
                  {t('leaderboard.ballotExplainer', { count: ballotPrizes.length })}
                </Text>
                {ballotPrizes.map(prize => (
                  <View key={prize.id} style={styles.prizeRow}>
                    <Text variant='sectionTitle' style={styles.prizeEmoji}>
                      {prize.icon}
                    </Text>
                    <View style={styles.tierInfo}>
                      <Text variant='cardTitle' style={styles.prizeName}>
                        {prize.name}
                      </Text>
                      {prize.value ? (
                        <Text variant='body.small' style={styles.prizeValue}>
                          {prize.value}
                        </Text>
                      ) : null}
                    </View>
                    {prize.isElected && (
                      <Text variant='badge' style={styles.electedBadge}>
                        {t('leaderboard.electedBadge')}
                      </Text>
                    )}
                  </View>
                ))}
              </>
            )}

            <View style={styles.divider} />
            <Text variant='body.small' style={styles.note}>
              {t('leaderboard.rankingNote')}
            </Text>
          </ScrollView>

          <Pressable style={styles.btn} onPress={onClose} accessibilityRole='button'>
            <Text variant='button' style={styles.btnTxt}>
              {t('leaderboard.gotItExclaim')}
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
};
