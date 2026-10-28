/**
 * OrderSupportSection - "Cancel order" and "Report a problem" on OrderDetails.
 *
 * - Cancel: only while `canCancelPaidOrder` (online payment, first 30 minutes),
 *   with the minutes left and a confirmation naming the order. It calls the
 *   existing `PATCH /orders/:id/cancel`; the refund path is the backend's.
 * - Report: while `availableOrderIssueReasons` is non-empty and no report
 *   exists; once one does, a card says the team will reply by email. The card
 *   stays after the 24-hour window, so the lookup runs for any order a report
 *   could exist on (`issueMayExist`), not only while the window is open.
 *
 * Every show/hide decision is a `@foodwaste/shared` rule, through
 * `useOrderSupportState`, which also owns the clock - so the countdown
 * re-renders this section only, never the whole screen.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import React, { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, View } from 'react-native';

import { Button, Card, Icon, Text } from '@/design-system/components/atoms';
import { createThemedStyles, type ThemePalette } from '@/design-system/hooks/createThemedStyles';
import { useTheme } from '@/design-system/providers';
import { spacingTokens } from '@/design-system/tokens/spacing';
import { showSuccessToast } from '@/utils/toast';

import { useOrderIssue } from '../hooks/useOrderIssue';
import { useOrderSupportState } from '../hooks/useOrderSupportState';
import { ordersService } from '../services/ordersService';
import { cancelErrorKey, isCancelRefusal } from '../utils/orderIssueErrors';
import { myOrdersQueryKey, orderDetailQueryKey, orderIssueQueryKey } from '../utils/orderQueryKeys';
import { minutesLeft } from '../utils/orderSupport';
import { refreshOfferStock } from '../utils/refreshOfferStock';

import type { Order } from '../types/order.types';

const { base: sp } = spacingTokens;

/** Same size as the other status rows on OrderDetails (pickup confirmed, payment). */
const STATUS_ICON_SIZE = 28;

export interface OrderSupportSectionProps {
  order: Order;
  onReportPress: () => void;
}

const OrderSupportSectionComponent: React.FC<OrderSupportSectionProps> = ({
  order,
  onReportPress,
}) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const styles = useStyles();
  const queryClient = useQueryClient();
  const orderId = order._id;

  const { state, now } = useOrderSupportState(order);
  const canReportNow = state.issueReasons.length > 0;

  // Asked for an order a report can exist on (open window, or one that
  // closed), never for orders that could not have one. This section renders
  // only on OrderDetails, one order at a time; lists never mount it.
  const { data: issue, isLoading: isIssueLoading } = useOrderIssue(orderId, state.issueMayExist);

  // The server refused a cancel (window closed, or past a cancellable status)
  // for this exact order data.
  // If the refetch brings back the same order (React Query keeps the same
  // object when nothing changed), the phone's clock is the one that is wrong:
  // the button stays hidden instead of offering a cancel the server refuses.
  const [cancelRefusedFor, setCancelRefusedFor] = useState<Order | null>(null);

  // One cancel request at a time. `isPending` disables the button from the
  // next render; this ref also covers two confirmations opened before it.
  const cancelInFlight = useRef(false);

  const { mutate: cancelOrder, isPending: isCancelling } = useMutation({
    mutationFn: () => ordersService.cancelOrder(orderId),
    onSuccess: () => {
      showSuccessToast(t('orders.cancelSuccessTitle'), t('orders.cancelSuccessBody'));
    },
    onError: error => {
      if (isCancelRefusal(error)) {
        setCancelRefusedFor(order);
        // The order moved on or the window closed: the report lookup may
        // answer differently now too.
        void queryClient.invalidateQueries({ queryKey: orderIssueQueryKey(orderId) });
      }
      Alert.alert(t('orders.cancelFailedTitle'), t(cancelErrorKey(error)));
    },
    onSettled: () => {
      cancelInFlight.current = false;
      // After success or ANY error, show what the server has now: the order
      // may be cancelled, past the window, or (after a timeout) cancelled by a
      // request whose answer never arrived.
      void queryClient.invalidateQueries({ queryKey: orderDetailQueryKey(orderId) });
      void queryClient.invalidateQueries({ queryKey: myOrdersQueryKey });
      // A cancel puts the bags back on sale.
      refreshOfferStock(queryClient);
    },
  });

  const confirmCancel = useCallback(() => {
    if (cancelInFlight.current) return;
    cancelInFlight.current = true;
    cancelOrder();
  }, [cancelOrder]);

  const handleCancelPress = useCallback(() => {
    if (cancelInFlight.current) return;
    Alert.alert(
      t('orders.cancelConfirmTitle', { orderNumber: order.orderNumber }),
      t('orders.cancelConfirmBody'),
      [
        { text: t('orders.cancelConfirmKeep'), style: 'cancel' },
        {
          text: t('orders.cancelConfirmYes'),
          style: 'destructive',
          onPress: confirmCancel,
        },
      ],
    );
  }, [t, order.orderNumber, confirmCancel]);

  const cancelDeadline = cancelRefusedFor === order ? null : state.cancelDeadline;
  const showCancel = cancelDeadline !== null;
  // Whether the window is still open or not: a report sent stays visible.
  const showReported = issue != null;
  // Hidden while the lookup runs, so the button never flashes before the
  // "reported" card. A failed lookup still shows it: the server refuses a
  // second report with a translated ORDER_ISSUE_ALREADY_REPORTED.
  const showReportButton = canReportNow && !isIssueLoading && issue == null;

  if (!showCancel && !showReported && !showReportButton) return null;

  return (
    <View testID='order-support-section'>
      {cancelDeadline !== null ? (
        <Card style={styles.card} testID='order-cancel-card'>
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
              <Text variant='body' size='md' weight='semibold' style={styles.title}>
                {t('orders.cancelWindowTitle')}
              </Text>
              <Text variant='body' size='sm' style={styles.body}>
                {t('orders.cancelWindowBody', { count: minutesLeft(cancelDeadline, now) })}
              </Text>
            </View>
          </View>
          <Button
            variant='danger'
            size='md'
            fullWidth
            onPress={handleCancelPress}
            loading={isCancelling}
            disabled={isCancelling}
            style={styles.action}
            accessibilityHint={t('orders.a11yCancelOrderHint')}
            testID='order-cancel-button'
          >
            {t('orders.cancelOrderButton')}
          </Button>
        </Card>
      ) : null}

      {showReported ? (
        <Card style={styles.card} testID='order-issue-reported-card'>
          <View style={styles.row}>
            <Icon
              name='mail-outline'
              family='Ionicons'
              size={STATUS_ICON_SIZE}
              color={colors.primary}
              accessibilityElementsHidden
              importantForAccessibility='no'
            />
            <View style={styles.rowText}>
              <Text variant='body' size='md' weight='semibold' style={styles.title}>
                {t('orders.problemReportedTitle')}
              </Text>
              <Text variant='body' size='sm' style={styles.body}>
                {t('orders.problemReportedBody')}
              </Text>
            </View>
          </View>
        </Card>
      ) : null}

      {showReportButton ? (
        <Button
          variant='outline'
          size='md'
          leftIcon='chatbubble-ellipses-outline'
          leftIconFamily='Ionicons'
          onPress={onReportPress}
          style={styles.reportButton}
          accessibilityHint={t('orders.a11yReportProblemHint')}
          testID='order-report-button'
        >
          {t('orders.reportProblemButton')}
        </Button>
      ) : null}
    </View>
  );
};

export const OrderSupportSection = React.memo(OrderSupportSectionComponent);
OrderSupportSection.displayName = 'OrderSupportSection';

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
    action: {
      marginTop: sp[3],
    },
    reportButton: {
      marginTop: sp.sm,
    },
  }),
);
