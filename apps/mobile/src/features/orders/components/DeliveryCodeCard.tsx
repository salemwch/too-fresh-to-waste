/**
 * The consumer's delivery code: the one thing they give the driver at the door.
 *
 * The driver types it to mark the order delivered, so it proves the food
 * reached the person who ordered it; the driver never sees it himself. Shown on
 * the order screen itself and in the order-placed modal (owner rule
 * 2026-11-04: fewest screens, no extra step).
 *
 * `DeliveryCodeFigure` is the code and its instruction, with no chrome, for a
 * surface that has its own (the modal). `DeliveryCodeCard` is the same inside
 * the order-detail card shell.
 *
 * The caller decides whether there is a code to show (`visibleDeliveryCode`):
 * this never renders an empty figure. Five wrong codes at the door lock the
 * order (`isDeliveryCodeLocked`): the card then says so, and shows no code, since
 * reading it out would no longer close the order.
 */

import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { Card, Icon, Text } from '@/design-system/components/atoms';
import { useTheme } from '@/design-system/providers';
import { colorTokens } from '@/design-system/tokens/colors';
import { spacingTokens } from '@/design-system/tokens/spacing';

import { cardStyles } from './OrderDetailCards/cardStyles';

const { base: sp, radius } = spacingTokens;

const FALLBACK_PRIMARY = colorTokens.base.primary[500];
const CODE_SURFACE = colorTokens.base.primary[50];
const CODE_BORDER = colorTokens.base.primary[100];
const FALLBACK_ERROR = colorTokens.base.error[500];

const styles = StyleSheet.create({
  codeBox: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: CODE_BORDER,
    backgroundColor: CODE_SURFACE,
    paddingVertical: sp[3],
    paddingHorizontal: sp.md,
  },
  // The headline figure (DESIGN.md §3.5, mobile `stat`), spaced like the code
  // fields so the digits read one by one at the door. Digits always run left
  // to right, Arabic included, so the order never mirrors.
  code: {
    letterSpacing: sp.sm,
    writingDirection: 'ltr',
  },
  hint: {
    marginTop: sp.sm,
  },
  lockedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: sp[3],
  },
  lockedText: {
    flex: 1,
    gap: sp.xxs,
  },
});

interface DeliveryCodeProps {
  /** The code to show; never empty (see `visibleDeliveryCode`). */
  code: string;
}

/** Read digit by digit by a screen reader, not as one number ("0 4 2 7"). */
const spokenDigits = (code: string): string => code.split('').join(' ');

const DeliveryCodeFigureComponent: React.FC<DeliveryCodeProps> = ({ code }) => {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    // One element for a screen reader: the code digit by digit, then what to
    // do with it, read once.
    <View
      testID='delivery-code'
      accessible
      accessibilityLabel={t('orders.a11yDeliveryCode', { digits: spokenDigits(code) })}
      accessibilityHint={t('orders.deliveryCodeHint')}
    >
      <View style={styles.codeBox}>
        <Text
          variant='stat'
          align='center'
          style={[styles.code, { color: theme.colors.primary ?? FALLBACK_PRIMARY }]}
        >
          {code}
        </Text>
      </View>
      <Text variant='body.small' color='secondary' align='center' style={styles.hint}>
        {t('orders.deliveryCodeHint')}
      </Text>
    </View>
  );
};

export const DeliveryCodeFigure = memo(DeliveryCodeFigureComponent);
DeliveryCodeFigure.displayName = 'DeliveryCodeFigure';

/** A code to give the driver, or the notice that stands in its place. */
type DeliveryCodeCardProps = DeliveryCodeProps | { locked: true };

const DeliveryCodeCardComponent: React.FC<DeliveryCodeCardProps> = props => {
  const theme = useTheme();
  const { t } = useTranslation();
  const errorColor = theme.colors.base?.error?.[500] ?? FALLBACK_ERROR;

  return (
    <Card style={cardStyles.card}>
      <Text variant='label.medium' weight='bold' color='secondary' style={cardStyles.sectionTitle}>
        {t('orders.deliveryCodeTitle')}
      </Text>
      {'code' in props ? (
        <DeliveryCodeFigure code={props.code} />
      ) : (
        <View style={styles.lockedRow} testID='delivery-code-locked'>
          <Icon name='lock-closed' family='Ionicons' size={28} color={errorColor} />
          <View style={styles.lockedText}>
            <Text variant='cardTitle' style={{ color: errorColor }}>
              {t('orders.codeLockedTitle')}
            </Text>
            <Text variant='body.small' color='secondary'>
              {t('orders.codeLockedDeliveryBody')}
            </Text>
          </View>
        </View>
      )}
    </Card>
  );
};

export const DeliveryCodeCard = memo(DeliveryCodeCardComponent);
DeliveryCodeCard.displayName = 'DeliveryCodeCard';
