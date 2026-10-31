/**
 * Input Component - Styles
 */

import { Platform, StyleSheet } from 'react-native';

import type { InputVariant, InputSize, InputState } from './Input.types';
import { TEXT_INPUT_RESET } from './textInputReset';
import type { ThemeContextValue } from '../../../types';

export const createInputStyles = (
  theme: ThemeContextValue,
  variant: InputVariant,
  size: InputSize,
  state: InputState,
  fullWidth: boolean = false,
  hasLeftIcon: boolean = false,
  hasRightIcon: boolean = false,
  multiline: boolean = false,
) => {
  const { colors, spacing, typography, shadows } = theme;

  // The typed text takes a body role by size (DESIGN.md §3.4). A TextInput
  // cannot be the Text atom, so the role is spread here.
  const inputTextRole = {
    xs: typography.styles.body.small,
    sm: typography.styles.body.small,
    md: typography.styles.body.medium,
    lg: typography.styles.body.large,
    xl: typography.styles.body.large,
  }[size];

  // Size variations
  const sizeStyles = {
    xs: {
      paddingHorizontal: spacing.base.sm,
      paddingVertical: spacing.base.xs,
      minHeight: spacing.sizing.input.sm - 8,
    },
    sm: {
      paddingHorizontal: spacing.base.md,
      paddingVertical: spacing.base.sm,
      minHeight: spacing.sizing.input.sm,
    },
    md: {
      paddingHorizontal: spacing.base.md,
      paddingVertical: spacing.base.md,
      minHeight: spacing.sizing.input.md,
    },
    lg: {
      paddingHorizontal: spacing.base.lg,
      paddingVertical: spacing.base.md,
      minHeight: spacing.sizing.input.lg,
    },
    xl: {
      paddingHorizontal: spacing.base.lg,
      paddingVertical: spacing.base.lg,
      minHeight: spacing.sizing.input.lg + 8,
    },
  };

  // Variant styles
  const variantStyles = {
    default: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor:
        state === 'error'
          ? colors.error
          : state === 'focused'
            ? colors.primary
            : state === 'disabled'
              ? colors.base.neutral[300]
              : colors.outline,
      borderRadius: spacing.radius.md,
    },
    filled: {
      backgroundColor:
        state === 'focused'
          ? colors.surfaceVariant
          : state === 'disabled'
            ? colors.base.neutral[100]
            : colors.surfaceContainer,
      borderWidth: 0,
      borderBottomWidth: 2,
      borderBottomColor:
        state === 'error'
          ? colors.error
          : state === 'focused'
            ? colors.primary
            : state === 'disabled'
              ? colors.base.neutral[300]
              : colors.outline,
      borderRadius: spacing.radius.sm,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
    },
    outlined: {
      backgroundColor: colors.surface,
      borderWidth: 2,
      borderColor:
        state === 'error'
          ? colors.error
          : state === 'focused'
            ? colors.primary
            : state === 'disabled'
              ? colors.base.neutral[300]
              : colors.outline,
      borderRadius: spacing.radius.md,
    },
  };

  // State-specific adjustments
  const stateStyles = {
    default: {},
    focused: {
      ...shadows.component.input.focused,
    },
    error: {
      ...shadows.component.input.error,
    },
    disabled: {
      opacity: 0.6,
    },
  };

  // Platform-specific adjustments
  const platformStyles = Platform.select({
    ios: {
      // iOS-specific input styles
      shadowColor: state === 'focused' ? colors.primary : 'transparent',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: state === 'focused' ? 0.1 : 0,
      shadowRadius: 4,
    },
    android: {
      // Android-specific input styles
      elevation: state === 'focused' ? 2 : 0,
    },
    default: {},
  });

  // Text styles
  const textStyle = {
    ...inputTextRole,
    color: state === 'disabled' ? colors.onSurfaceVariant : colors.base.neutral[900], // Darker color for better visibility
    flex: 1,
    textAlignVertical: TEXT_INPUT_RESET.textAlignVertical,
    includeFontPadding: TEXT_INPUT_RESET.includeFontPadding,
  };

  // Label styles: the type is the label.medium role, set by the Text atom.
  const labelStyle = {
    color:
      state === 'error'
        ? colors.error
        : state === 'focused'
          ? colors.primary
          : colors.onSurfaceVariant,
    marginBottom: spacing.base.xs,
  };

  // Helper/Error text styles: the type is the body.small role, set by the Text atom.
  const helperTextStyle = {
    color: state === 'error' ? colors.error : colors.onSurfaceVariant,
    marginTop: spacing.base.xs,
  };

  return StyleSheet.create({
    container: {
      width: fullWidth ? '100%' : undefined,
    },
    labelRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      // A flex child is flexShrink: 0 by default in React Native, so at an
      // enlarged font scale the label kept its intrinsic width and was clipped
      // by the row - "Password" rendered as "Passw". Wrapping is the correct
      // behaviour for a form label; truncating it is not.
      flexWrap: 'wrap',
    },
    label: { ...labelStyle, flexShrink: 1 },
    inputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      height: sizeStyles[size].minHeight, // Fixed height, not minHeight
      ...variantStyles[variant],
      ...stateStyles[state],
      ...platformStyles,
      paddingVertical: 0, // Remove vertical padding to maintain exact height
      paddingStart: hasLeftIcon ? spacing.base.sm : sizeStyles[size].paddingHorizontal,
      paddingEnd: hasRightIcon ? spacing.base.sm : sizeStyles[size].paddingHorizontal,
      overflow: 'hidden', // Prevent children from overflowing
      // A multi-line field is a textarea (DESIGN.md §5.1, §13.2): min 80px and
      // growing with the text. The fixed one-line height clipped and centred a
      // taller text box, hiding the first line of what was typed.
      ...(multiline
        ? {
            height: undefined,
            minHeight: spacing.base['5xl'],
            alignItems: 'stretch' as const,
            paddingVertical: spacing.base.xs,
          }
        : {}),
    },
    input: {
      ...textStyle,
      paddingHorizontal: 0,
      paddingVertical: TEXT_INPUT_RESET.paddingVertical, // let textAlignVertical center the text
      margin: 0,
      height: '100%', // Take full height of container
      minWidth: 0, // Allow input to shrink below content width
      ...(multiline ? { height: undefined, textAlignVertical: 'top' as const } : {}),
    },
    leftIconContainer: {
      marginEnd: spacing.base.sm,
      justifyContent: 'center',
      alignItems: 'center',
      flexShrink: 0, // Prevent icon from shrinking
      height: sizeStyles[size].minHeight, // Fixed height matching container
    },
    rightIconContainer: {
      marginStart: spacing.base.sm,
      justifyContent: 'center',
      alignItems: 'center',
      flexShrink: 0, // Prevent icon from shrinking
      height: sizeStyles[size].minHeight, // Fixed height matching container
    },
    helperText: helperTextStyle,
    errorText: {
      ...helperTextStyle,
      color: colors.error,
    },
    requiredAsterisk: {
      color: colors.error,
    },
  });
};
