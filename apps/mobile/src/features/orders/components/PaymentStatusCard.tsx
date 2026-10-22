/**
 * PaymentStatusCard - what an online-payment order says on OrderDetails while
 * it is not confirmed, and after it was closed unpaid.
 *
 * Which view shows is `getPaymentView` (utils/paymentConfirmation), from the
 * server's answer and the server's clock only. The rules it carries, from the
 * owner:
 *
 * - Back from the payment page, a quiet "one moment" first. Still unconfirmed
 *   after ~10 s, reassuring messages that change every ~4 s, and that the food
 *   stays set aside. Never "failed" because the answer is slow. No promise
 *   the app cannot keep (a payment that lands on a closed order is refunded,
 *   not prevented).
 * - Closed the page before paying: "not finished", the minutes left to finish
 *   (server time), and "Continue payment".
 * - Closed by the server unpaid: say so kindly, the food is back on sale, and
 *   offer to try again.
 *
 * The confirmed state is not here: OrderDetails shows the one success moment
 * (OrderSuccessModal) when the order flips.
 */

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Button, Card, Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { serverNowMs } from '@/services/serverClock';

import { OrderStatus } from '../types/order.types';
import {
  getPaymentView,
  MESSAGE_ROTATION_MS,
  paymentDeadlineMs,
  paymentMinutesLeft,
  SLOW_CONFIRMATION_MS,
} from '../utils/paymentConfirmation';

import type { PaymentSession } from '../hooks/usePaymentConfirmation';
import type { Order } from '../types/order.types';

const { base: sp } = spacingTokens;

/** The large icon token (24), so the spinner and the status icons line up. */
const STATUS_ICON_SIZE = spacingTokens.sizing.icon.lg;

/** The minutes-left line is whole minutes; 15 s keeps it at most 15 s behind. */
const WINDOW_TICK_MS = 15 * 1000;

const CHECKING_MESSAGE_KEYS = [
  'payment.checkingMessage1',
  'payment.checkingMessage2',
  'payment.checkingMessage3',
  'payment.checkingMessage4',
] as const;

/**
 * The server's time, re-read every 15 s and at the payment deadline while the
 * order waits for payment. No timer otherwise.
 */
function usePaymentWindowNow(order: Order): number {
  const [now, setNow] = useState(serverNowMs);
  const deadline = paymentDeadlineMs(order);
  const waiting = order.status === OrderStatus.PENDING_PAYMENT;

  useEffect(() => {
    if (!waiting || deadline === null || now >= deadline) return undefined;
    const timer = setTimeout(() => setNow(serverNowMs()), Math.min(WINDOW_TICK_MS, deadline - now));
    return () => clearTimeout(timer);
  }, [waiting, deadline, now]);

  return now;
}

interface CheckingNoticeProps {
  /** `Date.now()` when the customer came back; the quiet period counts from there. */
  startedAt: number;
  /** Reassure at once: the payment window has already passed. */
  slowFromStart: boolean;
}

/** "One moment" for ~10 s, then rotating reassurance until the order changes. */
const CheckingNotice: React.FC<CheckingNoticeProps> = ({ startedAt, slowFromStart }) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useStyles();
  const [slow, setSlow] = useState(
    () => slowFromStart || Date.now() - startedAt >= SLOW_CONFIRMATION_MS,
  );
  const [messageIndex, setMessageIndex] = useState(0);

  useEffect(() => {
    if (slow) return undefined;
    const timer = setTimeout(
      () => setSlow(true),
      Math.max(0, SLOW_CONFIRMATION_MS - (Date.now() - startedAt)),
    );
    return () => clearTimeout(timer);
  }, [slow, startedAt]);

  useEffect(() => {
    if (!slow) return undefined;
    const timer = setTimeout(
      () => setMessageIndex(i => (i + 1) % CHECKING_MESSAGE_KEYS.length),
      MESSAGE_ROTATION_MS,
    );
    return () => clearTimeout(timer);
  }, [slow, messageIndex]);

  const title = slow
    ? t(CHECKING_MESSAGE_KEYS[messageIndex] ?? CHECKING_MESSAGE_KEYS[0])
    : t('payment.confirmingTitle');

  return (
    <Card style={styles.card} testID='payment-checking-card'>
      <View style={styles.row}>
        <ActivityIndicator
          size='small'
          color={colors.primary}
          style={styles.spinner}
          accessibilityElementsHidden
          importantForAccessibility='no'
        />
        <View style={styles.rowText}>
          <Text
            variant='body'
            size='md'
            weight='semibold'
            style={styles.title}
            testID='payment-checking-title'
          >
            {title}
          </Text>
          {slow ? (
            <Text variant='body' size='sm' style={styles.body} accessibilityLiveRegion='polite'>
              {t('payment.checkingBody')}
            </Text>
          ) : null}
        </View>
      </View>
    </Card>
  );
};

export interface PaymentStatusCardProps {
  order: Order;
  session: PaymentSession;
  /** Opens the payment page again (POST /orders/:id/retry-payment). */
  onPay: () => void;
  isOpeningPayment: boolean;
  /** The payment page could not be opened: say so under the button. */
  openFailed: boolean;
  /** Orders the same food again (the order itself is closed). */
  onTryAgain: () => void;
}

const PaymentStatusCardComponent: React.FC<PaymentStatusCardProps> = ({
  order,
  session,
  onPay,
  isOpeningPayment,
  openFailed,
  onTryAgain,
}) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useStyles();
  const now = usePaymentWindowNow(order);
  const deadline = paymentDeadlineMs(order);
  const minutesLeft = paymentMinutesLeft(deadline, now);

  const view = getPaymentView(order, {
    returnKind: session.kind,
    settled: session.settled,
    windowPassed: deadline !== null && now >= deadline,
  });

  const openFailedLine = openFailed ? (
    <Text variant='body' size='sm' style={styles.errorText} accessibilityLiveRegion='polite'>
      {t('payment.openFailed')}
    </Text>
  ) : null;

  switch (view) {
    case 'none':
      return null;

    case 'confirming':
    case 'checking':
      return (
        <CheckingNotice
          key={session.id}
          startedAt={session.startedAt}
          slowFromStart={view === 'checking'}
        />
      );

    case 'awaiting':
    case 'notFinished': {
      const notFinished = view === 'notFinished';
      return (
        <Card
          style={styles.card}
          testID={notFinished ? 'payment-not-finished-card' : 'payment-awaiting-card'}
        >
          <View style={styles.row}>
            <Icon
              name='time-outline'
              family='Ionicons'
              size={STATUS_ICON_SIZE}
              color={colors.warning}
              accessibilityElementsHidden
              importantForAccessibility='no'
            />
            <View style={styles.rowText}>
              {notFinished ? (
                <>
                  <Text variant='body' size='md' weight='semibold' style={styles.title}>
                    {t('payment.notFinishedTitle')}
                  </Text>
                  <Text variant='body' size='sm' style={styles.body}>
                    {minutesLeft !== null
                      ? t('payment.notFinishedBody', { count: minutesLeft })
                      : t('payment.notFinishedBodyNoTime')}
                  </Text>
                </>
              ) : (
                <Text variant='body' size='md' weight='semibold' style={styles.title}>
                  {t('orders.awaitingPayment')}
                </Text>
              )}
            </View>
          </View>
          <Button
            variant='primary'
            size='md'
            fullWidth
            onPress={onPay}
            loading={isOpeningPayment}
            disabled={isOpeningPayment}
            style={styles.action}
            accessibilityHint={t('payment.a11yContinuePaymentHint')}
            testID='payment-pay-button'
          >
            {notFinished ? t('payment.continuePayment') : t('orders.payNow')}
          </Button>
          {openFailedLine}
        </Card>
      );
    }

    case 'failed':
    case 'expired': {
      const failed = view === 'failed';
      return (
        <Card style={styles.card} testID={failed ? 'payment-failed-card' : 'payment-expired-card'}>
          <View style={styles.row}>
            <Icon
              name='close-circle-outline'
              family='Ionicons'
              size={STATUS_ICON_SIZE}
              color={colors.error}
              accessibilityElementsHidden
              importantForAccessibility='no'
            />
            <View style={styles.rowText}>
              <Text variant='body' size='md' weight='semibold' style={styles.title}>
                {failed ? t('payment.failedTitle') : t('payment.expiredTitle')}
              </Text>
              <Text variant='body' size='sm' style={styles.body}>
                {failed ? t('payment.failedBody') : t('payment.expiredBody')}
              </Text>
            </View>
          </View>
          <Button
            variant='primary'
            size='md'
            fullWidth
            onPress={onTryAgain}
            style={styles.action}
            accessibilityHint={t('payment.a11yTryAgainHint')}
            testID='payment-try-again-button'
          >
            {t('payment.tryAgain')}
          </Button>
        </Card>
      );
    }
  }
};

export const PaymentStatusCard = React.memo(PaymentStatusCardComponent);
PaymentStatusCard.displayName = 'PaymentStatusCard';

const useStyles = createThemedStyles((c: ThemePalette) =>
  StyleSheet.create({
    card: {
      padding: sp.md,
      marginBottom: sp[3],
    },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: sp[3],
    },
    spinner: {
      width: STATUS_ICON_SIZE,
      height: STATUS_ICON_SIZE,
    },
    rowText: {
      flex: 1,
      gap: sp.xs,
    },
    title: {
      color: c.onSurface,
    },
    body: {
      color: c.onSurfaceVariant,
    },
    errorText: {
      color: c.error,
      marginTop: sp.sm,
    },
    action: {
      marginTop: sp[3],
    },
  }),
);
