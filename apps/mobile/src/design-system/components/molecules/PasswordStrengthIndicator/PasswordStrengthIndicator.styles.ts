/**
 * PasswordStrengthIndicator Styles
 */

import { StyleSheet } from 'react-native';

import type { ThemeContextValue } from '../../../types';

export const createPasswordStrengthIndicatorStyles = (
  theme: ThemeContextValue,
  _dropdownMode = false,
) =>
  StyleSheet.create({
    container: {
      width: '100%',
      marginVertical: theme.spacing.md,
    },
    // Dropdown mode styles
    dropdownContainer: {
      width: '100%',
      marginTop: 0,
      zIndex: 1000,
    },
    dropdownCard: {
      backgroundColor: theme.colors.surface,
      borderRadius: 8,
      padding: 8,
      ...theme.shadows.component.card.elevated,
      borderWidth: 1,
      borderColor: theme.colors.outlineVariant,
    },
    dropdownRulesContainer: {
      gap: 3,
    },
    dropdownRuleItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 2,
      paddingHorizontal: 6,
      borderRadius: 4,
    },
    dropdownRuleIconContainer: {
      width: 16,
      height: 16,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
      marginEnd: 6,
    },
    dropdownRuleText: {
      flex: 1,
      color: theme.colors.onSurface,
    },
    dropdownProgressBarContainer: {
      marginTop: 8,
      paddingTop: 8,
      borderTopWidth: 1,
      borderTopColor: theme.colors.outlineVariant,
    },
    // Success cue banner (shown when all requirements are met)
    successCue: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 6,
      paddingHorizontal: 8,
      marginBottom: 6,
      borderRadius: 6,
      backgroundColor: theme.colors.successContainer,
      borderWidth: 1,
      borderColor: theme.colors.success,
    },
    successCueText: {
      color: theme.colors.onSuccessContainer,
      marginStart: 6,
    },
    progressBarContainer: {
      marginBottom: theme.spacing.md,
    },
    progressBarLabel: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.xs,
    },
    strengthLabel: {
      color: theme.colors.onSurface,
    },
    progressBarWrapper: {
      height: 8,
      backgroundColor: theme.colors.surfaceVariant,
      borderRadius: 4,
      overflow: 'hidden',
    },
    rulesContainer: {
      marginTop: theme.spacing.sm,
    },
    rulesSectionTitle: {
      color: theme.colors.onSurface,
      marginBottom: theme.spacing.sm,
    },
    ruleItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.xs,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: 6,
      marginBottom: theme.spacing.xs,
    },
    ruleItemMet: {
      backgroundColor: theme.colors.successContainer || 'rgba(76, 175, 80, 0.1)',
    },
    ruleItemUnmet: {
      backgroundColor: theme.colors.surfaceVariant,
    },
    ruleIconContainer: {
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      marginEnd: theme.spacing.sm,
    },
    ruleText: {
      flex: 1,
      color: theme.colors.onSurface,
    },
    // Met rules are set in the medium weight by the Text atom's `weight`.
    ruleTextMet: {
      color: theme.colors.onSurface,
    },
    ruleTextUnmet: {
      color: theme.colors.onSurfaceVariant,
    },
    checkIcon: {
      // Animated icon styles
    },
    feedbackContainer: {
      marginTop: theme.spacing.md,
      padding: theme.spacing.sm,
      borderRadius: 8,
      backgroundColor: theme.colors.surfaceVariant,
    },
    feedbackText: {
      color: theme.colors.onSurfaceVariant,
    },
    // Medium weight once valid, through the Text atom's `weight`.
    feedbackTextSuccess: {
      color: theme.colors.primary,
    },
    feedbackTextWarning: {
      color: theme.colors.error, // Use error color as warning
    },
    basicRulesContainer: {
      marginBottom: theme.spacing.sm,
    },
    advancedRulesContainer: {
      marginTop: theme.spacing.xs,
      paddingTop: theme.spacing.sm,
      borderTopWidth: 1,
      borderTopColor: theme.colors.outlineVariant,
    },
    warningBanner: {
      marginTop: theme.spacing.md,
      padding: theme.spacing.sm,
      borderRadius: 8,
      backgroundColor: theme.colors.warningContainer,
      borderWidth: 1,
      borderColor: theme.colors.warning,
      flexDirection: 'row',
      alignItems: 'center',
    },
    warningBannerText: {
      flex: 1,
      color: theme.colors.onWarningContainer,
      marginStart: theme.spacing.sm,
    },
  });
