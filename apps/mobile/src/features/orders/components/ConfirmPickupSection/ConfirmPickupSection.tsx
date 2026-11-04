/**
 * ConfirmPickupSection — the merchant-supplied pickup code.
 *
 * Four mutually exclusive states, in priority order:
 *   confirmed - already handed over, nothing left to do
 *   expired   - the window closed; the code is dead and the input is gone. Also
 *               shown on a delivery order, in its own words: nobody picks one up
 *   locked    - five wrong codes (`order.pickupLocked`); no input until the shop
 *               or support unlocks it
 *   default   - the code entry itself: four digits, or six for an order placed
 *               before the change (`utils/handoverCode`)
 *
 * Expiry beats the input deliberately. `isOrderExpired` is time-based and flips
 * while the screen is open, so the field disappears the moment the window closes
 * rather than accepting a code the backend will reject.
 */

import React, { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, TextInput, View } from 'react-native';

import { Button, Card, Icon, Text } from '@/design-system/components/atoms';
import { TEXT_INPUT_RESET } from '@/design-system/components/atoms/Input/textInputReset';
import { useTheme } from '@/design-system/providers';
import { isCompleteHandoverCode, toHandoverCodeInput } from '@/utils/handoverCode';

import { cardStyles } from '../OrderDetailCards/cardStyles';
import { getPickupErrorKey } from '../../utils/orderStatus';

import type { InlinePickupError } from '../../utils/orderStatus';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { typographyTokens } from '@/design-system/tokens/typography';

const { base: sp } = spacingTokens;

/** Fallbacks for when the theme has not resolved a palette entry. */
const FALLBACK_SUCCESS = colorTokens.base.success[500];
const FALLBACK_ERROR = colorTokens.base.error[500];
const FALLBACK_BORDER = colorTokens.base.neutral[300];
const FALLBACK_TEXT = colorTokens.base.neutral[1000];
const FALLBACK_PLACEHOLDER = colorTokens.light.onSurfaceVariant;
const CODE_INPUT_BACKGROUND = colorTokens.base.neutral[50];

const styles = StyleSheet.create({
  successRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  successText: {
    color: FALLBACK_SUCCESS,
  },
  expiredRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
    paddingVertical: 4,
  },
  expiredTextContainer: {
    flex: 1,
    gap: 2,
  },
  confirmHint: {
    marginBottom: sp[3],
  },
  // A TextInput cannot be the Text atom, so the role is spread: the code is a
  // headline figure (DESIGN.md §3.5), as in the OTP boxes. The wide spacing
  // keeps the digits apart for reading aloud at the counter.
  codeInput: {
    ...typographyTokens.styles.role.stat,
    ...TEXT_INPUT_RESET,
    // min, not fixed: the figure grows with the phone's font size.
    minHeight: 56,
    borderWidth: 1.5,
    borderRadius: 12,
    letterSpacing: 8,
    backgroundColor: CODE_INPUT_BACKGROUND,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 4,
  },
  inlineErrorText: {
    flex: 1,
  },
  confirmButton: {
    marginTop: 16,
  },
});

export interface ConfirmPickupSectionProps {
  onConfirm: (code: string) => void;
  /** Clears a previous failure as soon as the user edits the code. */
  onClearError: () => void;
  isLoading: boolean;
  errorCode: InlinePickupError | null;
  isConfirmed: boolean;
  isExpired: boolean;
  isLocked: boolean;
  /** Which expired copy: the delivery window, not the pickup one. */
  isDelivery: boolean;
}

const ConfirmPickupSectionComponent: React.FC<ConfirmPickupSectionProps> = ({
  onConfirm,
  onClearError,
  isLoading,
  errorCode,
  isConfirmed,
  isExpired,
  isLocked,
  isDelivery,
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const [code, setCode] = useState('');

  const errorColor = theme.colors.base?.error?.[500] ?? FALLBACK_ERROR;

  const handleChangeText = useCallback(
    (text: string) => {
      // ASCII digits only: an Arabic keyboard's digits count as the same code.
      setCode(toHandoverCodeInput(text));
      // A stale error under a code the user is already rewriting is misleading.
      if (errorCode != null) onClearError();
    },
    [errorCode, onClearError],
  );

  const handleSubmit = useCallback(() => onConfirm(code), [onConfirm, code]);

  if (isConfirmed) {
    return (
      <Card style={cardStyles.card}>
        <View style={styles.successRow}>
          <Icon
            name='checkmark-circle'
            family='Ionicons'
            size={28}
            color={theme.colors.base?.success?.[500] ?? FALLBACK_SUCCESS}
          />
          <Text variant='cardTitle' style={styles.successText}>
            {t('orders.pickupConfirmed')}
          </Text>
        </View>
      </Card>
    );
  }

  if (isExpired) {
    return (
      <Card style={cardStyles.card}>
        <View style={styles.expiredRow}>
          <Icon name='timer-outline' family='Ionicons' size={28} color={errorColor} />
          <View style={styles.expiredTextContainer}>
            <Text variant='cardTitle' style={{ color: errorColor }}>
              {t('orders.orderExpired')}
            </Text>
            <Text variant='body.small' color='secondary'>
              {t(isDelivery ? 'orders.orderExpiredDeliveryMessage' : 'orders.orderExpiredMessage')}
            </Text>
          </View>
        </View>
      </Card>
    );
  }

  if (isLocked) {
    return (
      <Card style={cardStyles.card}>
        <View style={styles.expiredRow}>
          <Icon name='lock-closed' family='Ionicons' size={28} color={errorColor} />
          <View style={styles.expiredTextContainer}>
            <Text variant='cardTitle' style={{ color: errorColor }}>
              {t('orders.codeLockedTitle')}
            </Text>
            <Text variant='body.small' color='secondary'>
              {t('orders.codeLockedPickupBody')}
            </Text>
          </View>
        </View>
      </Card>
    );
  }

  return (
    <Card style={cardStyles.card}>
      <Text variant='label.medium' weight='bold' color='secondary' style={cardStyles.sectionTitle}>
        {t('orders.confirmPickup')}
      </Text>
      <Text variant='body.small' color='secondary' style={styles.confirmHint}>
        {t('orders.confirmPickupHint')}
      </Text>

      <TextInput
        style={[
          styles.codeInput,
          {
            borderColor:
              errorCode != null
                ? errorColor
                : (theme.colors.base?.neutral?.[300] ?? FALLBACK_BORDER),
          },
          { color: theme.colors.onBackground ?? FALLBACK_TEXT },
        ]}
        value={code}
        onChangeText={handleChangeText}
        keyboardType='numeric'
        placeholder={t('orders.pickupCodePlaceholder')}
        placeholderTextColor={theme.colors.onSurfaceVariant ?? FALLBACK_PLACEHOLDER}
        autoFocus={false}
        editable={!isLoading}
        textAlign='center'
        accessibilityLabel={t('orders.a11yPickupCodeInput')}
        accessibilityHint={t('orders.a11yPickupCodeHint')}
      />

      {errorCode != null && (
        <View style={styles.inlineError}>
          <Icon name='alert-circle' family='Ionicons' size={16} color={errorColor} />
          <Text variant='body.small' style={[styles.inlineErrorText, { color: errorColor }]}>
            {t(getPickupErrorKey(errorCode))}
          </Text>
        </View>
      )}

      <Button
        variant='primary'
        size='lg'
        // Four digits, or six for an order placed before the change.
        disabled={!isCompleteHandoverCode(code) || isLoading}
        loading={isLoading}
        onPress={handleSubmit}
        style={styles.confirmButton}
      >
        {t('orders.confirmPickupButton')}
      </Button>
    </Card>
  );
};

export const ConfirmPickupSection = memo(ConfirmPickupSectionComponent);
ConfirmPickupSection.displayName = 'ConfirmPickupSection';
