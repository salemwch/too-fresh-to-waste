/**
 * WinnerCelebrationModal — celebration for the top-ranked challenge winners.
 *
 * Shown for the grand prize the community voted for, whatever it turned out to
 * be. Used by both prize paths: the leaderboard screen and the voting card,
 * which previously showed the *discount* modal and so asked a grand-prize
 * winner which restaurant they wanted their scooter from.
 *
 * UX states:
 *  1. Initial (not claimed) — trophy + congrats + "Claim Your Prize" CTA
 *  2. Claiming — button disabled with ActivityIndicator
 *  3. Claimed — checkmark + status badge + "Got it" close button
 *  4. Error — initial view with red error banner above the CTA
 *
 * Follows the same bottom-sheet modal pattern as PrizeModal in LeaderboardScreen.
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { View, StyleSheet, Modal, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

import type { PrizeClaimResponse } from '@foodwaste/shared';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

// ─── Color constants (leaderboard-specific, mirrors LeaderboardScreen) ───────
const PRIMARY = colorTokens.base.primary[500];
const GOLD_TEXT = '#B45309';
const SUCCESS = colorTokens.base.success[500];
const SURFACE = '#FFFFFF';
const BORDER = colorTokens.base.neutral[200];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const TEXT_TERTIARY = colorTokens.light.onSurfaceVariant;
const OVERLAY = 'rgba(0,0,0,0.45)';
const INVERSE_TEXT = '#FFFFFF';
const ERROR = '#DC2626';
const AMBER_BG = '#FEF3C7';
const AMBER_TEXT = '#92400E';

// ─── Props ───────────────────────────────────────────────────────────────────
interface WinnerCelebrationModalProps {
  visible: boolean;
  onClose: () => void;
  rank: number;
  hasClaimed: boolean;
  claimData: PrizeClaimResponse | null;
  onClaim: () => void;
  isClaiming: boolean;
  error: string | null;
  firstName?: string;
  /**
   * What the community voted for this season — "Electric Scooter", "5 Days in
   * a Hotel", "1 Year Gym + Protein".
   *
   * The prize used to be hardcoded as "Smartphone", which was only ever right
   * by accident: the catalogue is admin-defined per cycle and the community
   * votes on it. Falls back to a generic phrase when the name has not loaded.
   */
  prizeName?: string | null;
}

// ─── Component ───────────────────────────────────────────────────────────────
export const WinnerCelebrationModal: React.FC<WinnerCelebrationModalProps> = ({
  visible,
  onClose,
  rank,
  hasClaimed,
  claimData,
  onClaim,
  isClaiming,
  error,
  firstName,
  prizeName,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const sheetBottomPad = Math.max(insets.bottom, 24);

  // Derive display status from claim data
  const statusLabel =
    claimData?.status === 'verified'
      ? t('leaderboard.statusVerified')
      : claimData?.status === 'delivered'
        ? t('leaderboard.statusDelivered')
        : t('leaderboard.statusPending');

  /*
   * The claim is the record of what was actually awarded, so it wins over the
   * live cycle — an admin editing the catalogue must not change what an
   * already-claimed ticket says.
   */
  const prizeLabel = claimData?.prizeName ?? prizeName ?? t('leaderboard.grandPrizeGeneric');

  /*
   * Same rule for the rank: a claimed ticket states the rank it was awarded at,
   * not the live one. They diverge once the next season starts and points
   * reset, and the ticket is the record.
   */
  const ticketRank = claimData?.rank ?? rank;

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={styles.modalOverlay}
        onPress={onClose}
        accessibilityRole='button'
        accessibilityLabel={t('leaderboard.a11yCloseCelebration')}
        accessibilityHint={t('leaderboard.a11yCloseCelebrationHint')}
      >
        <Pressable
          style={[styles.modalSheet, { paddingBottom: sheetBottomPad }]}
          accessibilityRole='none'
          onPress={() => undefined}
        >
          <View style={styles.modalHandle} />

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.modalScrollContent}
          >
            {hasClaimed ? (
              /* ── Claimed state — ticket card ── */
              <>
                <View style={styles.iconWrapper}>
                  <Icon name='checkmark-circle' family='Ionicons' size={64} color={SUCCESS} />
                </View>

                <Text variant='headline.small' style={styles.heading}>
                  {t('leaderboard.prizeClaimed')}
                </Text>

                <View style={styles.ticketCard}>
                  <Text variant='stat' style={styles.ticketPrize}>
                    {prizeLabel}
                  </Text>
                  {firstName != null && (
                    <Text variant='cardTitle' style={styles.ticketName}>
                      {firstName}
                    </Text>
                  )}
                  <Text variant='body.medium' style={styles.ticketRank}>
                    {t('leaderboard.ticketRank', { rank: ticketRank })}
                  </Text>
                  <View style={styles.statusBadge}>
                    <Text variant='badge' style={styles.statusBadgeText}>
                      {statusLabel}
                    </Text>
                  </View>
                </View>

                <Text variant='body.medium' style={styles.body}>
                  {t('leaderboard.teamWillCallPeriod')}
                </Text>
              </>
            ) : (
              /* ── Initial / Claiming / Error state ── */
              <>
                <Text variant='display.large' style={styles.trophyEmoji}>
                  {'\u{1F3C6}'}
                </Text>

                <Text variant='headline.small' style={styles.heading}>
                  {t('leaderboard.congratulations')}
                </Text>

                <Text variant='body.medium' style={styles.subtext}>
                  {t('leaderboard.finishedRank', { rank })}
                </Text>

                <Text variant='title.medium' weight='bold' style={styles.prizeText}>
                  {t('leaderboard.youWonPrize', { prize: prizeLabel })}
                </Text>

                {error != null && (
                  <View style={styles.errorBanner}>
                    <Icon name='alert-circle-outline' family='Ionicons' size={18} color={ERROR} />
                    <Text variant='body.small' style={styles.errorText}>
                      {error}
                    </Text>
                  </View>
                )}

                <Text variant='body.small' style={styles.note}>
                  {t('leaderboard.teamWillCall')}
                </Text>
              </>
            )}
          </ScrollView>

          {/* ── Fixed bottom button ── */}
          {hasClaimed ? (
            <Pressable
              style={styles.modalBtn}
              onPress={onClose}
              accessibilityRole='button'
              accessibilityLabel={t('leaderboard.gotIt')}
              accessibilityHint={t('leaderboard.a11yDismissCelebration')}
            >
              <Text variant='button' style={styles.modalBtnTxt}>
                {t('leaderboard.gotIt')}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              style={[styles.modalBtn, isClaiming && styles.modalBtnDisabled]}
              onPress={onClaim}
              disabled={isClaiming}
              accessibilityRole='button'
              accessibilityLabel={t('leaderboard.a11yClaimPrize')}
              accessibilityHint={t('leaderboard.a11yClaimPrizeHint')}
            >
              {isClaiming ? (
                <ActivityIndicator size='small' color={INVERSE_TEXT} />
              ) : (
                <Text variant='button' style={styles.modalBtnTxt}>
                  {t('leaderboard.claimYourPrize')}
                </Text>
              )}
            </Pressable>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
};

// ─── Styles ──────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  // ── Modal shell (matches PrizeModal exactly) ──
  modalOverlay: {
    flex: 1,
    backgroundColor: OVERLAY,
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: SURFACE,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 24,
    paddingTop: sp[3],
    maxHeight: '85%',
  },
  modalScrollContent: {
    paddingBottom: 16,
    alignItems: 'center',
  },
  modalHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: BORDER,
    alignSelf: 'center',
    marginBottom: sp[5],
  },

  // ── Trophy / icon area ──
  trophyEmoji: {
    textAlign: 'center',
    marginBottom: sp[3],
  },
  iconWrapper: {
    marginBottom: sp[3],
    alignItems: 'center',
  },

  // ── Typography ──
  heading: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: 8,
  },
  subtext: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: 8,
  },
  prizeText: {
    color: GOLD_TEXT,
    textAlign: 'center',
    marginBottom: 16,
  },
  body: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: 16,
    paddingHorizontal: 8,
  },
  note: {
    color: TEXT_TERTIARY,
    textAlign: 'center',
    marginBottom: 4,
  },

  // ── Ticket card (claimed state) ──
  ticketCard: {
    alignItems: 'center',
    borderWidth: 2,
    borderColor: BORDER,
    borderStyle: 'dashed',
    borderRadius: 16,
    paddingVertical: 24,
    paddingHorizontal: sp[5],
    marginBottom: 16,
    alignSelf: 'stretch',
  },
  ticketPrize: {
    color: GOLD_TEXT,
    textAlign: 'center',
    marginBottom: 8,
  },
  ticketName: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: 4,
  },
  ticketRank: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: sp[3],
  },

  // ── Status badge ──
  statusBadge: {
    backgroundColor: AMBER_BG,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 6,
    marginBottom: 4,
  },
  statusBadgeText: {
    color: AMBER_TEXT,
  },

  // ── Error banner ──
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: sp[3],
    alignSelf: 'stretch',
  },
  errorText: {
    flex: 1,
    color: ERROR,
  },

  // ── Button (matches PrizeModal modalBtn) ──
  modalBtn: {
    backgroundColor: PRIMARY,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginBottom: 8,
  },
  modalBtnDisabled: {
    opacity: 0.6,
  },
  modalBtnTxt: {
    color: INVERSE_TEXT,
  },
});
