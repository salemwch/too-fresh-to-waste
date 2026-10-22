/**
 * OrderIssueReasonCard - one choice in the "What went wrong?" radio group.
 *
 * A large card (icon, short label, one-line hint) rather than a plain radio
 * row: the people reporting are upset and in a hurry, and the hint removes the
 * guesswork between close reasons. Selected state is a filled background, a
 * primary border AND a check mark, so it never rests on colour alone
 * (DESIGN.md 12 "Selected"), and is announced as a checked radio.
 *
 * Memoised with a stable `onSelect(reason)`, so tapping one card re-renders
 * only the two cards whose `selected` changed.
 */

import React, { useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

import type { OrderIssueReason } from '@foodwaste/shared';

const { base: sp, radius, touchTarget, sizing } = spacingTokens;

export interface OrderIssueReasonCardProps {
  reason: OrderIssueReason;
  icon: string;
  label: string;
  hint: string;
  selected: boolean;
  disabled: boolean;
  onSelect: (reason: OrderIssueReason) => void;
}

const OrderIssueReasonCardComponent: React.FC<OrderIssueReasonCardProps> = ({
  reason,
  icon,
  label,
  hint,
  selected,
  disabled,
  onSelect,
}) => {
  const styles = useStyles();
  const { colors } = useTheme();
  const handlePress = useCallback(() => onSelect(reason), [onSelect, reason]);

  return (
    <Pressable
      onPress={handlePress}
      disabled={disabled}
      style={[styles.card, selected && styles.cardSelected]}
      accessibilityRole='radio'
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={label}
      accessibilityHint={hint}
      testID={`order-issue-reason-${reason}`}
    >
      <Icon
        name={icon}
        family='Ionicons'
        size={sizing.icon.lg}
        color={colors.primary}
        accessibilityElementsHidden
        importantForAccessibility='no'
      />
      <View style={styles.text}>
        <Text variant='body' size='md' weight='semibold' style={styles.label}>
          {label}
        </Text>
        <Text variant='body' size='sm' style={styles.hint}>
          {hint}
        </Text>
      </View>
      {/* The app's radio pattern (VoteBottomSheet, ReportProblemSheet): a check
          when chosen, a ring when not. */}
      {selected ? (
        <Icon
          name='checkmark-circle'
          family='Ionicons'
          size={sizing.icon.lg}
          color={colors.primary}
          accessibilityElementsHidden
          importantForAccessibility='no'
        />
      ) : (
        <View style={styles.radioRing} />
      )}
    </Pressable>
  );
};

export const OrderIssueReasonCard = React.memo(OrderIssueReasonCardComponent);
OrderIssueReasonCard.displayName = 'OrderIssueReasonCard';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp[3],
      minHeight: touchTarget.large,
      paddingHorizontal: sp.md,
      paddingVertical: sp[3],
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.outlineVariant,
      backgroundColor: c.surface,
    },
    cardSelected: {
      borderColor: c.primary,
      backgroundColor: c.primaryContainer,
    },
    text: {
      flex: 1,
      gap: sp.xxs,
    },
    label: {
      color: c.onSurface,
    },
    hint: {
      color: c.onSurfaceVariant,
    },
    radioRing: {
      width: sizing.icon.lg,
      height: sizing.icon.lg,
      borderRadius: radius.full,
      borderWidth: 2,
      borderColor: c.outline,
    },
  }),
);
