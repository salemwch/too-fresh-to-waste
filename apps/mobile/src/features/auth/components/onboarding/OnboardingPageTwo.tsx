import React from 'react';
import { isAppRTL } from '@/i18n/direction';
import { useTranslation } from 'react-i18next';
import { Dimensions, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Icon from '@react-native-vector-icons/ionicons';
import ShapesIcon from '@/assets/images/shapes.svg';
import { Text } from '@/design-system/components/atoms';
import { colorTokens } from '@/design-system/tokens/colors';

const { width: RAW_W, height: RAW_H } = Dimensions.get('window');

const W = Math.max(320, Math.min(RAW_W, 430));
const H = Math.max(640, Math.min(RAW_H, 960));

const sw = (n: number) => Math.round((n * W) / 390);
const sh = (n: number) => Math.round((n * H) / 844);

const PRIMARY = colorTokens.base.primary[500]; // #1E4448
const PRIMARY_DARK = colorTokens.base.primary[700]; // #112528
const ACCENT = colorTokens.base.accent[300]; // #F04535
const WHITE = '#FFFFFF';

const CIRCLE_SIZE = sw(90);
const NAV_BTN_SIZE = sw(52);
const NAV_ICON_SIZE = sw(28);

interface OnboardingPageTwoProps {
  /** Advance to page 3. */
  onNext: () => void;
  /** Return to page 1. */
  onPrevious: () => void;
  /** Leave onboarding for the login screen. */
  onSkip: () => void;
  /** True once a terminal action has fired, so it cannot fire twice. */
  isLeaving: boolean;
}

/**
 * A feature's title: the headline role (Comfortaa; Noto Sans Arabic Bold in
 * Arabic), held to one line and shrinking to fit as the condensed face it
 * replaced did, so a long French title does not push the rows off the screen.
 */
const FeatureTitle = ({ children }: { children: string }) => (
  <Text
    variant='headline.small'
    style={styles.featureTitle}
    numberOfLines={1}
    adjustsFontSizeToFit
    minimumFontScale={0.6}
  >
    {children}
  </Text>
);

export const OnboardingPageTwo: React.FC<OnboardingPageTwoProps> = ({
  onNext,
  onPrevious,
  onSkip,
  isLeaving,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  return (
    <View style={styles.container}>
      {/* ── Top bar: skip ── */}
      <View style={styles.topBar}>
        <View />
        <Pressable
          onPress={onSkip}
          disabled={isLeaving}
          accessibilityRole='button'
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Text variant='button' style={styles.skipText}>
            {t('welcome.skip')}
          </Text>
        </Pressable>
      </View>

      {/* ── Feature rows ── */}
      <View style={styles.content}>
        {/* SAVE MONEY */}
        <View style={styles.featureRow}>
          <View style={styles.circleWrapper}>
            <View style={[styles.circle, { backgroundColor: ACCENT }]}>
              <Icon name='storefront' size={sw(42)} color={WHITE} />
            </View>
            <ShapesIcon
              width={sw(80)}
              height={sw(53)}
              style={[styles.shapesDecor, isAppRTL() && styles.shapesRTL]}
            />
          </View>
          <View style={styles.featureText}>
            <FeatureTitle>{t('onboarding2.saveMoney')}</FeatureTitle>
            <Text variant='body.medium' style={styles.featureDesc}>
              {t('onboarding2.saveMoneyDesc')}
            </Text>
          </View>
        </View>

        <View style={styles.divider} />

        {/* REDUCE WASTE */}
        <View style={styles.featureRow}>
          <View style={[styles.circle, { backgroundColor: PRIMARY_DARK }]}>
            <Icon name='leaf' size={sw(42)} color={WHITE} />
          </View>
          <View style={styles.featureText}>
            <FeatureTitle>{t('onboarding2.reduceWaste')}</FeatureTitle>
            <Text variant='body.medium' style={styles.featureDesc}>
              {t('onboarding2.reduceWasteDesc')}
            </Text>
          </View>
        </View>

        <View style={styles.divider} />

        {/* EARN PRIZES */}
        <View style={styles.featureRow}>
          <View style={[styles.circle, { backgroundColor: ACCENT }]}>
            <Icon name='trophy' size={sw(42)} color={WHITE} />
          </View>
          <View style={styles.featureText}>
            <FeatureTitle>{t('onboarding2.earnPrizes')}</FeatureTitle>
            <Text variant='body.medium' style={styles.featureDesc}>
              {t('onboarding2.earnPrizesDesc')}
            </Text>
          </View>
        </View>

        <View style={styles.divider} />

        {/* MAKE IMPACT */}
        <View style={styles.featureRow}>
          <View style={[styles.circle, { backgroundColor: PRIMARY_DARK }]}>
            <Icon name='globe-outline' size={sw(42)} color={WHITE} />
          </View>
          <View style={styles.featureText}>
            <FeatureTitle>{t('onboarding2.makeImpact')}</FeatureTitle>
            <Text variant='body.medium' style={styles.featureDesc}>
              {t('onboarding2.makeImpactDesc')}
            </Text>
          </View>
        </View>
      </View>

      {/* ── Bottom: nav ── */}
      {/* Clear the system navigation bar, as page 1 does: without the inset the
          arrow buttons sat under a 3-button nav bar and looked cut off. */}
      <View style={[styles.bottom, { paddingBottom: insets.bottom + sh(42) }]}>
        <View style={styles.navRow}>
          <Pressable
            style={({ pressed }) => [styles.navBtn, pressed && { opacity: 0.8 }]}
            onPress={onPrevious}
            accessibilityRole='button'
            accessibilityLabel={t('common.back')}
            accessibilityHint={t('auth.a11yPreviousOnboarding')}
          >
            {/* A vector icon is content, not layout, so it is mirrored by hand
                in Arabic, as on page 3. */}
            <Icon
              name={isAppRTL() ? 'chevron-forward' : 'chevron-back'}
              size={NAV_ICON_SIZE}
              color={WHITE}
            />
          </Pressable>

          <View style={styles.dots}>
            <View style={styles.dot} />
            <View style={[styles.dot, styles.dotActive]} />
            <View style={styles.dot} />
          </View>

          <Pressable
            style={({ pressed }) => [styles.navBtn, pressed && { opacity: 0.8 }]}
            onPress={onNext}
            disabled={isLeaving}
            accessibilityRole='button'
            accessibilityLabel={t('common.next')}
            accessibilityHint={t('auth.a11yGoToLogin')}
          >
            <Icon
              name={isAppRTL() ? 'chevron-back' : 'chevron-forward'}
              size={NAV_ICON_SIZE}
              color={WHITE}
            />
          </Pressable>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: PRIMARY,
  },

  // ── Top bar ──
  topBar: {
    position: 'absolute',
    top: sh(54),
    left: sw(24),
    right: sw(24),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 10,
  },
  skipText: {
    color: 'rgba(255,255,255,0.7)',
  },

  // ── Feature rows ──
  content: {
    flex: 1,
    justifyContent: 'center',
    paddingTop: sh(100),
    paddingBottom: sh(10),
    paddingHorizontal: sw(24),
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sw(18),
    paddingVertical: sh(16),
  },
  circleWrapper: {
    position: 'relative',
  },
  circle: {
    width: CIRCLE_SIZE,
    height: CIRCLE_SIZE,
    borderRadius: CIRCLE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shapesDecor: {
    position: 'absolute',
    top: -sw(40),
    right: -sw(30),
    transform: [{ rotate: '15deg' }],
  },
  shapesRTL: {
    transform: [{ rotate: '-15deg' }, { scaleX: -1 }],
  },
  featureText: {
    flex: 1,
    gap: sh(4),
  },
  featureTitle: {
    color: WHITE,
  },
  featureDesc: {
    color: 'rgba(255,255,255,0.65)',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.15)',
    marginStart: CIRCLE_SIZE + sw(18),
    marginEnd: sw(4),
  },

  // ── Bottom ──
  bottom: {
    paddingHorizontal: sw(24),
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navBtn: {
    width: NAV_BTN_SIZE,
    height: NAV_BTN_SIZE,
    borderRadius: NAV_BTN_SIZE / 2,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dots: {
    flexDirection: 'row',
    gap: 7,
    alignItems: 'center',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255,255,255,0.32)',
  },
  dotActive: {
    width: 22,
    height: 8,
    borderRadius: 4,
    backgroundColor: ACCENT,
  },
});
