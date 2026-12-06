/**
 * Design System - Typography Tokens
 *
 * The one place a font, size or weight is decided (DESIGN.md §3). Screens and
 * cards take a role from `typographyStyles` through the `Text` atom's
 * variants; they never set a font family, size or weight of their own.
 */

import { Platform, type TextStyle } from 'react-native';

/** The approved weights (DESIGN.md §3.3), one bundled file each. */
export type FaceWeight = 'regular' | 'medium' | 'semibold' | 'bold';

/**
 * The bundled faces (DESIGN.md §3.1): Inter for text and numbers, Comfortaa for
 * screen and section titles, Noto Sans Arabic for Arabic (neither of the other
 * two has Arabic letters). The name is the Android asset file in
 * `android/app/src/main/assets/fonts` and the face's PostScript name, which is
 * what iOS will look up once the files are registered there.
 */
export const BUNDLED_FACES = {
  latin: {
    regular: 'Inter-Regular',
    medium: 'Inter-Medium',
    semibold: 'Inter-SemiBold',
    bold: 'Inter-Bold',
  },
  arabic: {
    regular: 'NotoSansArabic-Regular',
    medium: 'NotoSansArabic-Medium',
    semibold: 'NotoSansArabic-SemiBold',
    bold: 'NotoSansArabic-Bold',
  },
  heading: 'Comfortaa-Bold',
  /** Caveat: the automatic offer cover's type label only (DESIGN.md §13.18). */
  hand: 'Caveat-SemiBold',
} as const;

const WEIGHT_VALUE = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const satisfies Record<FaceWeight, TextStyle['fontWeight']>;

/**
 * Android only: iOS has no bundled face registered yet (no `UIAppFonts`, which
 * needs a Mac), so it keeps the system face at the same weight.
 */
const usesBundledFaces = (): boolean => Platform.OS === 'android';

/**
 * The style for a text face at one weight.
 *
 * On Android the file carries the weight, so there is no `fontWeight` beside
 * it: at 700 React Native looks for `<name>_bold.ttf` and draws the system bold
 * when there is none, and from Android 9 a heavier requested weight makes the
 * system synthesise a fake bold over the file's own.
 */
export const face = (weight: FaceWeight): TextStyle =>
  usesBundledFaces()
    ? { fontFamily: BUNDLED_FACES.latin[weight] }
    : { fontWeight: WEIGHT_VALUE[weight] };

/** Comfortaa Bold: screen and section titles only, 20px and up (§3.6). */
const headingFace = (): TextStyle =>
  usesBundledFaces() ? { fontFamily: BUNDLED_FACES.heading } : { fontWeight: WEIGHT_VALUE.bold };

/**
 * Caveat SemiBold: the automatic offer cover's type label only (§13.18). Not a
 * third display face: never a title, label or anything a task depends on.
 */
const handFace = (): TextStyle =>
  usesBundledFaces() ? { fontFamily: BUNDLED_FACES.hand } : { fontWeight: WEIGHT_VALUE.semibold };

/** Every bundled Latin face, mapped to the Arabic face that replaces it. */
const ARABIC_FACE_OF: Readonly<Record<string, string>> = {
  [BUNDLED_FACES.latin.regular]: BUNDLED_FACES.arabic.regular,
  [BUNDLED_FACES.latin.medium]: BUNDLED_FACES.arabic.medium,
  [BUNDLED_FACES.latin.semibold]: BUNDLED_FACES.arabic.semibold,
  [BUNDLED_FACES.latin.bold]: BUNDLED_FACES.arabic.bold,
  [BUNDLED_FACES.heading]: BUNDLED_FACES.arabic.bold,
  // Caveat has no Arabic letters; the cover sets Arabic in the body face anyway.
  [BUNDLED_FACES.hand]: BUNDLED_FACES.arabic.semibold,
};

/**
 * The Arabic face for a bundled face, or the family unchanged when it is not
 * one (a system face, or none on iOS). Called at render: whether the app is in
 * Arabic is only known then (see `isAppRTL`).
 */
export const arabicFaceOf = (fontFamily: string | undefined): string | undefined =>
  fontFamily === undefined ? undefined : (ARABIC_FACE_OF[fontFamily] ?? fontFamily);

/** Arabic script, the Arabic Supplement and Arabic Extended-A blocks. */
export const ARABIC_SCRIPT = /[؀-ۿݐ-ݿࢠ-ࣿ]/u;

/** Digits of one width, so a price or countdown does not jitter (§3.5). */
const TABULAR = ['tabular-nums'] as const satisfies TextStyle['fontVariant'];

// Font Family Tokens
const fontFamily = {
  primary: Platform.select({
    ios: 'SF Pro Display',
    android: 'Roboto',
    default: 'System',
  }),

  secondary: Platform.select({
    ios: 'SF Pro Text',
    android: 'Roboto',
    default: 'System',
  }),

  mono: Platform.select({
    ios: 'SF Mono',
    android: 'Roboto Mono',
    default: 'monospace',
  }),
} as const;

// Font Weight Tokens
const fontWeight = {
  thin: '100' as const,
  light: '300' as const,
  regular: '400' as const,
  medium: '500' as const,
  semibold: '600' as const,
  bold: '700' as const,
  extrabold: '800' as const,
  black: '900' as const,
} as const;

// Font Size Scale - Following 8pt grid system
const fontSize = {
  xs: 10,
  sm: 12,
  base: 14,
  md: 16,
  lg: 18,
  xl: 20,
  '2xl': 24,
  '3xl': 28,
  '4xl': 32,
  '5xl': 36,
  '6xl': 42,
  '7xl': 48,
} as const;

// Line Height Scale - Optimized for readability
// Note: React Native on Android needs higher lineHeight than web/iOS to prevent text clipping
const lineHeight = {
  none: 1,
  tight: 1.25, // Increased from 1.2 to prevent text clipping on Android
  snug: 1.4, // Increased from 1.3 to prevent text clipping on Android
  normal: 1.5, // Increased from 1.4 for better readability
  relaxed: 1.6,
  loose: 1.8,
  extraLoose: 2,
} as const;

// Letter Spacing - Platform-specific adjustments
const letterSpacing = {
  tighter: -0.5,
  tight: -0.25,
  normal: 0,
  wide: 0.25,
  wider: 0.5,
  widest: 1,
} as const;

// Typography Styles - Semantic Design Tokens
const typographyStyles = {
  // Display Styles - Large headers, hero text
  display: {
    large: {
      ...headingFace(),
      fontSize: fontSize['7xl'], // 48px
      lineHeight: 60, // Absolute pixels (48 * 1.25 = 60)
      letterSpacing: letterSpacing.tight,
    },
    medium: {
      ...headingFace(),
      fontSize: fontSize['6xl'], // 42px
      lineHeight: 52, // Absolute pixels (42 * 1.24 = 52)
      letterSpacing: letterSpacing.tight,
    },
    small: {
      ...headingFace(),
      fontSize: fontSize['5xl'], // 36px
      lineHeight: 50, // Absolute pixels (36 * 1.4 = 50)
      letterSpacing: letterSpacing.normal,
    },
  },

  // Headline Styles - Page titles, section headers
  headline: {
    large: {
      ...headingFace(),
      fontSize: fontSize['4xl'], // 32px
      lineHeight: 48, // Absolute pixels for React Native (32 * 1.5 = 48)
      letterSpacing: letterSpacing.normal,
    },
    medium: {
      ...headingFace(),
      fontSize: fontSize['3xl'], // 28px
      lineHeight: 42, // Absolute pixels (28 * 1.5 = 42)
      letterSpacing: letterSpacing.normal,
    },
    small: {
      ...headingFace(),
      fontSize: fontSize['2xl'], // 24px
      lineHeight: 36, // Absolute pixels (24 * 1.5 = 36)
      letterSpacing: letterSpacing.normal,
    },
  },

  // Title Styles - Card titles, component headers
  title: {
    large: {
      ...face('medium'),
      fontSize: fontSize.xl, // 20px
      lineHeight: 30, // Absolute pixels (20 * 1.5 = 30)
      letterSpacing: letterSpacing.normal,
    },
    medium: {
      ...face('medium'),
      fontSize: fontSize.lg, // 18px
      lineHeight: 27, // Absolute pixels (18 * 1.5 = 27)
      letterSpacing: letterSpacing.normal,
    },
    small: {
      ...face('medium'),
      fontSize: fontSize.md, // 16px
      lineHeight: 24, // Absolute pixels (16 * 1.5 = 24)
      letterSpacing: letterSpacing.wide,
    },
  },

  // Body Styles - Main content text
  body: {
    large: {
      ...face('regular'),
      fontSize: fontSize.md, // 16px
      lineHeight: 24, // Absolute pixels (16 * 1.5 = 24)
      letterSpacing: letterSpacing.normal,
    },
    medium: {
      ...face('regular'),
      fontSize: fontSize.base, // 14px
      lineHeight: 21, // Absolute pixels (14 * 1.5 = 21)
      letterSpacing: letterSpacing.normal,
    },
    small: {
      ...face('regular'),
      fontSize: fontSize.sm, // 12px
      lineHeight: 18, // Absolute pixels (12 * 1.5 = 18)
      letterSpacing: letterSpacing.normal,
    },
  },

  // Label Styles - Form labels, buttons, small UI text
  label: {
    large: {
      ...face('medium'),
      fontSize: fontSize.base, // 14
      lineHeight: 21, // 14 × 1.5 — absolute pixels required by React Native
      letterSpacing: letterSpacing.wide,
    },
    medium: {
      ...face('medium'),
      fontSize: fontSize.sm, // 12
      lineHeight: 18, // 12 × 1.5 — absolute pixels required by React Native
      letterSpacing: letterSpacing.wide,
    },
    small: {
      ...face('medium'),
      fontSize: fontSize.xs, // 10
      lineHeight: 15, // 10 × 1.5 — absolute pixels required by React Native
      letterSpacing: letterSpacing.wider,
    },
  },

  // Food-Specific Typography
  price: {
    original: {
      ...face('regular'),
      fontSize: fontSize.sm, // 12
      lineHeight: 18, // 12 × 1.5 — absolute pixels required by React Native
      letterSpacing: letterSpacing.normal,
      textDecorationLine: 'line-through' as const,
      fontVariant: TABULAR,
    },
    discounted: {
      ...face('bold'),
      fontSize: fontSize.lg, // 18
      lineHeight: 27, // 18 × 1.5 — absolute pixels required by React Native
      letterSpacing: letterSpacing.normal,
      fontVariant: TABULAR,
    },
    savings: {
      ...face('semibold'),
      fontSize: fontSize.sm, // 12
      lineHeight: 18, // 12 × 1.5 — absolute pixels required by React Native
      letterSpacing: letterSpacing.normal,
      fontVariant: TABULAR,
    },
  },

  // Status & Badge Typography
  badge: {
    ...face('semibold'),
    fontSize: fontSize.xs, // 10
    lineHeight: 14, // compact but safe — absolute pixels required by React Native
    letterSpacing: letterSpacing.wider,
    textTransform: 'uppercase' as const,
  },

  // Code & Monospace
  code: {
    fontFamily: fontFamily.mono,
    fontSize: fontSize.sm, // 12
    fontWeight: fontWeight.regular,
    lineHeight: 18, // 12 × 1.5 — absolute pixels required by React Native
    letterSpacing: letterSpacing.normal,
  },

  /**
   * Roles (DESIGN.md §3.4, §3.5): what a screen or card asks for by name, so
   * every card title, paragraph and price in the app is set the same way.
   * Paragraphs are `body.medium` / `body.small`, labels `label.*`.
   */
  role: {
    /** Screen header. Comfortaa, 20px and up only. */
    screenTitle: {
      ...headingFace(),
      fontSize: fontSize['2xl'], // 24
      lineHeight: 34, // 24 × 1.4
      letterSpacing: letterSpacing.normal,
    },
    /** Section header on a screen ("Urgent deals"). */
    sectionTitle: {
      ...headingFace(),
      fontSize: fontSize.xl, // 20
      lineHeight: 28, // 20 × 1.4
      letterSpacing: letterSpacing.normal,
    },
    /**
     * The shop name on the automatic offer cover (§13.18): the one Comfortaa
     * below 20px, because it is part of a picture, not text read at length.
     */
    coverName: {
      ...headingFace(),
      fontSize: fontSize.md, // 16
      lineHeight: 20, // 16 × 1.25, two lines fit the smallest card's cover
      letterSpacing: letterSpacing.normal,
    },
    /** The shop type on the automatic offer cover, in handwriting (§13.18). Latin only. */
    coverTypeHand: {
      ...handFace(),
      fontSize: fontSize.lg, // 18
      lineHeight: 22, // 18 × 1.22
      letterSpacing: letterSpacing.normal,
    },
    /** The shop type on the automatic offer cover in Arabic: the body face, never Caveat. */
    coverTypeBody: {
      ...face('semibold'),
      fontSize: fontSize.sm, // 12
      lineHeight: 18, // 12 × 1.5
      letterSpacing: letterSpacing.normal,
    },
    /** A card's name line: store, offer, order. */
    cardTitle: {
      ...face('semibold'),
      fontSize: fontSize.md, // 16
      lineHeight: 22, // 16 × 1.375
      letterSpacing: letterSpacing.normal,
    },
    /** Text on a button. */
    button: {
      ...face('semibold'),
      fontSize: fontSize.base, // 14
      lineHeight: 20, // 14 × 1.43
      letterSpacing: letterSpacing.wide,
    },
    /** The price a customer pays, on a card or a row. */
    price: {
      ...face('bold'),
      fontSize: fontSize.lg, // 18
      lineHeight: 24, // 18 × 1.33
      letterSpacing: letterSpacing.normal,
      fontVariant: TABULAR,
    },
    /** The one price a screen is about: offer details, the checkout total. */
    priceLarge: {
      ...face('bold'),
      fontSize: fontSize['2xl'], // 24
      lineHeight: 32, // 24 × 1.33
      letterSpacing: letterSpacing.normal,
      fontVariant: TABULAR,
    },
    /** The price before the discount, struck through. */
    priceOriginal: {
      ...face('regular'),
      fontSize: fontSize.sm, // 12
      lineHeight: 18, // 12 × 1.5
      letterSpacing: letterSpacing.normal,
      textDecorationLine: 'line-through' as const,
      fontVariant: TABULAR,
    },
    /** Any other figure: quantity, countdown, distance, rating, points. */
    number: {
      ...face('semibold'),
      fontSize: fontSize.base, // 14
      lineHeight: 20, // 14 × 1.43
      letterSpacing: letterSpacing.normal,
      fontVariant: TABULAR,
    },
    /** A headline figure: bags saved, earnings, impact. */
    stat: {
      ...face('bold'),
      fontSize: fontSize['3xl'], // 28
      lineHeight: 36, // 28 × 1.29
      letterSpacing: letterSpacing.normal,
      fontVariant: TABULAR,
    },
  },
} as const;

// Platform-specific adjustments
const platformTypography = {
  ios: {
    // iOS uses different line height calculations
    adjustments: {
      lineHeightMultiplier: 1.1,
      baseFontSize: 17, // iOS default body text size
    },

    // iOS-specific text styles
    navigation: {
      title: {
        fontFamily: fontFamily.primary,
        fontSize: fontSize.lg,
        fontWeight: fontWeight.semibold,
        lineHeight: lineHeight.snug,
      },

      largeTitle: {
        fontFamily: fontFamily.primary,
        fontSize: fontSize['4xl'],
        fontWeight: fontWeight.bold,
        lineHeight: lineHeight.tight,
      },
    },
  },

  android: {
    // Android Material Design text styles
    adjustments: {
      lineHeightMultiplier: 1.0,
      baseFontSize: 16, // Material Design default
    },

    // Material Design text styles
    navigation: {
      title: {
        fontFamily: fontFamily.primary,
        fontSize: fontSize.xl,
        fontWeight: fontWeight.medium,
        lineHeight: lineHeight.normal,
      },
    },
  },
} as const;

// Export all typography tokens
export const typographyTokens = {
  fontFamily,
  fontWeight,
  fontSize,
  lineHeight,
  letterSpacing,
  styles: typographyStyles,
  platform: platformTypography,
} as const;
