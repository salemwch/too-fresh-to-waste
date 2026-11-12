/**
 * StorePayment - what the driver pays the store at pickup, in one glance.
 *
 *   PAY THE STORE                9.000 TND
 *   1.000 TND of this order goes to the store's settlement.
 *
 * Every figure comes from the backend (`order.storePay`): on the list and the
 * detail it is what accepting now locks; once accepted it is locked for this
 * driver until pickup, and pickup pays exactly that
 * (`.claude/work/driver-pay-locked-at-accept.md`). The app displays it and
 * never computes it. Nothing to pay reads as words, not "0.000". The store's
 * balance is never shown, only this order's part of it.
 */

import type { TFunction } from 'i18next';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { textAlignEnd } from '@/utils/rtl';

import type { DriverStorePay } from '../services/driver.service';

const { base: sp, radius } = spacingTokens;

export interface StorePaymentProps {
  pay: Pick<DriverStorePay, 'payStore' | 'settlement'>;
}

const money = (t: TFunction, amount: number): string =>
  t('driver.storePayAmount', { amount: amount.toFixed(3), currency: t('common.currency') });

/** The figure: an amount, or "Nothing to pay" when the store gets nothing. */
function figureText(t: TFunction, pay: StorePaymentProps['pay']): string {
  return pay.payStore > 0 ? money(t, pay.payStore) : t('driver.storePayNothing');
}

/** Why the store gets less than the order, or null when it gets all of it. */
function reasonText(t: TFunction, pay: StorePaymentProps['pay']): string | null {
  if (pay.settlement <= 0) return null;
  if (pay.payStore <= 0) return t('driver.storePayAllSettles');
  return t('driver.storePayPartSettles', {
    amount: pay.settlement.toFixed(3),
    currency: t('common.currency'),
  });
}

/** The whole block as one sentence, for cards that label themselves for a screen reader. */
export function storePaymentText(t: TFunction, pay: StorePaymentProps['pay']): string {
  return [`${t('driver.storePayTitle')}: ${figureText(t, pay)}`, reasonText(t, pay)]
    .filter(Boolean)
    .join('. ');
}

const StorePaymentComponent: React.FC<StorePaymentProps> = ({ pay }) => {
  const styles = useStyles();
  const { t } = useTranslation();
  const reason = reasonText(t, pay);

  return (
    // One stop for a screen reader: it reads the label, the figure and the reason together.
    <View style={styles.block} testID='store-payment' accessible>
      <View style={styles.row}>
        <Text variant='label.large' weight='bold' transform='uppercase' style={styles.label}>
          {t('driver.storePayTitle')}
        </Text>
        <Text
          variant={pay.payStore > 0 ? 'price' : 'label.large'}
          weight='bold'
          style={styles.value}
          testID='store-payment-figure'
        >
          {figureText(t, pay)}
        </Text>
      </View>
      {reason ? (
        <Text variant='body.small' style={styles.reason} testID='store-payment-reason'>
          {reason}
        </Text>
      ) : null}
    </View>
  );
};

export const StorePayment = memo(StorePaymentComponent);
StorePayment.displayName = 'StorePayment';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    block: {
      backgroundColor: c.primaryContainer,
      borderRadius: radius.md,
      paddingHorizontal: sp.sm,
      paddingVertical: sp.xs,
      gap: sp.xxs,
    },
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: sp.sm,
    },
    label: {
      color: c.onPrimaryContainer,
      flexShrink: 1,
    },
    value: {
      color: c.onPrimaryContainer,
      textAlign: textAlignEnd(),
    },
    reason: {
      color: c.onPrimaryContainer,
    },
  }),
);
