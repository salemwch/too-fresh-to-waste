/**
 * DriverChoice - one answer in a driver sheet's radio group.
 *
 * The app's radio pattern (VoteBottomSheet): a check when chosen, a ring when
 * not, both glyph-free or already in the shipped icon subset. Takes its value
 * and a stable `onSelect`, so a list of them allocates no handler per render.
 */

import React, { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';

const { base: sp, radius, touchTarget } = spacingTokens;

export interface DriverChoiceProps<T extends string> {
  label: string;
  value: T;
  selected: boolean;
  onSelect: (value: T) => void;
}

function DriverChoiceComponent<T extends string>({
  label,
  value,
  selected,
  onSelect,
}: DriverChoiceProps<T>) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { t } = useTranslation();
  const press = useCallback(() => onSelect(value), [onSelect, value]);

  return (
    <Pressable
      onPress={press}
      style={[styles.choice, selected && styles.choiceSelected]}
      accessibilityRole='radio'
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      accessibilityHint={t('driver.a11yChoiceHint')}
    >
      {selected ? (
        <Icon name='checkmark-circle' family='Ionicons' size={22} color={colors.primary} />
      ) : (
        <View style={styles.radioRing} />
      )}
      <Text variant='body.medium' style={styles.choiceText}>
        {label}
      </Text>
    </Pressable>
  );
}

export const DriverChoice = memo(DriverChoiceComponent) as typeof DriverChoiceComponent;

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    choice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp.sm,
      minHeight: touchTarget.minimum,
      paddingHorizontal: sp.sm,
      paddingVertical: sp.xs,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.outlineVariant,
      backgroundColor: c.surface,
    },
    choiceSelected: {
      borderColor: c.primary,
      backgroundColor: c.primaryContainer,
    },
    radioRing: {
      width: 22,
      height: 22,
      borderRadius: radius.full,
      borderWidth: 2,
      borderColor: c.outline,
    },
    choiceText: {
      flex: 1,
      color: c.onSurface,
    },
  }),
);
