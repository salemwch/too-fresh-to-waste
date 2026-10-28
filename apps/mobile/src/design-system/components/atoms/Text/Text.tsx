/**
 * Text Component
 * Typography component with theme-aware styling
 */

import React, { forwardRef } from 'react';
import {
  StyleSheet,
  Text as RNText,
  type StyleProp,
  type TextInstance,
  type TextStyle,
} from 'react-native';

import { isAppRTL } from '@/i18n/direction';

import { useTheme } from '../../../providers';
import { ARABIC_SCRIPT, arabicFaceOf, face, type FaceWeight } from '../../../tokens/typography';

import type { TextProps } from './Text.types';
import type { TypographyVariant, UseThemeReturn } from '../../../types';
import type { ThemeContextValue } from '../../../types';

// Helper function to get style from typography variant
const getVariantStyle = (variant: TypographyVariant, typography: UseThemeReturn['typography']) => {
  const shorthandVariantMap = {
    body: typography.styles.body.medium,
    caption: typography.styles.body.small,
    code: typography.styles.code,
    display: typography.styles.display.medium,
    headline: typography.styles.headline.medium,
    label: typography.styles.label.medium,
    title: typography.styles.title.medium,
    badge: typography.styles.badge,
  } as const;

  if (variant in shorthandVariantMap) {
    return shorthandVariantMap[variant as keyof typeof shorthandVariantMap];
  }

  if (variant in typography.styles.role) {
    return typography.styles.role[variant as keyof typeof typography.styles.role];
  }

  const [category, sizeToken] = variant.split('.') as [
    'body' | 'display' | 'headline' | 'label' | 'title',
    'large' | 'medium' | 'small' | undefined,
  ];

  if (sizeToken !== undefined) {
    return typography.styles[category][sizeToken];
  }

  return typography.styles.body.medium;
};

/**
 * The bundled face for a `weight` override. Only four weights are approved
 * (DESIGN.md §3.3) and bundled, so the others take the nearest one.
 */
const FACE_FOR_WEIGHT: Readonly<Record<NonNullable<TextProps['weight']>, FaceWeight>> = {
  thin: 'regular',
  light: 'regular',
  regular: 'regular',
  medium: 'medium',
  semibold: 'semibold',
  bold: 'bold',
  extrabold: 'bold',
  black: 'bold',
};

/**
 * Text in Arabic takes Noto Sans Arabic at the same weight: Inter and Comfortaa
 * have no Arabic letters. Arabic when the app is in Arabic, or when the text
 * itself is (a store called "مخبزة البحيرة" in the English app), with no letter
 * spacing. Decided here,
 * at render, because the app's language is only known then.
 */
const arabicFace = (children: React.ReactNode, style: StyleProp<TextStyle>): TextStyle | null => {
  const isArabic = isAppRTL() || (typeof children === 'string' && ARABIC_SCRIPT.test(children));
  if (!isArabic) return null;
  const fontFamily = arabicFaceOf(StyleSheet.flatten(style)?.fontFamily);
  // Arabic letters join; the tracking a label or badge role adds pulls them
  // apart, so Arabic text is never spaced.
  return { letterSpacing: 0, ...(fontFamily === undefined ? {} : { fontFamily }) };
};

/**
 * Map a `color` prop onto the theme.
 *
 * Accepts three things, in this order:
 *   - a semantic name  `color='secondary'`  -> the theme role
 *   - a raw value      `color='#FF0000'`     -> passed through untouched
 *   - nothing                                 -> `onSurface`
 *
 * The pass-through branch matters: the prop is typed `string`, callers do use
 * literal values, and silently swallowing one would be the same class of bug
 * this function exists to fix.
 */
const resolveTextColor = (
  color: string | undefined,
  colors: ThemeContextValue['colors'],
): string => {
  if (color === undefined) return colors.onSurface;

  switch (color) {
    case 'primary':
      return colors.primary;
    case 'secondary':
      // Secondary *text*, not the brand secondary: every call site is a
      // description, caption or helper line.
      return colors.onSurfaceVariant;
    case 'error':
      return colors.error;
    case 'warning':
      return colors.warning;
    case 'success':
      return colors.success;
    case 'white':
      // Deliberately literal - used for text on brand grounds, which stay brand
      // coloured in both themes.
      return colors.base.neutral[0];
    default:
      return color;
  }
};

export const Text = forwardRef<TextInstance, TextProps>(
  (
    {
      variant = 'body.medium',
      color,
      align = 'left',
      decoration,
      transform,
      weight,
      letterSpacing,
      italic = false,
      numberOfLines,
      ellipsizeMode = 'tail',
      selectable = false,
      style,
      children,
      testID,
      accessibilityLabel,
      accessibilityHint,
      accessibilityRole = 'text',
      ...rest
    },
    ref,
  ) => {
    const theme = useTheme();
    const { colors, typography } = theme;

    // Get base style from variant
    const variantStyle = getVariantStyle(variant, typography);

    // Build complete text style
    const textStyle = {
      // Base variant styles
      ...variantStyle,

      // Color override - semantic name, raw value, or the default
      color: resolveTextColor(color, colors),

      // Alignment
      textAlign: align,

      // Decoration and transform only when asked for: a default of 'none' here
      // wiped the variant's own (the struck-through original price, the
      // uppercase badge).
      ...(decoration !== undefined ? { textDecorationLine: decoration } : {}),
      ...(transform !== undefined ? { textTransform: transform } : {}),

      // Weight override: the bundled face of that weight, never a fontWeight
      // beside one (see `face`).
      ...(weight !== undefined ? face(FACE_FOR_WEIGHT[weight]) : {}),

      // Letter spacing override
      ...(letterSpacing !== undefined ? { letterSpacing } : {}),

      // Italic style
      ...(italic ? { fontStyle: 'italic' as const } : {}),
    };

    return (
      <RNText
        ref={ref}
        style={[textStyle, style, arabicFace(children, [textStyle, style])]}
        numberOfLines={numberOfLines}
        ellipsizeMode={ellipsizeMode}
        selectable={selectable}
        testID={testID}
        accessibilityLabel={
          accessibilityLabel ?? (typeof children === 'string' ? children : undefined)
        }
        accessibilityHint={accessibilityHint}
        accessibilityRole={accessibilityRole}
        {...rest}
      >
        {children}
      </RNText>
    );
  },
);

Text.displayName = 'Text';
