/**
 * DeliveryCodeField - the customer's code, typed by the driver at the door.
 *
 * The right code is what marks the order delivered (and a cash order paid in
 * full: a driver always collects the whole amount, owner rule 2026-11-04), so
 * the driver types only the code, no amount. It sits on the active-order
 * screen itself, above the "Delivered" button, with no sheet in between
 * (owner rule 2026-11-04: fewest screens).
 *
 * Controlled: the screen owns the code, because the button under the field
 * sends it. Four digits for a new order, six for one placed before the change
 * (`utils/handoverCode`); an Arabic keyboard's digits count as the same code.
 * A refusal (wrong code, locked order, anything else) shows under the field,
 * translated, and clears as soon as the driver edits the code.
 */

import React, { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, TextInput, View } from 'react-native';

import { Icon, Text } from '@/design-system/components/atoms';
import { TEXT_INPUT_RESET } from '@/design-system/components/atoms/Input/textInputReset';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';
import { toHandoverCodeInput } from '@/utils/handoverCode';

const { base: sp, radius } = spacingTokens;

export interface DeliveryCodeFieldProps {
  value: string;
  onChangeCode: (code: string) => void;
  /** Translation key of the last refusal, or null. */
  errorKey: string | null;
  /** Clears a previous refusal as soon as the driver edits the code. */
  onClearError: () => void;
  /** False while a request is in flight. */
  editable: boolean;
  /** False while the keyboard is up, so the field and its button fit above it. */
  showHint: boolean;
}

const DeliveryCodeFieldComponent: React.FC<DeliveryCodeFieldProps> = ({
  value,
  onChangeCode,
  errorKey,
  onClearError,
  editable,
  showHint,
}) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const hasError = errorKey !== null;

  const handleChangeText = useCallback(
    (text: string) => {
      onChangeCode(toHandoverCodeInput(text));
      // A stale refusal under a code the driver is already rewriting misleads.
      if (hasError) onClearError();
    },
    [hasError, onChangeCode, onClearError],
  );

  return (
    <View testID='delivery-code-field'>
      <Text variant='label.medium' weight='semibold' style={styles.label}>
        {t('driver.deliveryCodeLabel')}
      </Text>
      {showHint ? (
        <Text variant='body.small' style={styles.hint}>
          {t('driver.deliveryCodeHint')}
        </Text>
      ) : null}
      <TextInput
        style={[styles.input, hasError && styles.inputError]}
        value={value}
        onChangeText={handleChangeText}
        keyboardType='number-pad'
        placeholder={t('driver.deliveryCodePlaceholder')}
        placeholderTextColor={styles.placeholder.color}
        editable={editable}
        textAlign='center'
        accessibilityLabel={t('driver.a11yDeliveryCodeInput')}
        accessibilityHint={t('driver.a11yDeliveryCodeInputHint')}
      />
      {hasError ? (
        <View style={styles.errorRow} accessibilityLiveRegion='polite'>
          <Icon
            name='alert-circle'
            family='Ionicons'
            size={16}
            color={styles.errorText.color as string}
          />
          <Text variant='body.small' style={styles.errorText}>
            {t(errorKey)}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

export const DeliveryCodeField = memo(DeliveryCodeFieldComponent);
DeliveryCodeField.displayName = 'DeliveryCodeField';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    label: {
      color: c.onSurface,
      marginBottom: sp.xxs,
    },
    hint: {
      color: c.onSurfaceVariant,
      marginBottom: sp.sm,
    },
    // A TextInput cannot be the Text atom, so the role is spread: the code is a
    // headline figure (DESIGN.md §3.5), as in the consumer's pickup field.
    input: {
      ...typographyTokens.styles.role.stat,
      ...TEXT_INPUT_RESET,
      // min, not fixed: the figure grows with the phone's font size.
      minHeight: 56,
      borderWidth: 1.5,
      borderColor: c.outline,
      borderRadius: radius.lg,
      letterSpacing: sp.sm,
      backgroundColor: c.surfaceVariant,
      color: c.onSurface,
    },
    inputError: {
      borderColor: c.error,
    },
    placeholder: {
      color: c.onSurfaceVariant,
    },
    errorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp.xs,
      marginTop: sp.sm,
    },
    errorText: {
      flex: 1,
      color: c.error,
    },
  }),
);
