/**
 * PayStoreEstimate - "You'll pay the store about x TND, final at pickup".
 *
 * Before pickup the backend sends an estimate from the store's current
 * balance (`payMerchantEstimate`); the final figure is frozen at pickup and
 * shown by DeliveryMoneyCard instead. The app displays it and never computes
 * it. The caller renders this only when the estimate is a finite number
 * (`getPayStoreEstimate`).
 */

import type { TFunction } from 'i18next';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';

/** The sentence, also read out by cards that label themselves for a screen reader. */
export function payStoreEstimateText(t: TFunction, amount: number): string {
  return t('driver.payStoreEstimate', {
    amount: amount.toFixed(3),
    currency: t('common.currency'),
  });
}

export interface PayStoreEstimateProps {
  amount: number;
}

const PayStoreEstimateComponent: React.FC<PayStoreEstimateProps> = ({ amount }) => {
  const styles = useStyles();
  const { t } = useTranslation();

  return (
    <Text variant='body.small' style={styles.text} testID='pay-store-estimate'>
      {payStoreEstimateText(t, amount)}
    </Text>
  );
};

export const PayStoreEstimate = memo(PayStoreEstimateComponent);
PayStoreEstimate.displayName = 'PayStoreEstimate';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    text: {
      color: c.onSurfaceVariant,
    },
  }),
);
