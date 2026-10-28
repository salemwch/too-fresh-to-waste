/**
 * CharityDonationBottomSheet
 * Explains our 5% charity programme — from the app's revenue, not the user's pocket.
 * Informative, warm, and emotionally resonant without being manipulative.
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Modal,
  View,
  Pressable,
  StyleSheet,
  ScrollView,
  Animated,
  Easing,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { MonthlyGoalCauseType } from '@foodwaste/shared';

import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

import { useMonthlyBagGoal } from '../hooks/useMonthlyBagGoal';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp } = spacingTokens;

// ─── Animation constants ──────────────────────────────────────────────────────

const OPEN_DURATION = 320;
const CLOSE_DURATION = 260;
const SHEET_START_Y = 700; // large enough to start below any screen

// ─── Cause config ─────────────────────────────────────────────────────────────

/**
 * The badge at the top of the sheet. Only the emoji and its background are
 * rendered; the copy lives in the translations (home.charity*). This config
 * used to carry an English title and story per cause that nothing displayed.
 */
interface CauseConfig {
  emoji: string;
  bgColor: string;
}

const CAUSE_CONFIG: Record<MonthlyGoalCauseType, CauseConfig> = {
  FOOD: { emoji: '🍞', bgColor: '#FFF3E0' },
  CLOTHING: { emoji: '👕', bgColor: '#E3F2FD' },
  EDUCATION: { emoji: '📚', bgColor: '#F3E5F5' },
  MEDICINE: { emoji: '💊', bgColor: '#FFEBEE' },
};

const DEFAULT_CAUSE: CauseConfig = { emoji: '🤲', bgColor: '#E0F2F1' };

// ─── Step row ─────────────────────────────────────────────────────────────────

const Step = ({ emoji, label, isLast }: { emoji: string; label: string; isLast: boolean }) => (
  <View style={styles.stepRow}>
    <View style={styles.step}>
      <Text variant='headline.small' style={styles.stepEmoji}>
        {emoji}
      </Text>
      <Text
        variant='body.small'
        style={styles.stepLabel}
        numberOfLines={3}
        adjustsFontSizeToFit
        minimumFontScale={0.75}
      >
        {label}
      </Text>
    </View>
    {!isLast && (
      <Text variant='title.large' style={styles.stepArrow}>
        ›
      </Text>
    )}
  </View>
);

// ─── Progress bar ─────────────────────────────────────────────────────────────

const ProgressBar = ({ percentage }: { percentage: number }) => {
  const width = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(width, {
      toValue: Math.min(percentage, 100),
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [percentage, width]);

  const animatedWidth = width.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
    extrapolate: 'clamp',
  });

  return (
    <View style={styles.progressTrack}>
      <Animated.View
        style={[
          styles.progressFill,
          { width: animatedWidth, backgroundColor: colorTokens.base.primary[500] },
        ]}
      />
    </View>
  );
};

// ─── Main component ───────────────────────────────────────────────────────────

interface Props {
  visible: boolean;
  onClose: () => void;
}

export const CharityDonationBottomSheet: React.FC<Props> = ({ visible, onClose }) => {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const { data: stats } = useMonthlyBagGoal();

  // Keep Modal mounted until close animation fully finishes
  const [isModalMounted, setIsModalMounted] = useState(false);

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const sheetTranslateY = useRef(new Animated.Value(SHEET_START_Y)).current;

  useEffect(() => {
    if (visible) {
      setIsModalMounted(true);
      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 1,
          duration: OPEN_DURATION,
          easing: Easing.out(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(sheetTranslateY, {
          toValue: 0,
          duration: OPEN_DURATION,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 0,
          duration: CLOSE_DURATION,
          easing: Easing.in(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(sheetTranslateY, {
          toValue: SHEET_START_Y,
          duration: CLOSE_DURATION,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start(() => setIsModalMounted(false));
    }
  }, [visible, overlayOpacity, sheetTranslateY]);

  const causeType = stats?.causeType;
  const cause = causeType ? (CAUSE_CONFIG[causeType] ?? DEFAULT_CAUSE) : DEFAULT_CAUSE;
  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  if (!isModalMounted) return null;

  return (
    <Modal visible transparent animationType='none' onRequestClose={handleClose}>
      {/* Overlay — fades in/out smoothly, no hard edge */}
      <Animated.View style={[styles.overlay, { opacity: overlayOpacity }]}>
        <Pressable
          accessibilityRole='button'
          style={StyleSheet.absoluteFill}
          onPress={handleClose}
        />
      </Animated.View>

      {/* Sheet — slides up from below */}
      <Animated.View
        style={[
          styles.sheet,
          { paddingBottom: insets.bottom + 24, transform: [{ translateY: sheetTranslateY }] },
        ]}
        pointerEvents='box-none'
      >
        {/* Handle */}
        <View style={styles.handle} />

        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
          bounces={false}
        >
          {/* Cause icon — static, no animation */}
          <View style={[styles.causeIconBadge, { backgroundColor: cause.bgColor }]}>
            <Text variant='display.small'>{cause.emoji}</Text>
          </View>

          {/* Main headline */}
          <Text variant='screenTitle' style={styles.headline}>
            {t('home.charityHeadline')}
          </Text>
          <Text variant='body.medium' style={styles.subline}>
            {t('home.charitySubline')}
          </Text>

          {/* Divider */}
          <View style={styles.divider} />

          {/* How it works */}
          <Text variant='label.medium' style={styles.sectionLabel}>
            {t('home.charityHowItWorks')}
          </Text>
          <View style={styles.stepsContainer}>
            <Step emoji='🛍' label={t('home.charityStep1')} isLast={false} />
            <Step emoji='💚' label={t('home.charityStep2')} isLast={false} />
            <Step emoji='🤲' label={t('home.charityStep3')} isLast />
          </View>

          {/* What the money funds */}
          <View style={styles.divider} />
          <Text variant='label.medium' style={styles.sectionLabel}>
            {t('home.charityImpactTitle')}
          </Text>

          <View style={styles.destinationsList}>
            <View style={styles.destinationRow}>
              <Text variant='title.medium' style={styles.destinationEmoji}>
                🍞
              </Text>
              <Text variant='body.small' style={styles.destinationText}>
                <Text variant='body.small' weight='bold' style={styles.destinationBold}>
                  {t('home.charityMealsTitle')}
                </Text>
                {t('home.charityMealsDesc')}
              </Text>
            </View>
            <View style={styles.destinationRow}>
              <Text variant='title.medium' style={styles.destinationEmoji}>
                👕
              </Text>
              <Text variant='body.small' style={styles.destinationText}>
                <Text variant='body.small' weight='bold' style={styles.destinationBold}>
                  {t('home.charityClothesTitle')}
                </Text>
                {t('home.charityClothesDesc')}
              </Text>
            </View>
            <View style={styles.destinationRow}>
              <Text variant='title.medium' style={styles.destinationEmoji}>
                📚
              </Text>
              <Text variant='body.small' style={styles.destinationText}>
                <Text variant='body.small' weight='bold' style={styles.destinationBold}>
                  {t('home.charitySchoolTitle')}
                </Text>
                {t('home.charitySchoolDesc')}
              </Text>
            </View>
            <View style={styles.destinationRow}>
              <Text variant='title.medium' style={styles.destinationEmoji}>
                💊
              </Text>
              <Text variant='body.small' style={styles.destinationText}>
                <Text variant='body.small' weight='bold' style={styles.destinationBold}>
                  {t('home.charityMedicineTitle')}
                </Text>
                {t('home.charityMedicineDesc')}
              </Text>
            </View>
          </View>

          {/* Community progress */}
          {stats != null && (
            <View style={styles.progressSection}>
              <View style={styles.progressHeader}>
                <Text variant='body.small' weight='semibold' style={styles.progressLabel}>
                  {t('home.communityProgress')}
                </Text>
                <Text variant='number' style={styles.progressFraction}>
                  {stats.currentCount.toLocaleString(i18n.language)} /{' '}
                  {stats.targetCount.toLocaleString(i18n.language)} {t('common.bags')}
                </Text>
              </View>
              <ProgressBar percentage={stats.progressPercentage} />
              <Text variant='body.small' style={styles.progressCaption}>
                {t('home.charityMoreBags', { count: stats.remaining })}
              </Text>
            </View>
          )}

          {/* Close */}
          <Pressable
            style={[styles.closeButton, { backgroundColor: colorTokens.base.primary[500] }]}
            onPress={handleClose}
            accessibilityRole='button'
            accessibilityLabel={t('common.close')}
            accessibilityHint={t('common.close')}
          >
            <Text variant='button' style={styles.closeButtonText}>
              {t('home.gotIt')}
            </Text>
          </Pressable>
        </ScrollView>
      </Animated.View>
    </Modal>
  );
};

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '92%',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: -3 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
      },
      android: { elevation: 16 },
    }),
  },
  handle: {
    width: 40,
    height: 4,
    backgroundColor: '#E0E0E0',
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: sp[3],
    marginBottom: 4,
  },
  scrollContent: {
    paddingHorizontal: 24,
    paddingTop: 16,
  },
  // Cause icon badge — static, no animation
  causeIconBadge: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  // Headline
  headline: {
    color: colorTokens.base.neutral[900],
    textAlign: 'center',
    marginBottom: 8,
  },
  subline: {
    color: colorTokens.base.neutral[700],
    textAlign: 'center',
    marginBottom: sp[5],
  },
  divider: {
    height: 1,
    backgroundColor: colorTokens.base.neutral[100],
    marginBottom: sp[5],
  },
  sectionLabel: {
    color: colorTokens.light.onSurfaceVariant,
    textTransform: 'uppercase',
    marginBottom: 14,
    textAlign: 'center',
  },
  // How it works steps
  stepsContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'flex-start',
    marginBottom: sp[5],
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  step: {
    alignItems: 'center',
    maxWidth: 82,
    flexShrink: 1,
  },
  stepEmoji: {
    marginBottom: 6,
  },
  stepLabel: {
    color: colorTokens.base.neutral[700],
    textAlign: 'center',
  },
  stepArrow: {
    color: colorTokens.base.neutral[300],
    marginHorizontal: 4,
    marginBottom: 16,
  },
  // Destinations list
  destinationsList: {
    gap: sp[3],
    marginBottom: sp[5],
  },
  destinationRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  destinationEmoji: {
    width: 24,
    textAlign: 'center',
  },
  destinationText: {
    flex: 1,
    color: colorTokens.base.neutral[800],
  },
  destinationBold: {
    color: colorTokens.base.neutral[900],
  },
  // Progress
  progressSection: {
    marginBottom: 24,
  },
  progressHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  progressLabel: {
    color: colorTokens.base.neutral[800],
  },
  progressFraction: {
    color: colorTokens.base.neutral[700],
  },
  progressTrack: {
    height: 8,
    backgroundColor: colorTokens.base.neutral[200],
    borderRadius: 4,
    overflow: 'hidden',
    marginBottom: 6,
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
  },
  progressCaption: {
    color: colorTokens.base.neutral[700],
    textAlign: 'center',
    fontStyle: 'italic',
  },
  // Close button
  closeButton: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: 'center',
    marginBottom: 4,
  },
  closeButtonText: {
    color: '#FFFFFF',
  },
});
