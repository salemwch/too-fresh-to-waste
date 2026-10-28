/**
 * PrivacyConsentModal
 *
 * Non-dismissible bottom sheet that gates leaderboard participation.
 * Shown once on first leaderboard visit; re-used by PrivacyScreen for updates.
 *
 * Two buttons — no text input, no multi-step flow:
 *   "Show my name & photo"  → PATCH { showRealName: true }
 *   "Stay anonymous"        → PATCH { showRealName: false }
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colorTokens } from '@/design-system/tokens/colors';

import { useLeaderboardConsent } from '../hooks/useLeaderboardConsent';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

const PRIMARY = colorTokens.base.primary[500];
const SURFACE = '#FFFFFF';
const BORDER = colorTokens.base.neutral[200];
const TEXT_PRIMARY = colorTokens.base.neutral[900];
const TEXT_SECONDARY = colorTokens.base.neutral[700];
const OVERLAY = 'rgba(0,0,0,0.5)';
const INVERSE_TEXT = '#FFFFFF';

export interface PrivacyConsentModalProps {
  visible: boolean;
  /** Called after the PATCH succeeds and query cache is invalidated */
  onConsentSaved: () => void;
}

export const PrivacyConsentModal: React.FC<PrivacyConsentModalProps> = ({
  visible,
  onConsentSaved,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const mutation = useLeaderboardConsent();

  const handleChoice = (showRealName: boolean) => {
    mutation.mutate(showRealName, {
      onSuccess: onConsentSaved,
    });
  };

  const sheetBottomPad = Math.max(insets.bottom, 20);

  return (
    <Modal
      visible={visible}
      transparent
      animationType='slide'
      statusBarTranslucent
      // Non-dismissible: hardware back does nothing
      onRequestClose={() => undefined}
    >
      {/* Backdrop — tap does nothing (non-dismissible) */}
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole='button'
          style={styles.overlayFill}
          onPress={() => undefined}
        />

        <View style={[styles.sheet, { paddingBottom: sheetBottomPad }]}>
          <View style={styles.handle} />

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            {/* Icon */}
            <Text variant='display.large' style={styles.icon}>
              🏆
            </Text>

            {/* Heading */}
            <Text variant='sectionTitle' style={styles.heading}>
              {t('leaderboard.leaderboardDisplay')}
            </Text>

            {/* Body */}
            <Text variant='body.medium' style={styles.body}>
              {t('leaderboard.consentBody')}
            </Text>

            <Text variant='body.small' style={styles.hint}>
              {t('leaderboard.changeAnyTime')}
            </Text>
          </ScrollView>

          {/* Primary button — real identity */}
          <Pressable
            accessibilityRole='button'
            style={[styles.btnPrimary, mutation.isPending && styles.btnDisabled]}
            onPress={() => handleChoice(true)}
            disabled={mutation.isPending}
          >
            {mutation.isPending && mutation.variables === true ? (
              <ActivityIndicator color={INVERSE_TEXT} size='small' />
            ) : (
              <Text variant='button' style={styles.btnPrimaryTxt}>
                {t('leaderboard.showNameAndPhoto')}
              </Text>
            )}
          </Pressable>

          {/* Secondary button — anonymous */}
          <Pressable
            accessibilityRole='button'
            style={[styles.btnOutline, mutation.isPending && styles.btnDisabled]}
            onPress={() => handleChoice(false)}
            disabled={mutation.isPending}
          >
            {mutation.isPending && mutation.variables === false ? (
              <ActivityIndicator color={PRIMARY} size='small' />
            ) : (
              <Text variant='button' style={styles.btnOutlineTxt}>
                {t('leaderboard.stayAnonymous')}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: OVERLAY,
    justifyContent: 'flex-end',
  },
  // Fills the backdrop area above the sheet; taps are absorbed (no-op)
  overlayFill: {
    flex: 1,
  },
  sheet: {
    backgroundColor: SURFACE,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 24,
    paddingTop: sp[3],
    maxHeight: '70%',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: -4 },
        shadowOpacity: 0.08,
        shadowRadius: 16,
      },
      android: { elevation: 12 },
    }),
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: BORDER,
    alignSelf: 'center',
    marginBottom: 24,
  },
  scrollContent: {
    alignItems: 'center',
    paddingBottom: sp[5],
  },
  icon: {
    marginBottom: 16,
  },
  heading: {
    color: TEXT_PRIMARY,
    textAlign: 'center',
    marginBottom: sp[3],
  },
  body: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    marginBottom: 10,
  },
  hint: {
    color: TEXT_SECONDARY,
    textAlign: 'center',
    opacity: 0.7,
  },
  btnPrimary: {
    backgroundColor: PRIMARY,
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 8,
    minHeight: 50,
    justifyContent: 'center',
  },
  btnOutline: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 10,
    borderWidth: 1.5,
    borderColor: PRIMARY,
    minHeight: 50,
    justifyContent: 'center',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  btnPrimaryTxt: {
    color: INVERSE_TEXT,
  },
  btnOutlineTxt: {
    color: PRIMARY,
  },
});
