/**
 * AuthHeroLayout - the shared frame of sign-in and sign-up (DESIGN.md §19-E40).
 *
 * A brand-teal top holding a two-line headline in the onboarding's display
 * face, white then gold, and a cream sheet under it that holds the form. The
 * sheet starts right under the headline: the owner asked for nothing else to
 * show above it.
 *
 * WHY THE HEADLINE IS ONE TEXT THAT SHRINKS
 * -----------------------------------------
 * Same reason as the onboarding headline (OnboardingPageOne): French and
 * Arabic lines are longer, and wrapping would push the sheet down by a line or
 * two per locale. One Text with `adjustsFontSizeToFit` shrinks both lines
 * together, only as far as the longest needs, so the top keeps one height in
 * every language.
 *
 * KEYBOARD
 * --------
 * The sheet is the scroll view, so a focused field scrolls into view above the
 * keyboard while the headline stays put. The avoiding view shrinks by the
 * keyboard height on Android ('height') and pads on iOS.
 */

import React, { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, Text } from '@/design-system/components/atoms';
import { useLightStatusBar } from '@/design-system/components/atoms/ThemedStatusBar';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';
import { useIsKeyboardShown } from '@/hooks/useIsKeyboardShown';

const { base: sp, radius } = spacingTokens;

/**
 * The brand teal in both themes, like the onboarding: `theme.colors.primary` is a
 * lighter teal in dark mode, where white type on it would lose contrast.
 */
const BRAND_GROUND = colorTokens.base.primary[500];

/**
 * Field shape on the auth sheet (DESIGN.md §19-E40): a pill like the Google
 * button, and a hairline border (`hairlineWidth`: one physical pixel up to a 3.75
 * pixel ratio, two above it). The border keeps the `outline`
 * colour, which is what holds 3:1 against the sheet (WCAG 1.4.11); only the
 * width goes, so the field reads lighter without becoming harder to find.
 * Only width and radius are set, so the Input's focus (teal) and error (red)
 * border colours still apply.
 */
export const AUTH_FIELD_STYLE = {
  borderRadius: radius.full,
  borderWidth: StyleSheet.hairlineWidth,
} as const;

/** Field labels on the auth sheet: `md` (16), two steps up from the Input default (12), in bold. */
export const AUTH_LABEL_STYLE = {
  fontSize: typographyTokens.fontSize.md,
  fontWeight: typographyTokens.fontWeight.bold,
} as const;

/** On the teal ground: white for the first line, brand gold for the second. */
const HEADLINE_INK = colorTokens.base.neutral[0];
const HEADLINE_ACCENT = colorTokens.base.gold[500];

export interface AuthHeroLayoutProps {
  headlineLine1: string;
  headlineLine2: string;
  /** The sheet's heading, e.g. "Welcome Back". */
  title: string;
  /** Shows a back button in the top when there is somewhere to go back to. */
  onBack?: () => void;
  children: React.ReactNode;
  testID?: string;
}

/**
 * The ref is the sheet's ScrollView, so a screen can bring content below the
 * focused field into view (sign-up scrolls to its password rules).
 */
export const AuthHeroLayout = forwardRef<ScrollViewInstance, AuthHeroLayoutProps>(
  function AuthHeroLayoutView(
    { headlineLine1, headlineLine2, title, onBack, children, testID = 'auth-hero-layout' },
    ref,
  ) {
    const theme = useTheme();
    const { t, i18n } = useTranslation();
    // By language, not I18nManager.isRTL: JS isRTL can disagree with native
    // layout after a restart (memory: rtl_direction_source_of_truth).
    const isArabic = i18n.language?.startsWith('ar') === true;
    const line1Style = isArabic ? [styles.headline, styles.headlineArabic] : styles.headline;
    const line2Style = isArabic
      ? [
          styles.headline,
          styles.headlineArabic,
          styles.headlineSecondary,
          styles.headlineSecondaryArabic,
        ]
      : [styles.headline, styles.headlineSecondary];
    const insets = useSafeAreaInsets();
    useLightStatusBar();
    const isKeyboardShown = useIsKeyboardShown();

    return (
      <KeyboardAvoidingView
        style={[styles.root, { backgroundColor: BRAND_GROUND }]}
        // 'height' on Android: under edge-to-edge (edgeToEdgeEnabled=true) the
        // window no longer resizes for the keyboard, so adjustResize alone left
        // the password field under it (seen on the OPPO). Same as the other auth
        // screens (ForgotPassword, ResetPassword).
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        testID={testID}
      >
        <View style={[styles.hero, { paddingTop: insets.top + sp.sm }]}>
          {onBack ? (
            <Pressable
              onPress={onBack}
              accessibilityRole='button'
              accessibilityLabel={t('common.back')}
              accessibilityHint={t('common.a11yGoBackHint')}
              hitSlop={sp.sm}
              style={styles.back}
              testID={`${testID}-back`}
            >
              <Icon name='arrow-back' family='Ionicons' size={24} color={HEADLINE_INK} />
            </Pressable>
          ) : null}
          {/*
           * Folded away while typing: with the keyboard up the headline took a
           * third of the screen and pushed the password rules under the keyboard
           * (seen on the OPPO). The back button stays.
           */}
          {isKeyboardShown ? null : (
            /*
             * Two sizes, two Texts. The white statement is 7xl; the gold line is
             * a step down (5xl), so its longer translations ("ÉCONOMISEZ DE
             * L'ARGENT.") fit at a readable size. Each line fits itself to one
             * line, so a long line no longer shrinks the other with it.
             * One accessible heading: the View groups both lines, so a screen
             * reader reads them together as one heading.
             */
            <View accessible accessibilityRole='header' testID={`${testID}-headline`}>
              <Text
                style={line1Style}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
              >
                {headlineLine1}
              </Text>
              <Text
                style={[line2Style, styles.headlineAccent]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
              >
                {headlineLine2}
              </Text>
            </View>
          )}
        </View>

        {/* The rounded clip lives on a View: an Android ScrollView does not clip
          its own corners, so they rendered square (seen on device). */}
        <View style={[styles.sheet, { backgroundColor: theme.colors.background }]}>
          <ScrollView
            ref={ref}
            style={styles.sheetScroll}
            contentContainerStyle={[styles.sheetContent, { paddingBottom: insets.bottom + sp.lg }]}
            keyboardShouldPersistTaps='handled'
            showsVerticalScrollIndicator={false}
            testID={`${testID}-sheet`}
          >
            <Text variant='headline.small' weight='bold' color={theme.colors.onSurface}>
              {title}
            </Text>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    );
  },
);

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  hero: {
    // Tight on purpose: on a 360x800dp phone the Sign Up button has to show
    // without scrolling (owner request), and every dp here pushes it down.
    paddingHorizontal: sp.lg,
    paddingBottom: sp.md,
  },
  back: {
    width: 44,
    height: 44,
    marginStart: -sp.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headline: {
    fontFamily: 'BebasNeue-Regular',
    // 7xl (48), lines set solid: Bebas Neue is a tall, condensed display face.
    fontSize: typographyTokens.fontSize['7xl'],
    lineHeight: typographyTokens.fontSize['7xl'],
    letterSpacing: typographyTokens.letterSpacing.wide,
    color: HEADLINE_INK,
  },
  /**
   * Arabic: Bebas Neue has no Arabic letters, so the line fell back to the
   * system font at its regular weight and read thin beside the Latin display
   * face (seen on the OPPO). The primary family in bold gives the system Arabic
   * font its bold weight instead. 1.25 x the size leaves room for the marks
   * above and below the letters.
   */
  headlineArabic: {
    fontFamily: typographyTokens.fontFamily.primary,
    fontWeight: typographyTokens.fontWeight.bold,
    lineHeight: typographyTokens.fontSize['7xl'] * 1.25,
  },
  /** The gold supporting line: 5xl (36), a clear step below the statement. */
  headlineSecondary: {
    fontSize: typographyTokens.fontSize['5xl'],
    lineHeight: typographyTokens.fontSize['5xl'],
  },
  headlineSecondaryArabic: {
    lineHeight: typographyTokens.fontSize['5xl'] * 1.25,
  },
  headlineAccent: {
    color: HEADLINE_ACCENT,
  },
  sheet: {
    flex: 1,
    borderTopStartRadius: radius['3xl'],
    borderTopEndRadius: radius['3xl'],
    // Clips the scrolling content to the rounded top. No elevation here, so
    // rule 11 (elevation + radius + overflow hidden) does not apply.
    overflow: 'hidden',
  },
  sheetScroll: {
    flex: 1,
  },
  sheetContent: {
    paddingHorizontal: sp.lg,
    paddingTop: sp.lg,
    gap: sp.md,
  },
});
